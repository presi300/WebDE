"""The test acting as the page: what it sends a session, and what it's told."""

import os
import struct
import time
import zlib

from .wait import Failed

# The screen the test says it has.
SCREEN = (1280, 800)

# How long after a click in the shell an app may come to the front, in
# seconds (SHELL_CLICK_GRACE in src/wayland/protocols.rs).
SHELL_CLICK_GRACE = 5

# Input codes, as in linux/input-event-codes.h.
LEFT, RIGHT, SIDE, EXTRA = 0x110, 0x111, 0x113, 0x114
KEYS = {"t": 20, "o": 24, "u": 22, "c": 46, "h": 35, "k": 37, " ": 57, "\n": 28, "s": 31, "m": 50, "e": 18, "ctrl": 29, "shift": 42}

# Binary messages, by their first byte, and the codecs of frames
# (see docs/reference/wire-protocol.md).
SOUND, ICON, FRAME, OPUS_SOUND, MICROPHONE, OPUS_MICROPHONE = 4, 5, 7, 8, 2, 7
PNG, H264, HEVC = 1, 4, 5


def message(type, **fields):
    """Matches a message of that type with those fields:

        page.expect(message("destroy", id=3), 10, "the window to close")
    """
    return lambda m: m.get("t") == type and all(m.get(k) == v for k, v in fields.items())


