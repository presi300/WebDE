#!/usr/bin/env python3
"""WebDE session test: what a session does for apps, over the wire protocol.

Run it with `nix develop -c ./tests/session.sh`. Like the smoke test it
starts a WebDE of its own (spare port, its own folders) and acts as the page
itself, with no browser. The apps it runs are in tests/apps (a scripted GTK
app, a layer-shell surface, a tray icon, a media player). It checks:

  windows     a Wayland app: its window and frames, a resize, maximize and
              fullscreen requests answered, a dialog on its parent, a popup,
              closing it
  x11         the same app through Xwayland: window, a menu, maximize, closing
  layer       a bar reserving space (the work area shrinks), a launcher
              taking the keyboard
  clipboard   from the page to an app, and from an app to the page
  dbus        the session's own bus; notifications and their actions; the
              tray and its menu; a media player and its controls
  activation  an app can't come to the front on its own, but can right after
              a click on its notification (bug 8)
  mixer       an app playing is listed (read-only: WirePlumber would remember
              a volume change user-wide)
  mic         the browser's microphone reaches the session's virtual
              microphone: an app recording there gets it
  input       mouse side buttons, a touchpad scroll and its end (bug 7), touch
  send_keys   keys sent to an app behind another reach only it, pressed then
              let go backwards; the one in front keeps the keyboard
  timing      frames an app queues (fifo) are each shown in turn, and each
              one's time reported (presentation-time); without fifo only the
              newest is; one with a time waits for it (commit-timing); a
              hidden window's queue moves on; a game's window goes to video
              at its first new frame (content-type)
  gestures    a touchpad pinch, and a pen's pressure, tilt, buttons and
              eraser, for an app that knows them; for another the pen is a
              mouse
  x11_grab    an X11 launcher that grabs the keyboard gets the keys until it
              closes or the user goes to another window
  x11_blink   an X11 menu hidden and shown again at once stays shown, and
              doesn't go on blinking by itself
  x11_remap   an X11 window hidden and shown again before it was ever drawn
              (games do this as they start) shows what it draws from then on
  x11_state   X11 hears which window is active (none while a Wayland one is),
              and an X11 app that minimizes itself that it is, and that it
              isn't once it's in front again
  x11_screen  with bars that hide for a full-screen window, X11 apps get the
              whole screen's size and the area the bars leave free; a window
              full screen before it's shown arrives as one
  sandbox     an app in a sandbox (security-context) opens windows, but can't
              watch the clipboard; its socket goes when the sandbox does
  gpu         (with a GPU) an app that draws without waiting: only the frames
              shown are read from the GPU, it draws a few per refresh rather
              than all it can, also out of sight; the right pixels arrive
  sessions    a second session is independent, and ends

Standard library only, apart from what the apps need (the dev shell has it).
"""

import argparse
import glob
import os
import re
import shutil
import sys
import time
import zlib

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import smoke  # noqa: E402
from smoke import Failed, check  # noqa: E402

APPS = os.path.join(smoke.ROOT, "tests/apps")
SCREEN = (1280, 800)
# evdev codes
BTN_LEFT, BTN_RIGHT, BTN_SIDE, BTN_EXTRA = 0x110, 0x111, 0x113, 0x114
# How long after a click on a notification or the tray an app may come to
# the front (SHELL_CLICK_GRACE in src/protocols.rs).
SHELL_CLICK_GRACE = 5
# A point in the probe's window body, below its button.
BODY = (200, 220)


class Page:
    """The test's side of a session socket: sends like a page, and keeps
    every message so a check can look back as well as wait."""

    def __init__(self, ws, ack=False):
        self.ws = ws
        self.ack = ack  # acknowledge frames, as a page that keeps up does
        self.seen = []
        self.frames = set()
        self.codecs = {}  # window: the codecs of its frames, in order
        self.corners = {}  # window: its first pixel, from its last still frame
        self.icons = {}  # window: its icon's type and data
        self.last_click = 0.0

    def send(self, msg):
        self.ws.send(msg)

    def mark(self):
        return len(self.seen)

    def _read(self, timeout):
        m = self.ws.recv(timeout)
        if not m:
            return
        kind, msg = m
        if kind == "text":
            self.seen.append(msg)
        elif msg[:1] == b"\x05":
            at = 6 + msg[5]
            self.icons[int.from_bytes(msg[1:5], "little")] = (msg[6:at].decode(), msg[at:])
        elif msg[:1] == b"\x07" and len(msg) >= 5:
            wid = int.from_bytes(msg[1:5], "little")
            self.frames.add(wid)
            if self.ack:
                self.send({"t": "ack", "id": wid, "seq": int.from_bytes(msg[5:9], "little"), "held": 0})
            self.codecs.setdefault(wid, []).append(msg[17])
            if msg[17] == PNG and msg[21:29] == bytes(8):
                self.corners[wid] = first_pixel(msg[37:])

    def pump(self, seconds):
        end = time.time() + seconds
        while time.time() < end:
            self._read(end - time.time())

    def expect(self, pred, timeout, what, since=0):
        """The first message from `since` on for which pred(msg) is true."""
        end = time.time() + timeout
        i = since
        while True:
            while i < len(self.seen):
                if pred(self.seen[i]):
                    return self.seen[i]
                i += 1
            if time.time() >= end:
                raise Failed(f"timed out waiting for {what}")
            self._read(end - time.time())

    def none(self, pred, seconds, what, since=0):
        """No message matching pred arrives within `seconds`."""
        self.pump(seconds)
        bad = [m for m in self.seen[since:] if pred(m)]
        check(not bad, f"{what}: {bad[:1]}")

    def frame(self, wid, timeout, what):
        end = time.time() + timeout
        while wid not in self.frames:
            if time.time() >= end:
                raise Failed(f"timed out waiting for {what}")
            self._read(end - time.time())

    def send_click(self, msg):
        """A click in the shell (a notification, the tray): the app may
        come to the front for a while after it."""
        self.last_click = time.time()
        self.send(msg)

    def spawn(self, cmd):
        self.send({"t": "spawn", "cmd": cmd})

    def click(self, wid, x, y, button=BTN_LEFT):
        self.send({"t": "motion", "id": wid, "x": x, "y": y, "dx": 0, "dy": 0})
        self.send({"t": "button", "button": button, "pressed": True})
        self.send({"t": "button", "button": button, "pressed": False})


def is_(t, **fields):
    return lambda m: m.get("t") == t and all(m.get(k) == v for k, v in fields.items())


