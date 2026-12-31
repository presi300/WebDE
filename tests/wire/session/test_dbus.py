"""What a session does on its own D-Bus bus: notifications, the tray, media
players."""

import os
import shutil
import subprocess
import sys

import pytest

from harness.apps import TEST_APPS, LogOnly, Probe, Protocols
from harness.page import message


def test_apps_get_the_sessions_own_bus(page, webde):
    """Never the user's: two desktops would answer to the same names."""
    # (Where there's snap, as on GitHub's runners, one that snaps may use.)
    own = "unix:abstract=/tmp/dbus-webde-" if shutil.which("snap") else f"{webde.folder}/run"
    assert own in page.output_of('echo "$DBUS_SESSION_BUS_ADDRESS"')
    assert page.hello["tray"]
    assert page.hello["app_shortcuts_problem"] is None, "apps can ask for shortcuts"


def test_a_bus_thats_slow_to_start_is_waited_for(new_webde, tmp_path):
    """Its socket can't be connected to yet when it appears."""
    os.symlink(f"{TEST_APPS}/slow_bus.py", tmp_path / "dbus-daemon")
    webde = new_webde(PATH=f"{tmp_path}:{os.environ['PATH']}", REAL_DBUS_DAEMON=shutil.which("dbus-daemon"))
    webde.set_up()
    page = webde.new_session("slow bus").connect()
    assert page.hello["tray"]
    LogOnly(page, "tray_item.py")
    page.expect(lambda m: m["t"] == "tray" and m["items"], 15, "a tray icon")
    page.close()


@pytest.fixture
def users_bus(tmp_path):
    """A bus to stand for the user's own, with a systemd; its address, and what that was asked."""
    asked = tmp_path / "asked"
    asked.touch()
    # (Without a file, as tmp_path can be too long for a socket's.)
    address = f"unix:abstract=webde-test-users-bus-{os.getpid()}"
    conf = os.path.join(os.path.dirname(os.path.realpath(shutil.which("dbus-daemon"))), "../share/dbus-1/session.conf")
    bus = subprocess.Popen(["dbus-daemon", f"--config-file={conf}", "--nofork", f"--address={address}", "--print-address"], stdout=subprocess.PIPE)
    bus.stdout.readline()
    systemd = subprocess.Popen([sys.executable, f"{TEST_APPS}/fake_systemd.py", asked], stdout=subprocess.PIPE, env={**os.environ, "DBUS_SESSION_BUS_ADDRESS": address})
    assert systemd.stdout.readline() == b"ready\n"
    yield address, asked
    for process in (systemd, bus):
        process.kill()
        process.wait()


START_UNIT = ("gdbus call --session --dest org.freedesktop.systemd1 --object-path /org/freedesktop/systemd1 "
              "--method org.freedesktop.systemd1.Manager.StartTransientUnit {unit} fail '@a(sv) []' '@a(sa(sv)) []' 2>&1")


def test_snaps_get_what_they_need_to_start(new_webde, users_bus, tmp_path):
    """A bus address their AppArmor profile allows, and a scope from the user's systemd, which
    nothing else gets to use."""
    address, asked = users_bus
    folder = tmp_path / "bin"
    folder.mkdir()
    (folder / "snap").write_text("")
    webde = new_webde(PATH=f"{folder}:{os.environ['PATH']}", DBUS_SESSION_BUS_ADDRESS=address)
    webde.set_up()
    page = webde.new_session("snaps").connect()
    assert page.output_of('echo "$DBUS_SESSION_BUS_ADDRESS"').startswith("unix:abstract=/tmp/dbus-")
    assert page.hello["tray"]
    signals = page.output_of("timeout 3 gdbus monitor --session --dest org.freedesktop.systemd1 & sleep 1; "
                             + START_UNIT.format(unit="snap.firefox.firefox-1.scope") + "; wait")
    assert "/org/freedesktop/systemd1/job/1" in signals
    assert "JobRemoved" in signals and "'done'" in signals
    assert "AccessDenied" in page.output_of(START_UNIT.format(unit="app-flatpak-other-1.scope"))
    assert "AccessDenied" in page.output_of(START_UNIT.format(unit="snap.evil.service"))
    assert asked.read_text().split("\n")[:-1] == ["start snap.firefox.firefox-1.scope"]
    page.close()


