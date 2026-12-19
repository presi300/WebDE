"""Sessions that hang or crash."""

import json
import os
import signal

from harness import TEST_APPS
from harness.apps import Probe
from harness.page import message
from harness.wait import until


def test_a_session_that_hangs(session):
    """The session list says so, and that it's fine again. (A loop stuck
    while its process runs is for its watchdog, which has unit tests: it
    can't be caused from outside.)"""
    assert session.info()["responding"] is True
    pid = session.pid()
    os.kill(pid, signal.SIGSTOP)
    try:
        until(lambda: session.info()["responding"] is False, 20, "it to be called not responding")
    finally:
        os.kill(pid, signal.SIGCONT)
    until(lambda: session.info()["responding"] is True, 10, "it to respond again")


def layout(session):
    """What WebDE has saved of a session to restore it (every 10 s)."""
    try:
        with open(f"{session.webde.folder}/logs/layouts/{session.id}.json") as f:
            return json.load(f)
    except FileNotFoundError:
        return {"apps": []}


def saved_windows(session):
    return {window["title"]: window for app in layout(session)["apps"] for window in app["windows"]}


def offered(session):
    """How it's offered for restoring, if it is."""
    return next((s for s in session.webde.restorable() if s["id"] == session.id), None)


def test_restoring_a_crashed_session(webde):
    session = webde.new_session("Restore me")
    page = session.connect()
    small, maximized = Probe(page, "small"), Probe(page, "maximized")
    page.resize(small.id, (520, 340))
    page.expect(message("geometry", id=small.id, w=520, h=340), 10, "the new size")
    places = {"small": {"x": 40, "y": 60, "z": 1}, "maximized": {"x": 300, "y": 80, "z": 2, "max": True}}
    page.send({"t": "wm", "id": small.id, "s": places["small"]})
    page.send({"t": "wm", "id": maximized.id, "s": places["maximized"]})

    page.until(lambda: len(saved_windows(session)) == 2, 25, "both windows to be saved")
    saved = saved_windows(session)
    assert (saved["small"]["w"], saved["small"]["h"]) == (520, 340)
    assert saved["maximized"]["wm"] == places["maximized"]

    session.kill()
    offer = until(lambda: offered(session), 15, "it to be offered for restoring")
    assert offer["name"] == "Restore me" and offer["apps"] == ["webde-probe", "webde-probe"]

    reply = webde.post(f"{session.path}/restore", cookie=webde.owner)
    assert reply.status == 200, reply
    assert (reply.body["id"], reply.body["name"]) == (session.id, "Restore me")
    assert webde.post(f"{session.path}/restore", cookie=webde.owner).status == 409, "not twice"
    assert not offered(session), "not offered while it runs"

    page = session.connect()
    for title, place in places.items():
        window = page.expect(message("new_toplevel", title=title), 30, f"the window {title}")
        assert window["wm"] == place, f"{title} is where it was"
        if title == "small":
            page.expect(message("geometry", id=window["id"], w=520, h=340), 15, "its size")

    session.end()
    until(lambda: not layout(session)["apps"], 10, "what was saved to go")
    assert not offered(session), "a session the user ended isn't offered"


def test_restoring_by_itself_but_not_in_a_loop(own_webde):
    """(session.restore = "always") Crashing again soon after, it's only
    offered: what it restores may be what crashes it."""
    reply = own_webde.request("PATCH", "/api/config", {"session": {"restore": "always"}}, cookie=own_webde.owner)
    assert reply.status == 200, reply
    session = own_webde.new_session("Always")
    page = session.connect()
    Probe(page, "probe")
    page.until(lambda: saved_windows(session), 25, "its window to be saved")

    old = session.kill()
    until(lambda: session.info().get("pid") not in (None, old), 20, "it to come back by itself")
    assert session.info()["name"] == "Always"
    session.connect().expect(message("new_toplevel", title="probe"), 30, "its window")

    session.kill()
    until(lambda: offered(session), 15, "it to be offered")
    until(lambda: not session.info(), 5, "it to be gone from the list")
    reply = own_webde.request("DELETE", f"{session.path}/layout", cookie=own_webde.owner)
    assert reply.status == 200 and not offered(session), "it can be forgotten"


def sandboxed(page, how=""):
    """tests/apps/probe.py in a stand-in for Flatpak's sandbox (it becomes
    the process WebDE started, with an environment that doesn't name the
    session, as bwrap does). The command, and the probe's window."""
    folder = f"{page.folder}/sandboxed"
    os.makedirs(folder, exist_ok=True)
    command = f"python3 {TEST_APPS}/sandbox.py org.webde.Sandboxed python3 {TEST_APPS}/probe.py {folder} sandboxed"
    since = page.mark()
    page.spawn(how.format(command) if how else command)
    window = page.expect(message("new_toplevel", title="sandboxed"), 20, "the sandboxed window", since)
    return command, window