class App:
    """A test app in tests/apps, with its folder (its log, its FIFO)."""

    def __init__(self, page, tmp, name, script, args="", env=""):
        self.page, self.dir = page, f"{tmp}/apps/{name}"
        os.makedirs(self.dir, exist_ok=True)
        page.spawn(f"{env} python3 {APPS}/{script} {self.dir} {args}".strip())
        self.wait_log(lambda line: line == "ready", 20, f"{name} to start")

    def lines(self):
        try:
            with open(f"{self.dir}/log") as f:
                return f.read().splitlines()
        except FileNotFoundError:
            return []

    def wait_log(self, pred, timeout, what, since=0):
        end = time.time() + timeout
        while True:
            for line in self.lines()[since:]:
                if pred(line):
                    return line
            if time.time() >= end:
                raise Failed(f"timed out waiting for {what} (its log: {self.lines()[-5:]})")
            self.page.pump(0.1)

    def mark(self):
        return len(self.lines())

    def do(self, cmd):
        fd = os.open(f"{self.dir}/ctl", os.O_WRONLY | os.O_NONBLOCK)
        try:
            os.write(fd, (cmd + "\n").encode())
        finally:
            os.close(fd)

    def stop(self):
        """For apps that have no window to close."""
        self.page.spawn(f"pkill -f {self.dir}")


class Probe(App):
    """The scripted GTK app (tests/apps/probe.py) and its main window."""

    def __init__(self, page, tmp, name, x11=False):
        since = page.mark()
        super().__init__(page, tmp, name, "probe.py", name, env=f"GDK_BACKEND={'x11' if x11 else 'wayland'}")
        self.win = page.expect(lambda m: m.get("t") == "new_toplevel" and m.get("title") == name, 15, f"{name}'s window", since)
        self.id = self.win["id"]
        page.frame(self.id, 15, f"a frame of {name}")


# ---------------------------------------------------------------- checks

def check_windows(page, tmp):
    p = Probe(page, tmp, "probe-wl")
    check(p.win.get("app_id") == "webde-probe" and not p.win.get("x11") and not p.win.get("parent"), f"its window: {p.win}")

    # A resize from the page: the app takes the size.
    m = page.mark()
    page.send({"t": "configure", "id": p.id, "w": 500, "h": 350, "maximized": False})
    page.expect(lambda g: g.get("t") == "geometry" and g.get("id") == p.id and (g.get("w"), g.get("h")) == (500, 350), 10, "the new size", m)

    # The app asks; the page decides and answers.
    for ask, field, state in (("maximize", "maximized", "maximized"), ("fullscreen", "fullscreen", "fullscreen")):
        m, lm = page.mark(), p.mark()
        p.do(ask)
        page.expect(is_(f"{ask}_request", id=p.id, on=True), 10, f"the {ask} request", m)
        page.send({"t": "configure", "id": p.id, "w": SCREEN[0], "h": SCREEN[1], "maximized": field == "maximized", "fullscreen": field == "fullscreen"})
        p.wait_log(lambda line: line.startswith("state") and state in line, 10, f"the app to be {state}", lm)
        m = page.mark()
        p.do("un" + ask)
        page.expect(is_(f"{ask}_request", id=p.id, on=False), 10, f"the un{ask} request", m)
        page.send({"t": "configure", "id": p.id, "w": 500, "h": 350, "maximized": False, "fullscreen": False})
        p.wait_log(lambda line: line.startswith("state") and state not in line, 10, f"the app to be no longer {state}", lm)

    # A dialog has its parent; a popup belongs to its window.
    m = page.mark()
    p.do("dialog")
    dialog = page.expect(lambda d: d.get("t") == "new_toplevel" and d.get("parent") == p.id, 10, "the dialog", m)
    p.do("close-dialog")
    page.expect(is_("destroy", id=dialog["id"]), 10, "the dialog to close", m)
    # A right click opens its menu: a popup of the window.
    m = page.mark()
    page.click(p.id, *BODY, BTN_RIGHT)
    popup = page.expect(is_("new_popup", parent=p.id), 10, "the menu (a popup)", m)
    p.do("unmenu")
    page.expect(is_("destroy", id=popup["id"]), 10, "the menu to close", m)

    # Closed from the page.
    m = page.mark()
    page.send({"t": "close", "id": p.id})
    page.expect(is_("destroy", id=p.id), 10, "the window to close", m)


def check_x11(page, tmp):
    p = Probe(page, tmp, "probe-x11", x11=True)
    check(p.win.get("x11") is True, f"an X11 window: {p.win}")
    m = page.mark()
    page.send({"t": "position", "id": p.id, "x": 100, "y": 100})
    page.click(p.id, *BODY, BTN_RIGHT)
    menu = page.expect(is_("new_override"), 10, "its menu (an override-redirect window)", m)
    p.do("unmenu")
    page.expect(is_("destroy", id=menu["id"]), 10, "the menu to close", m)
    m = page.mark()
    p.do("maximize")
    page.expect(is_("maximize_request", id=p.id, on=True), 10, "the maximize request", m)
    m = page.mark()
    page.send({"t": "close", "id": p.id})
    page.expect(is_("destroy", id=p.id), 10, "the window to close (WM_DELETE_WINDOW)", m)


def check_layer(page, tmp):
    m = page.mark()
    bar = App(page, tmp, "bar", "layer.py", "bar")
    surf = page.expect(is_("new_layer", namespace="webde-test-bar"), 10, "the bar's layer surface", m)
    check(surf.get("layer") == 2 and surf.get("keyboard") == "none", f"a top-layer bar without the keyboard: {surf}")
    page.expect(lambda w: w.get("t") == "work_area" and w.get("y") == 30 and w.get("h") == SCREEN[1] - 30, 10, "the work area below the bar", m)

    m = page.mark()
    launcher = App(page, tmp, "launcher", "layer.py", "launcher")
    surf = page.expect(is_("new_layer", namespace="webde-test-launcher"), 10, "the launcher's layer surface", m)
    check(surf.get("layer") == 3 and surf.get("keyboard") == "exclusive", f"an overlay taking the keyboard: {surf}")
    page.pump(0.5)
    page.send({"t": "key", "code": smoke.KEYS["t"], "pressed": True})
    page.send({"t": "key", "code": smoke.KEYS["t"], "pressed": False})
    launcher.wait_log(lambda line: line == "key t", 10, "a key typed into the launcher")

    m = page.mark()
    bar.stop()
    launcher.stop()
    page.expect(lambda w: w.get("t") == "work_area" and w.get("y") == 0 and w.get("h") == SCREEN[1], 10, "the whole screen free again", m)


