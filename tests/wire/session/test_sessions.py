"""Connecting to sessions, and having several."""

import glob
import json
import os
import re
import signal
import subprocess

import pytest

from harness.apps import Probe, Protocols
from harness.page import message
from harness.server import client_library_protocol
from harness.wait import until


def test_protocol_versions_agree(page, webde):
    """The server's, the session's and the client library's."""
    server = webde.get("/api/ping").body["protocol"]
    assert server == page.hello["protocol"] == client_library_protocol()


def test_everything_says_which_build_it_is(page, webde):
    """The server, its sessions, its API and `--version`: the same build,
    with the commit it came from."""
    build = webde.get("/api/sessions", cookie=webde.owner).body["build"]
    version, commit, built = build.rsplit("-", 2)
    assert re.fullmatch(r"([0-9a-f]{7,}|unknown)(\+changes)?", commit), build
    assert {s["build"] for s in webde.sessions()} == {build}
    assert webde.get("/api/config", cookie=webde.owner).body["build"] == build
    said = subprocess.run([webde.binary, "--version"], capture_output=True, text=True, check=True).stdout
    assert said.startswith(f"webde {version} ({commit}, built "), said


def test_apps_start_in_the_home_folder(page, webde):
    """Wherever WebDE was started; also those D-Bus starts."""
    home = os.path.realpath(os.path.expanduser("~"))
    assert os.getcwd() != home, "(or this would show nothing)"
    assert page.output_of("pwd -P").strip() == home
    services = f"{webde.folder}/share/dbus-1/services"
    os.makedirs(services, exist_ok=True)
    said = f"{webde.folder}/started-in"
    with open(f"{services}/org.webde.Folder.service", "w") as f:
        f.write(f"[D-BUS Service]\nName=org.webde.Folder\nExec=/bin/sh -c 'pwd -P > {said}.part; mv {said}.part {said}'\n")
    page.output_of("dbus-send --session --print-reply --dest=org.freedesktop.DBus / org.freedesktop.DBus.ReloadConfig")
    page.spawn("dbus-send --session --dest=org.webde.Folder / org.webde.Folder.Hello")
    until(lambda: os.path.exists(said), 10, "D-Bus to start it")
    with open(said) as f:
        assert f.read().strip() == home


def test_apps_are_not_told_they_are_the_service(own_webde):
    """What systemd tells WebDE's service about itself isn't for its apps: one
    that watches the service's memory goes round and round once it restarts."""
    own_webde.stop()
    own_webde.env |= {"MEMORY_PRESSURE_WATCH": "/nowhere", "INVOCATION_ID": "1", "JOURNAL_STREAM": "1:2", "NOTIFY_SOCKET": "/nowhere", "MANAGERPID": "1"}
    own_webde.start()
    page = own_webde.new_session().connect()
    told = [line.split("=")[0] for line in page.output_of("env").splitlines()]
    assert "WAYLAND_DISPLAY" in told
    assert not {"MEMORY_PRESSURE_WATCH", "INVOCATION_ID", "JOURNAL_STREAM", "NOTIFY_SOCKET", "MANAGERPID"} & set(told)
    page.close()


def test_windows_are_there_after_reconnecting(session):
    """With what the page has saved about them."""
    page = session.connect()
    probe = Probe(page, "probe")
    page.send({"t": "wm", "id": probe.id, "s": {"x": 321, "y": 123, "z": 7, "max": False}})
    page.pump(0.5)
    page.close()
    again = session.connect()
    window = again.expect(message("new_toplevel", id=probe.id), 15, "the window again")
    assert window["wm"]["x"] == 321


def test_sessions_are_independent(webde, page):
    other = webde.new_session("other")
    other_page = other.connect()
    Probe(other_page, "elsewhere")
    page.expect_none(message("new_toplevel", title="elsewhere"), 1, "another session's window")

    other.end()
    until(lambda: not other.info(), 15, "it to be gone from the list")
    with pytest.raises(EOFError):
        other_page.pump(3)


def test_what_each_session_uses(session, webde):
    """The Sessions list's quick stats: memory at once, CPU from the second
    reading on (it's the average since the one before)."""
    session.connect()
    session.wait_running()
    usage = webde.get("/api/sessions/usage", cookie=webde.owner).body["usage"]
    mine = usage[session.id]
    assert mine["rss_kb"] > 0 and mine["processes"] >= 1, mine
    again = webde.get("/api/sessions/usage", cookie=webde.owner).body["usage"][session.id]
    assert isinstance(again["cpu"], float) and again["cpu"] >= 0, again
    assert set(usage) <= {s["id"] for s in webde.sessions()}
    assert webde.get("/api/sessions/usage").status == 401