def test_a_notifications_action_reaches_the_app(page):
    probe = Probe(page, "probe")
    probe.do("notify")
    notification = page.expect(message("notify", summary="Probe"), 10, "the notification")
    assert "default" in [action["key"] for action in notification["actions"]]
    page.shell_click({"t": "notification_action", "id": notification["id"], "action": "default"})
    probe.wait_log("action default", 10, "the action to reach the app")
    said = [line.split()[0] for line in probe.lines()]
    assert said.index("token") < said.index("action"), "with a token, told first"


def test_tray_icon_and_menu(page):
    app = LogOnly(page, "tray_item.py")

    def items(m):
        return [item for item in m.get("items", []) if item.get("app") == "webde-test-tray"] if m["t"] == "tray" else []

    item = items(page.expect(items, 15, "the icon"))[0]
    assert item["title"] == "Test Tray" and item["menu"]
    assert item["icon"].startswith("data:image/png")

    page.shell_click({"t": "tray_activate", "id": item["id"], "kind": "primary", "x": 1, "y": 1})
    app.wait_log(lambda line: line.startswith("Activate"), 10, "a click on the icon")
    app.wait_log(lambda line: line.startswith("token "), 1, "a token to come to the front with")

    page.send({"t": "tray_menu", "id": item["id"]})
    menu = str(page.expect(message("tray_menu", id=item["id"]), 10, "its menu")["items"])
    assert "Hello" in menu and "Inner item" in menu and "Hidden" not in menu
    page.shell_click({"t": "tray_menu_event", "id": item["id"], "item": 1})
    app.wait_log("Event 1 clicked", 10, "a click on a menu item")


def test_media_player(page):
    LogOnly(page, "media_player.py")

    def player(**fields):
        """Matches a message with such a player, and gives it."""

        def find(m):
            players = m.get("players", []) if m["t"] == "media" else []
            return next((p for p in players if all(p.get(k) == v for k, v in fields.items())), None)

        return find

    first = player(title="First Song")
    found = first(page.expect(first, 15, "the player"))
    assert (found["status"], found["app"]) == ("Playing", "Test Player") and found["can_next"]

    page.send({"t": "media", "player": found["id"], "action": "next"})
    page.expect(player(title="Second Song"), 10, "the next track")
    page.send({"t": "media", "player": found["id"], "action": "play_pause"})
    page.expect(player(status="Paused"), 10, "it to pause")


FILE_CHOOSER = ("gdbus call --session --timeout 60 --dest org.freedesktop.impl.portal.desktop.webde "
                "--object-path /org/freedesktop/portal/desktop --method org.freedesktop.impl.portal.FileChooser.OpenFile "
                "/org/freedesktop/portal/desktop/request/1_1/t{n} test '{parent}' 'Pick a file' '{{}}'")


def test_a_file_dialog_says_which_window_asks(page):
    """The portal gets the window's name in Wayland's way or X11's."""
    wayland, x11 = Protocols(page, "windows"), Probe(page, "x11", x11=True)
    handle = next(line for line in wayland.lines() if line.startswith("handle ")).split()[1]
    x11.do("xid")
    xid = x11.wait_log(lambda line: line.startswith("xid "), 5, "the X11 window's number").split()[1]

    asked = [(f"wayland:{handle}", wayland.id), (f"x11:{xid}", x11.id), ("wayland:made-up", None), ("", None)]
    for n, (parent, window) in enumerate(asked):
        since = page.mark()
        page.spawn(FILE_CHOOSER.format(n=n, parent=parent))
        dialog = page.expect(message("file_chooser"), 10, "the file dialog", since)
        assert dialog["window"] == window, parent
        assert "parent" not in dialog
        page.send({"t": "file_chooser_done", "id": dialog["id"]})