def check_clipboard(page, tmp):
    page.send({"t": "set_clipboard", "text": "from the page 123"})
    page.pump(0.5)
    out = f"{tmp}/pasted"
    page.spawn(f"wl-paste -n > {out}")
    end = time.time() + 10
    while time.time() < end and not (os.path.exists(out) and open(out).read()):
        page.pump(0.2)
    check(os.path.exists(out) and open(out).read() == "from the page 123", "an app pastes what the page copied")
    m = page.mark()
    page.spawn("wl-copy 'from an app 456'")
    page.expect(is_("clipboard", text="from an app 456"), 10, "what an app copied", m)


def check_dbus(page, tmp, hello):
    out = f"{tmp}/bus"
    page.spawn(f"sh -c 'echo \"$DBUS_SESSION_BUS_ADDRESS\" > {out}'")
    end = time.time() + 10
    while time.time() < end and not (os.path.exists(out) and open(out).read()):
        page.pump(0.2)
    bus = open(out).read().strip() if os.path.exists(out) else ""
    check(f"{tmp}/run" in bus, f"apps get the session's own bus: {bus!r}")

    # Notifications: shown, and their actions reach the app.
    p = Probe(page, tmp, "probe-notify")
    m, lm = page.mark(), p.mark()
    p.do("notify")
    n = page.expect(lambda x: x.get("t") == "notify" and x.get("summary") == "Probe", 10, "the notification", m)
    check(any(a.get("key") == "default" for a in n.get("actions", [])), f"its action: {n}")
    page.send_click({"t": "notification_action", "id": n["id"], "action": "default"})
    p.wait_log(lambda line: line == "action default", 10, "the action to reach the app", lm)
    page.send({"t": "close", "id": p.id})

    # The tray, and an item's menu.
    check(hello.get("tray"), "the session has a tray")
    check(hello.get("app_shortcuts_problem", "missing") is None, f"apps can ask for shortcuts ({hello.get('app_shortcuts_problem', 'missing')})")
    m = page.mark()
    tray_dir = f"{tmp}/apps/tray"
    os.makedirs(tray_dir, exist_ok=True)
    page.spawn(f"python3 {APPS}/tray_item.py {tray_dir}/log")
    msg = page.expect(lambda x: x.get("t") == "tray" and any(i.get("app") == "webde-test-tray" for i in x.get("items", [])), 15, "the tray item", m)
    item = next(i for i in msg["items"] if i.get("app") == "webde-test-tray")
    check(item.get("title") == "Test Tray" and item.get("menu") and (item.get("icon") or "").startswith("data:image/png"), f"the item: {item}")
    tray = TrayLog(page, f"{tray_dir}/log")
    page.send_click({"t": "tray_activate", "id": item["id"], "kind": "primary", "x": 1, "y": 1})
    tray.wait(lambda line: line.startswith("Activate"), "a click on the item")
    m = page.mark()
    page.send({"t": "tray_menu", "id": item["id"]})
    menu = page.expect(is_("tray_menu", id=item["id"]), 10, "the item's menu", m)
    labels = str(menu.get("items"))
    check("Hello" in labels and "Inner item" in labels and "Hidden" not in labels, f"the menu: {labels[:300]}")
    page.send_click({"t": "tray_menu_event", "id": item["id"], "item": 1})
    tray.wait(lambda line: line == "Event 1 clicked", "a click on a menu item")
    page.spawn(f"pkill -f {tray_dir}")

    # A media player and its controls.
    media_dir = f"{tmp}/apps/media"
    os.makedirs(media_dir, exist_ok=True)
    m = page.mark()
    page.spawn(f"python3 {APPS}/media_player.py {media_dir}/log")
    msg = page.expect(lambda x: x.get("t") == "media" and any(pl.get("title") == "First Song" for pl in x.get("players", [])), 15, "the media player", m)
    player = next(pl for pl in msg["players"] if pl.get("title") == "First Song")
    check(player.get("status") == "Playing" and player.get("app") == "Test Player" and player.get("can_next"), f"the player: {player}")
    m = page.mark()
    page.send({"t": "media", "player": player["id"], "action": "next"})
    page.expect(lambda x: x.get("t") == "media" and any(pl.get("title") == "Second Song" for pl in x.get("players", [])), 10, "the next track", m)
    page.send({"t": "media", "player": player["id"], "action": "play_pause"})
    page.expect(lambda x: x.get("t") == "media" and any(pl.get("status") == "Paused" for pl in x.get("players", [])), 10, "paused", m)
    page.spawn(f"pkill -f {media_dir}")


class TrayLog:
    """Waits for lines in a log file while keeping the socket read."""

    def __init__(self, page, path):
        self.page, self.path = page, path

    def wait(self, pred, what, timeout=10):
        end = time.time() + timeout
        while time.time() < end:
            if os.path.exists(self.path) and any(pred(line) for line in open(self.path).read().splitlines()):
                return
            self.page.pump(0.1)
        raise Failed(f"timed out waiting for {what}")


def check_activation(page, tmp):
    a = Probe(page, tmp, "probe-front")
    b = Probe(page, tmp, "probe-other")
    # The other window is in front and has the keyboard, and no click in
    # the shell is recent (the session allows SHELL_CLICK_GRACE after one).
    page.send({"t": "focus", "id": b.id})
    page.pump(max(0.5, page.last_click + SHELL_CLICK_GRACE + 0.5 - time.time()))
    m = page.mark()
    a.do("present")
    page.none(is_("activate", id=a.id), 2, "an app came to the front on its own", m)
    # After a click on its notification, it may.
    m, lm = page.mark(), a.mark()
    a.do("notify")
    n = page.expect(lambda x: x.get("t") == "notify" and x.get("summary") == "Probe", 10, "the notification", m)
    page.send_click({"t": "notification_action", "id": n["id"], "action": "default"})
    # (The session sends no ActivationToken yet: the app asks with a token
    # of its own, allowed for a while after the click.)
    a.wait_log(lambda line: line == "action default", 10, "the action to reach the app", lm)
    page.expect(is_("activate", id=a.id), 10, "the app to come to the front after its notification was clicked", m)
    for p in (a, b):
        page.send({"t": "close", "id": p.id})


def check_mixer(page, hello):
    if not hello.get("audio"):
        raise Failed("the session has no sound (is PipeWire/PulseAudio running?)")
    m = page.mark()
    # As the smoke test plays: short, never moved to another output.
    page.spawn("head -c 960000 /dev/urandom | timeout 6 pacat --rate=48000 --channels=2 --format=s16le "
               "--client-name=webde-session-test --property=node.dont-reconnect=true")
    page.expect(lambda x: x.get("t") == "mixer" and any(a.get("name") == "webde-session-test" for a in x.get("apps", [])), 15,
                "the app playing in the mixer", m)