class Page:
    """A page connected to a session.

    Everything the session says is kept in `seen`, so a test can look back
    as well as wait. To look only at what came after some action, take a
    mark before it:

        since = page.mark()
        page.send({"t": "close", "id": window})
        page.expect(message("destroy", id=window), 10, "it to close", since)
    """

    def __init__(self, socket, folder):
        self.socket = socket
        self.folder = folder  # for the apps it starts, and their logs
        os.makedirs(folder, exist_ok=True)
        self.hello = None  # the session's first message: what it can do
        self.seen = []  # JSON messages, in order
        self.sounds = []  # sound messages, in order
        self.icons = {}  # by window: its icon's type and data
        self.codecs = {}  # by window: the codec of each piece of a frame
        self.sizes = {}  # by window: its last frame's width and height
        self.pieces = {}  # by window: the codec, place and data of each
        self.corners = {}  # by window: its top left pixel in its last still
        self.last_click = 0.0  # when shell_click was last used

    # -- talking to the session

    def say_hello(self):
        """What a page says first. (Without video or WebP, every frame is a
        PNG, which the tests can read.)"""
        self.send({"t": "caps", "h264": False, "webp": False})
        self.send({"t": "output", "w": SCREEN[0], "h": SCREEN[1], "scale": 1})
        self.send({"t": "visible", "on": True})
        self.hello = self.expect(message("hello"), 15, "the session's hello")

    def send(self, msg):
        """Send a message: a dict as JSON, or bytes."""
        self.socket.send(msg)

    def close(self):
        self.socket.close()

    # -- waiting

    def mark(self):
        """Where the messages are now, for `since`."""
        return len(self.seen)

    def pump(self, seconds):
        """Read what the session sends for a while."""
        end = time.time() + seconds
        while (left := end - time.time()) > 0:
            self._read(left)

    def until(self, condition, timeout, what):
        """Read messages until condition() is true, and return what it gave."""
        end = time.time() + timeout
        while not (got := condition()):
            if time.time() >= end:
                raise Failed(f"timed out waiting for {what}")
            self._read(0.1)
        return got

    def expect(self, matches, timeout, what, since=0):
        """The first message from `since` on that matches, waiting for it."""
        checked = since

        def found():
            nonlocal checked
            while checked < len(self.seen):
                checked += 1
                if matches(self.seen[checked - 1]):
                    return self.seen[checked - 1]
            return None

        try:
            return self.until(found, timeout, what)
        except Failed:
            types = [m.get("t") for m in self.seen[since:]]
            raise Failed(f"timed out waiting for {what}; messages since then: {types[-30:]}") from None

    def expect_none(self, matches, seconds, what, since=0):
        """No message from `since` on matches, for that long."""
        self.pump(seconds)
        found = [m for m in self.seen[since:] if matches(m)]
        assert not found, f"{what}: {found[0]}"

    def wait_frame(self, window, timeout=15, what="a frame of the window"):
        """Wait until something of the window has been drawn."""
        self.until(lambda: window in self.codecs, timeout, what)

    def forget_frames(self):
        """As if no frame had come yet."""
        self.codecs.clear()
        self.pieces.clear()

    # -- input

    def focus(self, window):
        self.send({"t": "focus", "id": window})

    def click(self, window, at, button=LEFT):
        x, y = at
        self.send({"t": "motion", "id": window, "x": x, "y": y, "dx": 0, "dy": 0})
        self.send({"t": "button", "button": button, "pressed": True})
        self.send({"t": "button", "button": button, "pressed": False})

    def type(self, keys):
        """Press and let go each key, for the window with the keyboard."""
        for key in keys:
            self.send({"t": "key", "code": KEYS[key], "pressed": True})
            self.send({"t": "key", "code": KEYS[key], "pressed": False})

    def shell_click(self, msg):
        """Send a click on something of the shell's (a notification, the
        tray). The app may come to the front for a while after one."""
        self.last_click = time.time()
        self.send(msg)

    def wait_out_clicks(self):
        """Wait until no click in the shell lets an app come to the front."""
        self.pump(max(0.5, self.last_click + SHELL_CLICK_GRACE + 0.5 - time.time()))

    # -- windows and apps

    def place(self, window, x=100, y=100):
        """Say where the window is on the screen."""
        self.send({"t": "position", "id": window, "x": x, "y": y})

    def resize(self, window, size, **state):
        """Give the window a size, and a state (maximized=True, …)."""
        self.send({"t": "configure", "id": window, "w": size[0], "h": size[1], "maximized": False, **state})

    def close_window(self, window):
        self.send({"t": "close", "id": window})

    def spawn(self, command):
        """Start an app in the session."""
        self.send({"t": "spawn", "cmd": command})

    def output_of(self, command, timeout=10):
        """What a shell command run in the session prints."""
        number = len(os.listdir(self.folder))
        path = f"{self.folder}/output-{number}"
        script = f"{path}.sh"
        with open(script, "w") as f:
            # (Renamed when done, so it's never read half written. Through cat: wl-paste goes by the
            # name of a file it writes to, and gives nothing for a ".part".)
            f.write(f"({command}) | cat > {path}.part; mv {path}.part {path}\n")
        self.spawn(f"sh {script}")
        self.until(lambda: os.path.exists(path), timeout, f"`{command}` to finish")
        with open(path) as f:
            return f.read().strip()

    def wait_for_x11(self):
        """Wait until apps the session starts can use X11, and return the
        display they get. (Xwayland takes a moment after a session starts.)"""
        return self.until(lambda: self.output_of('echo "$DISPLAY"'), 15, "Xwayland to be ready")

    # -- what arrives

    def _read(self, timeout):
        msg = self.socket.receive(max(0.01, timeout))
        if isinstance(msg, dict):
            self.seen.append(msg)
        elif msg and msg[0] in (SOUND, OPUS_SOUND):
            self.sounds.append(msg)
        elif msg and msg[0] == ICON:
            window, length = struct.unpack("<IB", msg[1:6])
            self.icons[window] = (msg[6:6 + length].decode(), msg[6 + length:])
        elif msg and msg[0] == FRAME and len(msg) >= 20:
            window, codec = struct.unpack("<I", msg[1:5])[0], msg[17]
            self.codecs.setdefault(window, []).append(codec)
            self.sizes[window] = struct.unpack("<II", msg[9:17])
            x, y, w, h = struct.unpack("<IIII", msg[21:37])
            self.pieces.setdefault(window, []).append((codec, (x, y, w, h), msg[37:]))
            # (An empty one says that the window is solid again.)
            if codec == PNG and (x, y) == (0, 0) and len(msg) > 37:
                self.corners[window] = first_pixel(msg[37:])


def first_pixel(png):
    """A PNG's top left pixel: (red, green, blue, alpha)."""
    at, data = 8, b""
    while at < len(png):
        length, kind = struct.unpack(">I4s", png[at:at + 8])
        if kind == b"IDAT":
            data += png[at + 8:at + 8 + length]
        at += length + 12
    # After a byte for the row's filter, which changes nothing here: it's
    # relative to the pixels before, and there are none.
    return tuple(zlib.decompress(data)[1:5])
