"""The test apps in tests/apps, run in a session and told what to do."""

import os

from . import TEST_APPS
from .page import message


class App:
    """A test app. It has a folder of its own, with its log (what happened to
    it, one line each) and a FIFO it takes commands from; the commands and
    the lines are listed at the top of each app's file.

        since = app.mark()
        app.do("maximize")
        app.wait_log(lambda line: "maximized" in line, 10, "the app to be maximized", since)
    """

    def __init__(self, page, name, script, args="", env=""):
        self.page = page
        self.folder = f"{page.folder}/{name}"
        os.makedirs(self.folder, exist_ok=True)
        since = self.mark()
        page.spawn(f"{env} python3 {TEST_APPS}/{script} {self.folder} {args}".strip())
        self.wait_log("ready", 20, f"{name} to start", since)

    def do(self, command):
        fifo = os.open(f"{self.folder}/ctl", os.O_WRONLY | os.O_NONBLOCK)
        with open(fifo, "w") as f:
            f.write(command + "\n")

    def lines(self, since=0):
        """The lines of its log, from a mark on."""
        try:
            with open(f"{self.folder}/log") as f:
                return f.read().splitlines()[since:]
        except FileNotFoundError:
            return []

    def mark(self):
        """Where its log is now, for `since`."""
        return len(self.lines())

    def wait_log(self, line, timeout, what, since=0):
        """Wait for a line in its log: the line itself, or a condition on it."""
        matches = line if callable(line) else lambda text: text == line
        try:
            return self.page.until(lambda: next(filter(matches, self.lines(since)), None), timeout, what)
        except AssertionError as error:
            raise type(error)(f"{error}; its log: {self.lines(since)[-8:]}") from None

    def stop(self):
        """End the app itself. (What a test leaves running ends with its
        session.)"""
        self.page.spawn(f"pkill -f {self.folder}")


class Probe(App):
    """tests/apps/probe.py, an ordinary GTK app, with one window (its title
    is the app's name)."""

    # A point in its window, below its button.
    BODY = (200, 220)

    def __init__(self, page, name, x11=False, x11_class=None):
        """`x11_class`: another than GTK's own."""
        if x11:
            page.wait_for_x11()
        env = f"GDK_BACKEND={'x11' if x11 else 'wayland'}"
        if x11_class:
            env += f" PROBE_CLASS={x11_class}"
        since = page.mark()
        super().__init__(page, name, "probe.py", name, env=env)
        self.window = page.expect(message("new_toplevel", title=name), 15, f"{name}'s window", since)
        self.id = self.window["id"]
        page.wait_frame(self.id, what=f"a frame of {name}")

    def keys(self, since=0):
        """The keys it got: "key press a -", "key release a -", …"""
        return [line for line in self.lines(since) if line.startswith("key ")]


class Protocols(App):
    """tests/apps/protocols.py, which speaks Wayland by itself and tests one
    protocol at a time: `what` is the one (see the file for each)."""

    def __init__(self, page, what, title=None):
        since = page.mark()
        super().__init__(page, f"protocols-{what}", "protocols.py", what)
        self.window = page.expect(message("new_toplevel", title=f"protocols {title or what}"), 10, f"the {what} window", since)
        self.id = self.window["id"]

    def ask(self, command, timeout=20):
        """Do something and wait for its answer: "fifo shown=20 steps=ok"
        becomes {"shown": "20", "steps": "ok"}."""
        since = self.mark()
        self.do(command)
        return fields(self.wait_log(lambda line: line.startswith(command), timeout, f"the app's answer to {command}", since))


class LogOnly:
    """An app that only writes a log (tray_item.py, media_player.py)."""

    def __init__(self, page, script):
        self.page = page
        self.folder = f"{page.folder}/{script.removesuffix('.py')}"
        os.makedirs(self.folder, exist_ok=True)
        page.spawn(f"python3 {TEST_APPS}/{script} {self.folder}/log")

    lines, mark, wait_log = App.lines, App.mark, App.wait_log


def fields(line):
    """The "name=value" parts of a line."""
    return dict(part.split("=") for part in line.split()[1:])