def check_mic(page, hello, tmp):
    """The browser's microphone reaches the session's virtual microphone."""
    if not hello.get("audio"):
        raise Failed("the session has no sound (is PipeWire/PulseAudio running?)")
    source = "webde_" + "".join(c if c.isalnum() else "_" for c in hello["socket"]) + "_mic"
    out = f"{tmp}/mic.raw"
    # An app recording from it, as apps in the session do.
    page.spawn(f"timeout 5 parec --device={source} --raw --format=s16le --rate=48000 --channels=1 "
               f"--client-name=webde-mic-test --property=node.dont-reconnect=true > {out}")
    page.pump(1)
    # 3 s of noise from the "browser", in 20 ms messages, as the page sends it.
    for _ in range(150):
        page.send(b"\x02" + os.urandom(1920))
        page.pump(0.02)
    page.send({"t": "mic_off"})
    end = time.time() + 6
    while time.time() < end and not (os.path.exists(out) and any(open(out, "rb").read())):
        page.pump(0.3)
    data = open(out, "rb").read() if os.path.exists(out) else b""
    check(any(data), f"the microphone's sound recorded in the session ({len(data)} bytes, all silent)")


def check_input(page, tmp):
    p = Probe(page, tmp, "probe-input")
    page.send({"t": "position", "id": p.id, "x": 100, "y": 100})
    page.send({"t": "focus", "id": p.id})
    page.pump(0.5)
    lm = p.mark()
    x, y = BODY
    page.click(p.id, x, y, BTN_SIDE)
    page.click(p.id, x, y, BTN_EXTRA)
    p.wait_log(lambda line: line == "button 8", 10, "the back button", lm)
    p.wait_log(lambda line: line == "button 9", 10, "the forward button", lm)
    # A touchpad scroll (not in steps), then its end.
    for _ in range(3):
        page.send({"t": "axis", "dx": 0, "dy": 10, "discrete": False})
    page.send({"t": "axis_stop", "v": True})
    p.wait_log(lambda line: line.startswith("scroll ") and line != "scroll stop", 10, "the scroll", lm)
    p.wait_log(lambda line: line == "scroll stop", 10, "the end of the scroll", lm)
    page.send({"t": "touch", "kind": "down", "id": p.id, "slot": 0, "x": x, "y": y})
    page.send({"t": "touch", "kind": "up", "id": p.id, "slot": 0})
    p.wait_log(lambda line: line == "touch begin", 10, "a touch", lm)
    p.wait_log(lambda line: line == "touch end", 10, "its end", lm)
    page.send({"t": "close", "id": p.id})


def check_send_keys(page, tmp):
    """Keys sent to an app behind another (a shortcut's "send keys to an
    app"): only it gets them, and the one in front keeps the keyboard."""
    a = Probe(page, tmp, "probe-behind")
    b = Probe(page, tmp, "probe-ahead")
    page.send({"t": "focus", "id": b.id})
    page.pump(0.5)
    la, lb = a.mark(), b.mark()
    page.send({"t": "send_keys", "id": a.id, "codes": [29, 42, smoke.KEYS["m"]]})  # Ctrl+Shift+M
    a.wait_log(lambda line: line == "key release Control_L ctrl", 10, "the last key to be let go", la)
    keys = [x for x in a.lines()[la:] if x.startswith("key ")]
    check(keys == ["key press Control_L -", "key press Shift_L ctrl", "key press M ctrl,shift", "key release M ctrl,shift",
                   "key release Shift_L ctrl,shift", "key release Control_L ctrl"], f"Ctrl+Shift+M pressed, then let go backwards: {keys}")
    # The window in front still has the keyboard, and got none of them.
    page.send({"t": "key", "code": smoke.KEYS["t"], "pressed": True})
    page.send({"t": "key", "code": smoke.KEYS["t"], "pressed": False})
    b.wait_log(lambda line: line == "key release t -", 10, "a key to reach the window in front", lb)
    got = [x for x in b.lines()[lb:] if x.startswith("key ")]
    check(got == ["key press t -", "key release t -"], f"the one in front got only its own key: {got}")
    check(len([x for x in a.lines()[la:] if x.startswith("key ")]) == 6, "the one behind didn't get it")
    for p in (a, b):
        page.send({"t": "close", "id": p.id})


class Protocols(App):
    """tests/apps/protocols.py and its window."""

    def __init__(self, page, tmp, what, title=None):
        since = page.mark()
        super().__init__(page, tmp, f"protocols-{what}", "protocols.py", what)
        self.win = page.expect(is_("new_toplevel", title=f"protocols {title or what}"), 10, f"the {what} window", since)
        self.id = self.win["id"]

    def ask(self, cmd, timeout=20):
        since = self.mark()
        self.do(cmd)
        line = self.wait_log(lambda x: x.startswith((cmd, "error")), timeout, f"the app's answer to {cmd}", since)
        return dict(f.split("=") for f in line.split()[1:]) if "=" in line else line


PNG, H264 = 1, 4


def first_pixel(png):
    """A PNG's first pixel (RGBA, not premultiplied)."""
    at, data = 8, b""
    while at < len(png):
        n = int.from_bytes(png[at:at + 4], "big")
        if png[at + 4:at + 8] == b"IDAT":
            data += png[at + 8:at + 8 + n]
        at += n + 12
    # (Filtered against the pixels before it, and there are none.)
    return tuple(zlib.decompress(data)[1:5])


def check_timing(page, tmp):
    p = Protocols(page, tmp, "timing")
    # 20 frames at 60 a second take about a third of a second.
    got = p.ask("fifo")
    check(got["shown"] == "20" and got["steps"] == "ok" and got["clock"] == "1", f"every queued frame shown, each a refresh later: {got}")
    check(250 <= int(got["span"]) <= 1500, f"at the display's pace: {got}")
    got = p.ask("mailbox")
    check(int(got["shown"]) <= 5 and int(got["discarded"]) >= 15, f"without fifo, only the newest: {got}")
    got = p.ask("timer")
    check(-1 <= int(got["late"]) <= 100, f"a timed frame waits for its time: {got}")
    # Nobody sees it: its frames move on (slowly), none is called shown.
    page.send({"t": "hidden", "id": p.id, "on": True})
    page.pump(0.3)
    p.do("fifo")
    page.pump(2.5)
    page.send({"t": "hidden", "id": p.id, "on": False})
    line = p.wait_log(lambda x: x.startswith("fifo") and "discarded=0" not in x, 20, "the hidden window's queue to move on")
    got = dict(f.split("=") for f in line.split()[1:])
    check(int(got["shown"]) + int(got["discarded"]) == 20 and 1 <= int(got["discarded"]) <= 5, f"a few taken unseen, the rest shown after: {got}")
    page.send({"t": "close", "id": p.id})
    p.stop()

    # One new frame a second: only a window that says it's a game is video.
    page.send({"t": "caps", "h264": True, "webp": False})
    for what, video in (("content-game", True), ("content-none", False)):
        q = Protocols(page, tmp, what)
        page.frame(q.id, 10, f"a frame of {what}")
        page.pump(1)
        page.codecs[q.id] = []
        q.do("frame")
        page.pump(1)
        codecs = page.codecs[q.id]
        check(codecs and (codecs[0] == H264) == video, f"{what}: its next frame {'is' if video else 'is not'} video: {codecs}")
        q.stop()
    page.send({"t": "caps", "h264": False, "webp": False})


