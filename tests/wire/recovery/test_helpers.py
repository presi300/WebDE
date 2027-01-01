"""A session gets over the programs it needs dying."""

import os
import signal
import subprocess

from harness.apps import LogOnly, Probe
from harness.page import message


def kill_helper(session, page, program, named):
    """Kill the session's Xwayland or bus, and wait until the page has been
    told and it runs again."""
    [old] = session.helpers(program)
    os.kill(old, signal.SIGKILL)
    page.expect(lambda m: m["t"] == "error" and named in m["msg"], 10, "the page to be told")
    page.until(lambda: set(session.helpers(program)) - {old}, 15, f"{program} to start again")
    page.pump(1)


def test_xwayland_dies(session, page):
    display = page.wait_for_x11()
    old = Probe(page, "old", x11=True)
    kill_helper(session, page, "Xwayland", "Xwayland")
    page.expect(message("destroy", id=old.id), 10, "the X11 window to go")
    assert page.wait_for_x11() == display, "on the same display, for apps that run already"
    Probe(page, "new", x11=True)


def test_the_bus_dies(session, page):
    """WebDE's services are on the new one: a tray icon shows."""
    page.wait_for_x11()  # (so that nothing is still starting)
    kill_helper(session, page, "dbus-daemon", "D-Bus")
    page.expect(message("tray", items=[]), 10, "the tray to be emptied")
    LogOnly(page, "tray_item.py")
    page.expect(lambda m: m["t"] == "tray" and m["items"], 15, "a tray icon on the new bus")


def test_the_bus_dies_while_an_app_keeps_the_screen_on(session, page):
    """It can't say any more that it's done, so it is."""
    page.wait_for_x11()
    page.spawn("gdbus call --session --dest org.freedesktop.impl.portal.desktop.webde --object-path /org/freedesktop/portal/desktop "
               "--method org.freedesktop.impl.portal.Inhibit.Inhibit /org/freedesktop/portal/desktop/request/1_1/t1 test '' 8 '{}'")
    page.expect(message("wake_lock", on=True), 15, "the screen to be kept on")
    since = page.mark()
    kill_helper(session, page, "dbus-daemon", "D-Bus")
    page.expect(message("wake_lock", on=False), 10, "the screen to be let go", since)


def test_the_sound_devices_go(page, sound):
    """As when the sound server restarts. (Only the session's own speaker is
    removed, found by its name.)"""
    sink = "webde_" + "".join(c if c.isalnum() else "_" for c in page.hello["socket"])
    modules = subprocess.run(["pactl", "list", "short", "modules"], capture_output=True, text=True, check=True).stdout
    [module] = [line.split("\t")[0] for line in modules.splitlines() if f"sink_name={sink} " in line + " "]

    page.send({"t": "audio", "on": True})
    page.pump(1)  # past what it says about its sound at first
    subprocess.run(["pactl", "unload-module", module], check=True)
    page.expect(lambda m: m["t"] == "error" and "sound devices" in m["msg"], 10, "the page to be told")
    since = page.mark()
    page.expect(lambda m: m["t"] == "mixer" and m.get("output") is not None, 20, "the devices to be back", since)

    page.spawn("head -c 960000 /dev/urandom | timeout 6 pacat --rate=48000 --channels=2 --format=s16le "
               "--client-name=webde-recovery-test --property=node.dont-reconnect=true")
    page.expect(lambda m: m["t"] == "mixer" and any(app["name"] == "webde-recovery-test" for app in m["apps"]), 15, "an app playing on the new devices", since)