def test_who_has_it_open(session, webde):
    """Each tab's device, for "open on …" in the Sessions list."""
    page = session.connect()
    mine = until(lambda: session.info().get("viewers"), 10, "this tab in the list")
    assert [(v["kind"], v["this_device"], v["addr"]) for v in mine] == [("local", True, None)], mine
    # Another device, as "Add a device" pairs one.
    link = webde.post("/api/devices", {"name": "Viewer"}, cookie=webde.owner).body["urls"][0]
    phone = webde.log_in(link, headers={"X-Forwarded-For": "10.9.8.7"})
    other = session.connect(cookie=phone)
    seen = until(lambda: [v for v in session.info().get("viewers", []) if v["name"] == "Viewer"], 10, "the other device in the list")
    assert seen[0]["this_device"] is False and seen[0]["kind"] == "device" and seen[0]["since"] > 0, seen
    other.close()
    page.close()
    until(lambda: not session.info().get("viewers"), 10, "no one to have it open")
    assert session.info()["attached"] == 0


def test_a_still_of_it_for_the_list(webde):
    """The page showing a session sends a still of it; the Sessions list
    shows it. Only images, not too big, and it goes with the session."""
    other = webde.new_session("still")
    path = f"{other.path}/preview"
    webp = b"RIFF\x24\x00\x00\x00WEBPVP8 " + bytes(32)
    image = {"Content-Type": "image/webp"}
    assert webde.get(path, cookie=webde.owner).status == 404, "none yet"
    assert other.info()["preview_at"] is None

    assert webde.post(path, webp, cookie=webde.owner, headers=image).status == 200
    got = webde.get(path, cookie=webde.owner)
    assert got.status == 200 and got.raw == webp and got.headers["Content-Type"] == "image/webp"
    assert got.headers["Cache-Control"] == "no-store" and got.headers["X-Content-Type-Options"] == "nosniff"
    assert other.info()["preview_at"] > 0

    page = b"<html><script>alert(1)</script>"
    assert webde.post(path, page, cookie=webde.owner, headers={"Content-Type": "image/png"}).status == 400, "what it says it is doesn't count"
    assert webde.post(path, webp + bytes(256 << 10), cookie=webde.owner, headers=image).status == 400, "too big"
    assert webde.post("/api/sessions/nosuch/preview", webp, cookie=webde.owner, headers=image).status == 404
    assert webde.post(path, webp, headers=image).status == 401, "needs a login"
    assert webde.get(path, cookie=webde.owner).raw == webp, "refused ones replace nothing"

    other.end()
    until(lambda: not other.info(), 15, "it to end")
    assert webde.get(path, cookie=webde.owner).status == 404, "its still went with it"


def write_files(webde, files):
    """A session's files in the runtime directory."""
    for name, content in files.items():
        with open(f"{webde.folder}/run/{name}", "w") as f:
            json.dump(content, f)


def test_ending_a_session_that_is_still_starting(own_webde):
    """It hasn't said yet which process it is; the server wrote it down. (A
    stand-in for the process, as real ones start too quickly for this.)"""
    slow = subprocess.Popen(["sleep", "60"])
    try:
        with open(f"/proc/{slow.pid}/stat") as f:
            start = int(f.read().rpartition(")")[2].split()[19])
        write_files(own_webde, {
            "slow.json": {"id": "slow", "name": "slow", "created": 1},
            "slow.process.json": {"pid": slow.pid, "start": start},
        })
        assert [s["state"] for s in own_webde.sessions()] == ["starting"], "however long it takes"
        assert own_webde.request("DELETE", "/api/sessions/slow", cookie=own_webde.owner).status == 200
        assert slow.wait(5) == -signal.SIGTERM
        assert own_webde.sessions() == []
    finally:
        slow.kill()
        slow.wait()


def test_the_server_writes_down_a_sessions_process(webde, session):
    with open(f"{webde.folder}/run/{session.id}.process.json") as f:
        assert json.load(f)["pid"] == session.pid()
    session.end()
    until(lambda: not glob.glob(f"{webde.folder}/run/{session.id}.*"), 10, "its files to go")


def test_a_process_that_took_over_a_sessions_pid(own_webde):
    """A session that died without its files being removed: its pid is
    another program's by now, which is left alone."""
    other = subprocess.Popen(["sleep", "60"])
    try:
        write_files(own_webde, {
            "gone.json": {"id": "gone", "name": "gone", "created": 1},
            "gone.run.json": {"pid": other.pid, "wayland_display": "wayland-9", "x_display": None, "build": "", "start": 1},
        })
        assert own_webde.sessions() == []
        own_webde.request("DELETE", "/api/sessions/gone", cookie=own_webde.owner)
        with pytest.raises(subprocess.TimeoutExpired):
            other.wait(1)
    finally:
        other.kill()
        other.wait()


def test_icons_are_there_after_reconnecting(session):
    page = session.connect()
    app = Protocols(page, "windows")
    app.do("icon")
    page.until(lambda: app.id in page.icons, 10, "its icon")
    page.close()
    again = session.connect()
    again.until(lambda: app.id in again.icons, 10, "its icon in the new page")
    assert again.icons[app.id] == page.icons[app.id]
    again.close()