def check_drawing(page, tmp):
    p = Protocols(page, tmp, "drawing")

    def corner(want, what):
        end = time.time() + 10
        near = lambda: all(abs(a - b) <= 1 for a, b in zip(page.corners.get(p.id, (-9,) * 4), want))
        while not near() and time.time() < end:
            page.pump(0.1)
        check(near(), f"{what}: {page.corners.get(p.id)}, not {want}")

    corner((0, 0, 255, 255), "a window of one blue pixel")
    for cmd, want, what in (
        ("fade", (0, 0, 255, 128), "faded to a half"),
        ("over", (0, 128, 127, 255), "half a green square over it"),
        ("left", (255, 0, 0, 255), "the left of a picture"),
        ("right", (0, 255, 0, 255), "moved to its right, nothing else changed"),
    ):
        p.do(cmd)
        corner(want, what)
    page.send({"t": "close", "id": p.id})
    p.stop()


def check_toplevels(page, tmp):
    since = page.mark()
    p = Protocols(page, tmp, "windows")
    dialog = page.expect(is_("new_toplevel", title="protocols dialog"), 10, "the second window", since)
    check(not dialog.get("parent"), f"on its own at first: {dialog}")
    m = page.mark()
    p.do("join")
    page.expect(is_("parent", id=dialog["id"], parent=p.id), 5, "the window to become the other's dialog", m)
    m = page.mark()
    p.do("leave")
    page.expect(is_("parent", id=dialog["id"], parent=None), 5, "and its own again", m)

    def icon(want, what):
        end = time.time() + 5
        while (got := page.icons.get(p.id, (None, b"")))[0] != want and time.time() < end:
            page.pump(0.1)
        check(got[0] == want, f"{what}: {got[0]}, {len(got[1])} bytes")
        return got[1]

    p.do("icon")
    data = icon("image/png", "the window's own icon")
    check(data[16:24] == (128).to_bytes(4, "big") * 2 and first_pixel(data) == (255, 0, 0, 255), f"the bigger of the two given: {data[:24]}")
    p.do("noicon")
    icon("", "no icon any more")
    page.frame(p.id, 5, "the app to have survived it")
    page.send({"t": "close", "id": p.id})
    p.stop()


def check_pulled(page, tmp):
    """A window that goes with a drag and drop (a browser tab)."""
    p = Protocols(page, tmp, "tab", "main")
    page.frame(p.id, 5, "its window")

    def press(on):
        if on:
            page.send({"t": "motion", "id": p.id, "x": 50, "y": 50, "dx": 1, "dy": 1})
        page.send({"t": "button", "button": BTN_LEFT, "pressed": on})

    m, log = page.mark(), p.mark()
    press(True)
    p.do("pull")
    page.expect(is_("dnd", on=True), 5, "the drag", m)
    tab = page.expect(is_("new_toplevel", title="protocols tab"), 5, "the tab as a window", m)
    check(tab.get("drag") == {"x": 20, "y": 10}, f"that goes with the pointer: {tab}")
    page.send({"t": "motion", "id": p.id, "x": 80, "y": 60, "dx": 1, "dy": 1})
    press(False)
    page.expect(is_("dnd", on=False), 5, "the drag to end", m)
    p.wait_log(lambda x: x == "cancelled", 5, "the source to be told", log)
    # Dropped (first): not back to where it came from.
    check([x for x in p.lines()[log:] if x != "started"] == ["dropped", "cancelled"], f"dropped where it was: {p.lines()[log:]}")

    # The same window again, shown already.
    m = page.mark()
    press(True)
    p.do("carry")
    page.expect(is_("drag_window", id=tab["id"], drag={"x": 20, "y": 10}), 5, "the window to go with the next drag", m)
    press(False)
    page.expect(is_("dnd", on=False), 5, "that drag to end", m)
    page.none(lambda x: x.get("t") == "destroy", 0.3, "its windows stay", m)
    page.send({"t": "close", "id": p.id})
    p.stop()


def check_named(page, tmp):
    """An app's window comes back as it was when the app is opened again."""
    def start(what):
        log = f"{tmp}/apps/protocols-{what}/log"
        if os.path.exists(log):
            os.remove(log)
        p = Protocols(page, tmp, what, "named")
        page.frame(p.id, 5, "its window")
        page.expect(is_("geometry", id=p.id, w=400), 5, "its size")
        return p, p.lines()[:2]

    def stop(p):
        m = page.mark()
        p.stop()
        page.expect(is_("destroy", id=p.id), 5, "it to close", m)

    p, said = start("named-launch")
    check(said == ["session created", "window new 0x0"], f"new at first: {said}")
    check(not p.win.get("wm"), f"with no place: {p.win}")
    place = {"x": 222, "y": 111, "z": 14, "desk": 1, "min": False, "max": False, "fs": False}
    page.send({"t": "wm", "id": p.id, "s": place})
    page.pump(0.3)
    stop(p)
    p, said = start("named-launch")
    check(said == ["session restored", "window restored 400x300"], f"back at its size: {said}")
    check(p.win["wm"] == {"x": 222, "y": 111, "max": False}, f"and its place, on the desktop shown: {p.win['wm']}")
    page.send({"t": "wm", "id": p.id, "s": place})
    page.pump(0.3)
    stop(p)
    p, said = start("named-restore")
    check(p.win["wm"] == place, f"after a crash, exactly as it was: {p.win['wm']}")
    stop(p)