def test_restoring_a_flatpak_app(webde):
    """What's saved is the command WebDE ran, not the one inside the
    sandbox (which only works there)."""
    session = webde.new_session("Sandboxed")
    page = session.connect()
    command, _ = sandboxed(page)
    page.until(lambda: layout(session)["apps"], 25, "the app to be saved")
    assert [a["command"] for a in layout(session)["apps"]] == [command]

    session.kill()
    until(lambda: offered(session), 15, "it to be offered for restoring")
    assert webde.post(f"{session.path}/restore", cookie=webde.owner).status == 200
    page = session.connect()
    page.expect(message("new_toplevel", title="sandboxed"), 30, "the window again")
    session.end()


def test_a_flatpak_app_started_otherwise_comes_back_with_flatpak_run(session, page):
    """Started from a terminal or by another app (here: in the background,
    so WebDE didn't start it itself): `flatpak run` and its id."""
    sandboxed(page, "({}) &")
    page.until(lambda: layout(session)["apps"], 25, "the app to be saved")
    assert [a["command"] for a in layout(session)["apps"]] == ["flatpak run org.webde.Sandboxed"]


def test_an_app_whose_environment_names_nothing_is_found_by_its_window(session, page):
    """Electron apps (VS Code) write their process title over their
    environment, and their main process leaves the one WebDE started: only
    their window says they're the session's. Here: the session's socket by
    its full path and no bus, which don't match, and started in the
    background, so it isn't a child of anything WebDE started."""
    folder = f"{page.folder}/elsewhere"
    os.makedirs(folder, exist_ok=True)
    since = page.mark()
    page.spawn(f'(env -u DBUS_SESSION_BUS_ADDRESS WAYLAND_DISPLAY="$XDG_RUNTIME_DIR/$WAYLAND_DISPLAY" setsid python3 {TEST_APPS}/probe.py {folder} elsewhere &)')
    page.expect(message("new_toplevel", title="elsewhere"), 20, "its window", since)
    page.until(lambda: "elsewhere" in saved_windows(session), 25, "it to be saved as the session's")
    until(lambda: "webde-probe" in session.info().get("apps", []), 10, "it among the session's apps")


def test_restoring_an_app_that_changed_its_command_line(webde):
    """VS Code starts itself anew, so WebDE didn't start the process that
    stays, and writes a title over its command line."""
    session = webde.new_session("Retitled")
    page = session.connect()
    folder = f"{page.folder}/retitled"
    os.makedirs(folder, exist_ok=True)
    script = f"{TEST_APPS}/retitled.py {TEST_APPS}/probe.py {folder} retitled"
    page.spawn(f"(python3 {script}) &")
    page.expect(message("new_toplevel", title="retitled"), 20, "the window")
    page.until(lambda: layout(session)["apps"], 25, "the app to be saved")
    [app] = layout(session)["apps"]
    assert app["command"].endswith(f"python3 {script}"), "its words, not one quoted string"

    session.kill()
    until(lambda: offered(session), 15, "it to be offered for restoring")
    assert webde.post(f"{session.path}/restore", cookie=webde.owner).status == 200
    session.connect().expect(message("new_toplevel", title="retitled"), 30, "the window again")
    session.end()


def running_in(folder):
    """PIDs of the processes whose command line names that folder of the
    test's (a sandbox's environment says nothing)."""
    found = []
    for pid in filter(str.isdigit, os.listdir("/proc")):
        try:
            with open(f"/proc/{pid}/cmdline", "rb") as f:
                if folder.encode() in f.read():
                    found.append(int(pid))
        except OSError:
            pass
    return found


def test_a_shutdown_keeps_what_was_open(webde):
    """The system stops the session and its apps at once: what's saved is
    what was open before, not what's left of it."""
    session = webde.new_session("Shutdown")
    page = session.connect()
    sandboxed(page)
    Probe(page, "probe")
    page.until(lambda: len(saved_windows(session)) == 2, 25, "both windows to be saved")
    before = layout(session)

    pid = session.pid()
    apps = running_in(page.folder)
    assert len(apps) >= 3, "the probe, and the sandbox with the one in it"
    # (Held, so it finds its apps gone and itself stopped at once.)
    os.kill(pid, signal.SIGSTOP)
    for app in apps:
        os.kill(app, signal.SIGKILL)
    os.kill(pid, signal.SIGTERM)
    os.kill(pid, signal.SIGCONT)
    until(lambda: offered(session), 15, "it to be offered for restoring")
    assert layout(session) == before
