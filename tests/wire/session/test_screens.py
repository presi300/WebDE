"""Screens the browser shares with the session's apps (the ScreenCast
portal). In a PipeWire of the test's own."""

import os
import struct
import subprocess

import pytest

from harness import TEST_APPS
from harness.page import message
from harness.server import sound_server

SCREEN = 6
H264, VP8 = 0, 1
WIDTH, HEIGHT = 640, 400


@pytest.fixture
def page(new_webde, pipewire):
    webde = new_webde(**sound_server(pipewire))
    webde.set_up()
    session = webde.new_session("screens")
    page = session.connect()
    page.connect_again = session.connect
    yield page
    page.close()


class App:
    """tests/apps/screencast.py, and what it got."""

    def __init__(self, page, how=""):
        self.page = page
        self.file = f"{page.folder}/screen"
        since = page.mark()
        page.spawn(f"timeout 60 python3 {TEST_APPS}/screencast.py org.test.Meeting {self.file} {how}")
        self.id = page.expect(message("screen_request", app="org.test.Meeting", cursor=True), 10, "the app's question", since)["id"]

    def said(self):
        try:
            with open(f"{self.file}.log") as f:
                return f.read().splitlines()
        except FileNotFoundError:
            return []

    def share(self, w=WIDTH, h=HEIGHT, screen=True):
        since = self.page.mark()
        self.page.send({"t": "screen_share", "id": self.id, "w": w, "h": h, "screen": screen})
        self.page.expect(message("screens", list=[{"id": self.id, "on": True}]), 10, "pictures to be wanted", since)

    def pixel(self, x, y):
        """The colour there in the last whole picture (blue, green, red), or
        None before any."""
        size = WIDTH * HEIGHT * 4
        whole = os.path.getsize(self.file) // size if os.path.exists(self.file) else 0
        if not whole:
            return None
        with open(self.file, "rb") as f:
            f.seek((whole - 1) * size + (y * WIDTH + x) * 4)
            return tuple(f.read(3))


def encoded(app, colour, codec=VP8):
    path = f"{app.file}-{colour}-{codec}"
    encoder = {VP8: ["vp8enc"], H264: ["openh264enc", "!", "video/x-h264,stream-format=byte-stream"]}[codec]
    subprocess.run(["gst-launch-1.0", "-q", "videotestsrc", "num-buffers=1", f"pattern={colour}", "!", f"video/x-raw,width={WIDTH},height={HEIGHT}",
                    "!", "videoconvert", "!", *encoder, "!", "filesink", f"location={path}"], check=True, timeout=20)
    with open(path, "rb") as f:
        return bytes([SCREEN]) + struct.pack("<I", app.id) + bytes([1, codec]) + f.read()


def near(colour, expected):
    return colour is not None and all(abs(a - b) < 14 for a, b in zip(colour, expected))


RED, BLUE = (0, 0, 255), (255, 0, 0)


def test_an_app_gets_the_screen_until_the_user_stops_it(page):
    app = App(page)
    app.share()
    _, node, *what = app.said()[0].split()
    assert int(node) > 0 and what == [str(WIDTH), str(HEIGHT), "1"]
    # One picture, as of a screen that stands still: it reaches the app.
    page.send(encoded(app, "red"))
    page.until(lambda: near(app.pixel(320, 200), RED), 10, "the red picture")
    page.send(encoded(app, "blue", H264))
    page.until(lambda: near(app.pixel(320, 200), BLUE), 10, "the blue one")
    since = page.mark()
    page.send({"t": "screen_stop", "id": app.id})
    page.expect(message("screens", list=[]), 5, "the page to hear", since)
    page.until(lambda: app.said()[-1] == "closed", 5, "the app to hear")


def test_the_app_stops_it(page):
    app = App(page)
    app.share(screen=False)
    assert app.said()[0].endswith(" 2"), "a window"
    since = page.mark()
    open(f"{app.file}.stop", "w").close()
    page.expect(message("screens", list=[]), 10, "the page to hear", since)


def test_an_app_that_chooses_first_asks_once(page):
    """As Electron: one session to choose, the next to capture."""
    since = page.mark()
    app = App(page, "again")
    app.share()
    page.send(encoded(app, "red"))
    page.until(lambda: near(app.pixel(320, 200), RED), 10, "the picture")
    assert [line.split()[0] for line in app.said()] == ["chosen", "shared"]
    assert sum(map(message("screen_request"), page.seen[since:])) == 1
    # It came back once: when it closes this one, that's the end.
    since = page.mark()
    open(f"{app.file}.stop", "w").close()
    page.expect(message("screens", list=[]), 5, "the page to hear", since)


def test_the_user_does_not_want_to(page):
    app = App(page)
    page.send({"t": "screen_share", "id": app.id})
    page.until(lambda: app.said() == ["refused"], 5, "the app to hear")


def test_a_size_that_makes_no_sense_is_refused(page):
    app = App(page)
    page.send({"t": "screen_share", "id": app.id, "w": 100_000, "h": 100_000})
    page.until(lambda: app.said() == ["refused"], 5, "the app to hear")


def test_nonsense_gets_a_key_picture_asked_for(page):
    app = App(page)
    app.share()
    since = page.mark()

    def asked():
        # (Again and again: an app that starts pauses for a moment.)
        page.send(bytes([SCREEN]) + struct.pack("<I", app.id) + bytes([1, VP8]) + b"not a picture at all")
        page.pump(0.1)
        return any(map(message("screen_key", id=app.id), page.seen[since:]))

    page.until(asked, 5, "to be asked for a key picture")
    # Too short for anything.
    page.send(bytes([SCREEN, 1]))
    page.send(bytes([SCREEN]) + struct.pack("<I", app.id))
    page.send(encoded(app, "red"))
    page.until(lambda: near(app.pixel(320, 200), RED), 10, "the next picture")


def test_another_page_hears_what_is_shared(page):
    app = App(page)
    app.share()
    other = page.connect_again()
    other.expect(message("screens", list=[{"id": app.id, "on": True}]), 5, "the shared screen")
    # It doesn't have it.
    other.send({"t": "screen_stop", "id": app.id})
    other.until(lambda: app.said()[-1] == "closed", 5, "the app to hear")
    other.close()