def check_gestures(page, tmp):
    """Pinches and pens: as what they are for an app that knows them."""
    p = Protocols(page, tmp, "input")
    page.frame(p.id, 5, "its window")
    page.send({"t": "motion", "id": p.id, "x": 50, "y": 60})
    lm = p.mark()
    for m in ({"scale": 1.5}, {"scale": 2, "rotation": 10}, {"end": True}, {"end": True}):
        page.send({"t": "pinch", **m})
    p.wait_log(lambda x: x == "pinch end cancelled=0", 5, "the pinch to end", lm)
    page.pump(0.3)
    got = [x for x in p.lines()[lm:] if x.startswith("pinch")]
    check(got == ["pinch begin fingers=2", "pinch scale=1.5 turn=0.0", "pinch scale=2.0 turn=10.0", "pinch end cancelled=0"], f"a pinch, once: {got}")

    def pen(until, *samples):
        lm = p.mark()
        for s in samples:
            page.send({"t": "pen", "id": p.id, **s} if s else {"t": "pen_away"})
        p.wait_log(lambda x: x == until, 5, until, lm)
        page.pump(0.2)
        return [x for x in p.lines()[lm:] if not x.startswith("pointer motion")]

    got = pen("tilt 30.0,-10.0", {"x": 20, "y": 30, "tilt": [30, -10]})
    check(got == ["pointer leave", "in pen", "at 20.0,30.0", "at 20.0,30.0", "pressure 0", "tilt 30.0,-10.0", "turn 0.0"], f"a pen over it, the mouse gone: {got}")
    got = pen("up", {"x": 21, "y": 30, "buttons": 1, "pressure": 0.5, "twist": 90}, {"x": 900, "y": 30, "buttons": 1, "pressure": 1}, {"x": 22, "y": 30})
    check([x for x in got if not x.startswith(("tilt", "turn"))] ==
          ["at 21.0,30.0", "pressure 32768", "down", "at 900.0,30.0", "pressure 65535", "at 22.0,30.0", "pressure 0", "up"],
          f"a stroke that goes past the window's edge, with its pressure: {got}")
    check("turn 90.0" in got, f"and how the pen is turned: {got}")
    got = pen("button 0x14b 0", {"x": 22, "y": 30, "buttons": 2}, {"x": 22, "y": 30})
    check([x for x in got if x.startswith(("button", "down"))] == ["button 0x14b 1", "button 0x14b 0"], f"the button on its side, in the air: {got}")
    got = pen("out", {"x": 22, "y": 30, "buttons": 32, "pressure": 0.2}, None)
    check([x for x in got if not x.startswith(("at", "tilt", "turn"))] == ["out", "in eraser", "pressure 13107", "down", "up", "out"], f"its other end: {got}")
    check(not [x for x in p.lines() if x.startswith("pointer button")], "none of it as a mouse's")
    page.send({"t": "close", "id": p.id})
    p.stop()

    # An ordinary app's clicks come from a pen too, though it's not a mouse
    # to it: GTK asks for pens itself, Xwayland does for X11 apps.
    for x11 in (False, True):
        g = Probe(page, tmp, f"pen-{'x11' if x11 else 'gtk'}", x11=x11)
        page.send({"t": "position", "id": g.id, "x": 100, "y": 100})
        page.send({"t": "focus", "id": g.id})
        page.pump(0.5)
        lm = g.mark()
        x, y = BODY
        for s in ({}, {"buttons": 1, "pressure": 0.5}, {}, {"buttons": 2}, {}):
            page.send({"t": "pen", "id": g.id, "x": x, "y": y, **s})
        g.wait_log(lambda line: line == "button 1", 5, "a pen's click", lm)
        page.send({"t": "pen_away"})
        page.send({"t": "close", "id": g.id})

    # One that doesn't ask gets a mouse.
    q = Protocols(page, tmp, "no-pens")
    page.frame(q.id, 5, "its window")
    lm = q.mark()
    for s in ({"x": 20, "y": 30}, {"x": 21, "y": 30, "buttons": 1, "pressure": 0.5}, {"x": 25, "y": 30, "buttons": 1, "pressure": 0.5}, {"x": 25, "y": 30}):
        page.send({"t": "pen", "id": q.id, **s})
    page.send({"t": "pen_away"})
    q.wait_log(lambda x: x == "pointer leave", 5, "the pen to leave", lm)
    got = q.lines()[lm:]
    check(got == ["pointer enter", "pointer motion 21.0,30.0", "pointer button 0x110 1", "pointer motion 25.0,30.0", "pointer motion 25.0,30.0",
                  "pointer button 0x110 0", "pointer leave"], f"an app that doesn't know pens gets a mouse: {got}")
    page.send({"t": "close", "id": q.id})
    q.stop()


def check_x11_grab(page, tmp):
    """An X11 launcher takes the keyboard from a Wayland window, and gives it
    back; a click on another window takes it from the launcher."""
    x = Probe(page, tmp, "grab-x11", x11=True)
    a = Probe(page, tmp, "grab-wayland")

    def key(p, want, what):
        lm = p.mark()
        page.send({"t": "key", "code": smoke.KEYS["m"], "pressed": True})
        page.send({"t": "key", "code": smoke.KEYS["m"], "pressed": False})
        p.wait_log(lambda line: line == want, 5, what, lm)

    page.send({"t": "focus", "id": a.id})
    page.pump(0.5)
    key(a, "key press m -", "a key in the Wayland window")
    for end in ("close-launcher", "focus"):
        lm = x.mark()
        x.do("launcher")
        x.wait_log(lambda line: line == "launcher grabbed", 5, "the grab", lm)
        page.pump(0.5)
        la = a.mark()
        key(x, "launcher m", "a key in the launcher")
        check(not [k for k in a.lines()[la:] if k.startswith("key ")], "and not in the Wayland window")
        if end == "focus":
            page.send({"t": "focus", "id": a.id})
        else:
            x.do(end)
        page.pump(0.5)
        key(a, "key press m -", f"a key in the Wayland window after {end}")
    for p in (x, a):
        page.send({"t": "close", "id": p.id})


def check_x11_blink(page, tmp):
    """An X11 window hidden and shown again before we've seen it hide."""
    x = Probe(page, tmp, "blink", x11=True)
    x.do("launcher")
    x.wait_log(lambda line: line == "launcher grabbed", 5, "the launcher")
    page.pump(0.5)
    lm = x.mark()
    for _ in range(5):
        x.do("blink")
        page.pump(0.3)
    lm2 = x.mark()
    page.pump(1)
    shown = x.lines()[lm:].count("launcher shown")
    check(x.lines()[lm2:].count("launcher shown") == 0, f"the launcher went on blinking: shown {shown} times")
    check(shown >= 5, f"the launcher was shown {shown} times")
    page.send({"t": "close", "id": x.id})


def check_x11_remap(page, tmp):
    """Each time it's shown it has a new surface, and the first one only
    reaches us once X11 has already said that it's gone."""
    for kind in ("menu", "window"):
        for ms in (0, 0.3, 2, 10):
            title = f"remap {kind} {ms}"
            m = page.mark()
            page.frames.clear()
            page.spawn(f"exec python3 {APPS}/remap.py {kind} {ms} '{title}' 6")
            live = []

            def drawn():
                live[:] = [k["id"] for k in page.seen[m:] if k.get("t") in ("new_toplevel", "new_override")]
                for k in page.seen[m:]:
                    if k.get("t") == "destroy" and k["id"] in live:
                        live.remove(k["id"])
                return live and all(i in page.frames for i in live)

            end = time.time() + 5
            while not drawn():
                check(time.time() < end, f"{title}: " + (f"window {live} stays empty" if live else "it never came"))
                page.pump(0.1)
            page.pump(0.3)
            check(drawn() and len(live) == 1, f"{title}: the windows there are: {live}")


def check_x11_state(page, tmp):
    """What Wine games go by: the active window, and being minimized."""
    x = Probe(page, tmp, "state-x11", x11=True)
    a = Probe(page, tmp, "state-wayland")

    def active(want, what):
        page.pump(0.5)
        lm = x.mark()
        x.do("active")
        x.wait_log(lambda line: line.startswith("active "), 5, "the active window", lm)
        said = [k for k in x.lines()[lm:] if k.startswith("active ")][-1]
        check(said == f"active {want}", f"{what}: {said}")

    for _ in range(2):
        page.send({"t": "focus", "id": x.id})
        active("me", "with the X11 window in front")
        page.send({"t": "focus", "id": a.id})
        active("none", "with the Wayland window in front")
    page.send({"t": "focus", "id": x.id})
    page.pump(0.5)
    lm = x.mark()
    x.do("minimize")
    x.wait_log(lambda line: line.startswith("state") and "iconified" in line, 5, "the app to hear it's minimized", lm)
    lm = x.mark()
    page.send({"t": "focus", "id": x.id})
    x.wait_log(lambda line: line.startswith("state") and "iconified" not in line, 5, "the app to hear it's back", lm)
    # The page's button: told in what it keeps about its windows.
    lm = x.mark()
    page.send({"t": "wm", "id": x.id, "s": {"min": True}})
    x.wait_log(lambda line: line.startswith("state") and "iconified" in line, 5, "the app to hear the user minimized it", lm)
    for p in (x, a):
        page.send({"t": "close", "id": p.id})


def check_x11_screen(page, tmp):
    """What a game sizes itself by as it starts."""
    x = Probe(page, tmp, "screen-x11", x11=True)
    w, h = SCREEN
    page.send({"t": "output", "w": w, "h": h - 44, "scale": 1, "full": [w, h]})
    page.pump(1)
    x.do("screen")
    line = x.wait_log(lambda line: line.startswith("screen "), 5, "the screen's size")
    check(line == f"screen {w} {h} work {w} {h - 44}", line)
    m = len(page.seen)
    x.do("big")
    new = page.expect(lambda k: k.get("t") == "new_toplevel" and k.get("title") == "probe big", 10, "the full-screen window", m)
    check(new["fullscreen"], "it's full screen from the start")
    x.do("close-big")
    page.send({"t": "output", "w": w, "h": h, "scale": 1})
    page.send({"t": "close", "id": x.id})


def check_sandbox(page, tmp):
    """A sandboxed app can't watch the clipboard, nor make sandboxes."""
    p = Protocols(page, tmp, "sandbox")
    page.frame(p.id, 5, "a window from inside the sandbox")
    line = p.wait_log(lambda x: x.startswith("missing"), 5, "what's missing there")
    check(line.split()[1:] == ["ext_data_control_manager_v1", "wp_security_context_manager_v1", "zwlr_data_control_manager_v1"], line)
    p.do("close")
    p.wait_log(lambda x: x in ("closed", "still there"), 15, "its socket")
    check(p.lines()[-1] == "closed", "its socket goes with it")
    page.send({"t": "close", "id": p.id})
    p.stop()


def check_gpu(binary, tmp):
    if not glob.glob("/dev/dri/renderD*") or not shutil.which("vkcube"):
        print("        (no GPU here: skipped)", flush=True)
        return
    # A WebDE of its own: the others run without the GPU.
    tmp = f"{tmp}/gpu"
    os.mkdir(tmp)
    w = smoke.WebDE(binary, tmp, smoke.free_port(), True)
    w.env["WEBDE_CHECK_DAMAGE"] = "true"
    try:
        w.start()
        cookie = w.login(w.cli("--login-link")[1].strip().replace("http:", "https:"))
        check(w.post("/api/password", {"new": smoke.PASSWORD}, cookie=cookie)[0] == 200, "setting the password")
        ws, _ = smoke.open_socket(w, cookie, smoke.check_session(w, cookie))
        page = Page(ws, ack=True)

        def log():
            text = ""
            for f in glob.glob(f"{tmp}/logs/session-*.log"):
                if not f.endswith(".apps.log"):
                    with open(f) as x:
                        text += x.read()
            return text

        def rates(since):
            """(frames drawn, read from the GPU) a second, from the log."""
            got = re.findall(r"in ([\d.]+) s: (\d+) frames drawn, .*?\((\d+) read\)", log()[since:])
            check(got, "the session to log its frames")
            secs, drawn, read = (sum(float(g[i]) for g in got) for i in range(3))
            return drawn / secs, read / secs

        # Mailbox: never waits for the screen.
        page.spawn("vkcube --wsi wayland --present_mode 1 --width 200 --height 200 --suppress_popups")
        wid = page.expect(is_("new_toplevel"), 20, "the cube's window")["id"]
        page.frame(wid, 10, "a frame of the cube")
        page.pump(2.5)
        check(page.corners.get(wid) == (51, 51, 51, 255), f"the cube's grey background arrives: {page.corners.get(wid)}")
        drawn, read = rates(0)
        check(read <= 66, f"at most a screen's worth of frames is read: {read:.0f} a second")
        check(drawn <= 66 * 8, f"the app draws a few frames per refresh, not all it can: {drawn:.0f} a second")
        # Out of sight it goes on, unread, and shows again at once.
        page.send({"t": "hidden", "id": wid, "on": True})
        page.pump(0.5)
        page.frames.clear()
        page.pump(2)
        check(wid not in page.frames, "nothing is sent of a hidden window")
        at = len(log())
        page.send({"t": "hidden", "id": wid, "on": False})
        page.frame(wid, 3, "its frames, once shown again")
        page.pump(1.5)
        drawn, read = rates(at)
        check(drawn > 66 and read <= 66, f"out of sight it kept drawing, and little of it was read: {drawn:.0f}, {read:.0f} a second")
        page.send({"t": "close", "id": wid})

        # Sent as video, its frames stay on the GPU (odd sizes: video's are
        # even). The session compares each with what the CPU would compose.
        page.send({"t": "caps", "h264": True, "webp": True})
        at, since = len(log()), page.mark()
        page.spawn("vkcube --wsi wayland --present_mode 2 --width 501 --height 301 --suppress_popups")
        wid = page.expect(is_("new_toplevel"), 20, "the second cube's window", since)["id"]
        page.pump(4)
        if any(x in log() for x in ("GPU buffer:", "encoder unavailable", "can't take windows")):
            print("        (no video encoder on the GPU here: that part skipped)", flush=True)
        else:
            check(page.codecs.get(wid, [])[-5:] == [H264] * 5, f"it's sent as video: {page.codecs.get(wid, [])[-5:]}")
            kept = [int(n) for n in re.findall(r"\((\d+) by the GPU\)", log()[at:])]
            check(kept and kept[-1] >= 30, f"its frames aren't read back: {kept} drawn by the GPU")
            right = len(re.findall(r"drawing check: 501x301 right", log()[at:]))
            check(right >= 60, f"the GPU draws what the CPU would: {right} frames compared")
        page.send({"t": "close", "id": wid})

        # A video player's buffers: what RGB they make is up to the app to
        # say (2 is BT.709, 4 BT.601, 6 BT.2020; /1 full range, /2 limited).
        page.send({"t": "caps", "h264": False, "webp": False})
        p = Protocols(page, tmp, "yuv")
        for cmd, want in (
            (None, (204, 98, 24)),  # small, so BT.601, unless told
            ("2/2", (214, 104, 20)),
            ("2/1", (202, 105, 31)),
            ("4/1", (193, 99, 35)),
            ("6/2", (208, 96, 18)),
            ("4/2", (204, 98, 24)),
        ):
            if cmd:
                p.do(cmd)
            near = lambda: all(abs(a - b) <= 2 for a, b in zip(page.corners.get(p.id, (-9,) * 4), (*want, 255)))
            end = time.time() + 5
            while not near() and time.time() < end:
                page.pump(0.1)
            check(near(), f"YUV as {cmd}: {page.corners.get(p.id)}, not {want}")
        page.send({"t": "close", "id": p.id})
        bad = [x for x in log().split("\n") if "damage check" in x or ("drawing check" in x and "right" not in x)]
        check(not bad, f"every pixel is up to date: {bad[:2]}")
    finally:
        w.stop()


def check_sessions(w, cookie, page, tmp):
    status, info, _, _ = w.post("/api/sessions", {"name": "second"}, cookie=cookie)
    check(status == 200 and info.get("id"), f"a second session: {status} {info}")
    sid = info["id"]
    ws, _ = smoke.open_socket(w, cookie, sid)
    second = Page(ws)
    m = page.mark()
    Probe(second, tmp, "probe-second")
    page.none(lambda x: x.get("t") == "new_toplevel" and x.get("title") == "probe-second", 1, "the second session's window showed in the first", m)
    status, _, _, _ = w.request("DELETE", f"/api/sessions/{sid}", cookie=cookie)
    check(status == 200, f"ending it: {status}")
    end = time.time() + 15
    while time.time() < end and any(s["id"] == sid for s in w.get("/api/sessions", cookie=cookie)[1].get("sessions", [])):
        time.sleep(0.3)
    check(not any(s["id"] == sid for s in w.get("/api/sessions", cookie=cookie)[1].get("sessions", [])), "it's gone")
    try:
        second.pump(3)
        check(second.ws.closed, "its socket closes")
    except EOFError:
        pass


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--binary", default=os.path.join(smoke.ROOT, "target/release/webde"))
    ap.add_argument("--keep", action="store_true", help="keep the temporary folder (logs) afterwards")
    ap.add_argument("--only", help="run only these checks (comma-separated names)")
    args = ap.parse_args()
    tmp = f"/tmp/webdesessiontest{os.getpid()}"
    os.mkdir(tmp)
    w = smoke.WebDE(args.binary, tmp, smoke.free_port(), False)
    failed, done = [], 0
    print(f"WebDE session test on port {w.port} ({tmp})", flush=True)
    try:
        w.start()
        _, link, _ = w.cli("--login-link")
        cookie = w.login(link.strip().replace("http:", "https:"))
        check(w.post("/api/password", {"new": smoke.PASSWORD}, cookie=cookie)[0] == 200, "setting the password")
        sid = smoke.check_session(w, cookie)
        ws, hello = smoke.open_socket(w, cookie, sid)
        page = Page(ws)
        checks = [
            ("windows", lambda: check_windows(page, tmp)),
            ("x11", lambda: check_x11(page, tmp)),
            ("layer", lambda: check_layer(page, tmp)),
            ("clipboard", lambda: check_clipboard(page, tmp)),
            ("dbus", lambda: check_dbus(page, tmp, hello)),
            ("activation", lambda: check_activation(page, tmp)),
            ("mixer", lambda: check_mixer(page, hello)),
            ("mic", lambda: check_mic(page, hello, tmp)),
            ("input", lambda: check_input(page, tmp)),
            ("send_keys", lambda: check_send_keys(page, tmp)),
            ("timing", lambda: check_timing(page, tmp)),
            ("drawing", lambda: check_drawing(page, tmp)),
            ("toplevels", lambda: check_toplevels(page, tmp)),
            ("pulled", lambda: check_pulled(page, tmp)),
            ("named", lambda: check_named(page, tmp)),
            ("gestures", lambda: check_gestures(page, tmp)),
            ("x11_grab", lambda: check_x11_grab(page, tmp)),
            ("x11_blink", lambda: check_x11_blink(page, tmp)),
            ("x11_remap", lambda: check_x11_remap(page, tmp)),
            ("x11_state", lambda: check_x11_state(page, tmp)),
            ("x11_screen", lambda: check_x11_screen(page, tmp)),
            ("sandbox", lambda: check_sandbox(page, tmp)),
            ("gpu", lambda: check_gpu(args.binary, tmp)),
            ("sessions", lambda: check_sessions(w, cookie, page, tmp)),
        ]
        only = set(args.only.split(",")) if args.only else None
        for name, fn in checks:
            if only and name not in only:
                continue
            t = time.time()
            try:
                fn()
                done += 1
                print(f"  ok    {name} ({time.time() - t:.1f}s)", flush=True)
            except (Failed, EOFError, OSError) as e:
                failed.append(name)
                print(f"  FAIL  {name}: {e or type(e).__name__}", flush=True)
                page.pump(1)
    except (Failed, EOFError, OSError) as e:
        failed.append("setup")
        print(f"  FAIL  setup: {e or type(e).__name__}", flush=True)
    finally:
        w.stop()
        if failed or args.keep:
            print(f"logs: {tmp}/logs, {tmp}/server.out")
        else:
            shutil.rmtree(tmp, ignore_errors=True)
    print(f"{done} passed, {len(failed)} failed" + (f": {', '.join(failed)}" if failed else ""))
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
