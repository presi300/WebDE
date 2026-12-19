"""A browser's camera, as the session's apps see it. In a PipeWire of the
test's own (tests/apps/pipewire.py)."""

import os
import re
import signal
import subprocess
import sys

import pytest

from harness import TEST_APPS
from harness.page import message
from harness.server import sound_server
from harness.wait import until

CAMERA = 5
H264, VP8 = 0, 1
WIDTH, HEIGHT = 1280, 720


@pytest.fixture
def camera_page(new_webde, pipewire):
    webde = new_webde(WEBDE_CAMERA="true", **sound_server(pipewire))
    webde.set_up()
    page = webde.new_session("camera").connect()
    page.expect(message("camera_state", available=True), 10, "a camera for apps")
    yield page
    page.close()


def encoded(folder, colour, codec, size="640x480"):
    """One key picture of a colour, compressed as a browser would."""
    path = f"{folder}/{colour}-{codec}"
    width, height = size.split("x")
    encoder = {VP8: ["vp8enc"], H264: ["openh264enc", "!", "video/x-h264,stream-format=byte-stream"]}[codec]
    subprocess.run(["gst-launch-1.0", "-q", "videotestsrc", "num-buffers=1", f"pattern={colour}", "!", f"video/x-raw,width={width},height={height}", "!",
                    "videoconvert", "!", *encoder, "!", "filesink", f"location={path}"], check=True, timeout=20)
    with open(path, "rb") as f:
        return bytes([CAMERA, 1, codec]) + f.read()


def watch(page, pictures):
    """An app that uses the camera, until it has so many pictures; its file."""
    path = f"{page.folder}/seen-{len(os.listdir(page.folder))}"
    page.spawn(f"timeout 20 gst-launch-1.0 -q pipewiresrc target-object=$(echo webde_$WAYLAND_DISPLAY | tr - _)_camera num-buffers={pictures} "
               f"! video/x-raw,format=YUY2 ! videoconvert ! video/x-raw,format=I420 ! filesink location={path}")
    return path


def pixel(path, x, y):
    """The last picture's colour there (Y, U, V)."""
    size = WIDTH * HEIGHT * 3 // 2
    with open(path, "rb") as f:
        f.seek(-size, os.SEEK_END)
        picture = f.read()
    quarter = (y // 2) * (WIDTH // 2) + x // 2
    luma = WIDTH * HEIGHT
    return picture[y * WIDTH + x], picture[luma + quarter], picture[luma * 5 // 4 + quarter]


def near(colour, expected):
    return all(abs(a - b) < 12 for a, b in zip(colour, expected))


BLACK, RED, GREEN = (16, 128, 128), (81, 90, 240), (145, 54, 34)


def test_an_app_gets_the_pages_camera_while_it_uses_it(camera_page):
    page = camera_page
    page.send({"t": "camera", "on": True})
    page.expect_none(message("camera"), 0.5, "being asked for pictures before an app uses it")
    since = page.mark()
    seen = watch(page, 20)
    page.expect(message("camera_state", used=True), 10, "the page to hear that it's used", since)
    page.expect(message("camera", on=True), 5, "the page to be asked for pictures", since)
    red = encoded(page.folder, "red", VP8)

    def done():
        page.send(red)
        page.pump(0.03)
        return next(filter(message("camera", on=False), page.seen[since:]), None)

    page.until(done, 15, "the page to be told to stop when the app ends")
    # A 4:3 picture, in the middle of the camera's 16:9.
    assert near(pixel(seen, 640, 360), RED), pixel(seen, 640, 360)
    assert near(pixel(seen, 170, 4), RED) and near(pixel(seen, 1110, 710), RED)
    assert near(pixel(seen, 100, 360), BLACK) and near(pixel(seen, 1200, 360), BLACK)


def test_pictures_have_a_header(camera_page):
    """Their number and time, which Chromium 152 crashes without."""
    page = camera_page
    page.send({"t": "camera", "on": True})
    seen = f"{page.folder}/headers"
    # (Again until PipeWire's session manager has the camera.)
    page.spawn(f"for i in $(seq 20); do timeout 20 gst-launch-1.0 -v pipewiresrc target-object=$(echo webde_$WAYLAND_DISPLAY | tr - _)_camera num-buffers=10 ! video/x-raw "
               f"! identity silent=false ! fakesink > {seen} 2>&1 && break; sleep 0.2; done")
    red = encoded(page.folder, "red", VP8)

    def numbers():
        page.send(red)
        page.pump(0.03)
        with open(seen) as f:
            found = [int(n) for n in re.findall(r"last-message = chain.* offset: (\d+)", f.read())]
        return found if len(found) >= 10 else None
    found = until(numbers, 15, "numbered pictures")
    assert found == sorted(set(found)), "each picture has a number of its own, in order"


def test_without_a_camera_chosen_it_is_black(camera_page):
    page = camera_page
    since = page.mark()
    seen = watch(page, 1)
    page.expect(message("camera_state", used=True), 10, "an app to use it", since)
    page.until(lambda: os.path.exists(seen) and os.path.getsize(seen) == WIDTH * HEIGHT * 3 // 2, 10, "a picture")
    assert near(pixel(seen, 640, 360), BLACK)


def test_nonsense_gets_a_key_picture_asked_for(camera_page):
    page = camera_page
    page.send({"t": "camera", "on": True})
    since = page.mark()
    watch(page, 100)
    page.expect(message("camera", on=True), 10, "the page to be asked for pictures", since)
    since = page.mark()
    page.send(bytes([CAMERA, 1, VP8]) + b"not a picture at all")
    page.expect(message("camera", on=True), 5, "to be asked for a key picture", since)


def test_the_camera_comes_back_with_pipewire(camera_page, pipewire):
    page = camera_page
    daemons = [int(p) for p in subprocess.run(["pgrep", "-x", "pipewire"], capture_output=True, text=True).stdout.split()]
    mine = [p for p in daemons if f"XDG_RUNTIME_DIR={pipewire}".encode() in open(f"/proc/{p}/environ", "rb").read().split(b"\0")]
    assert len(mine) == 1
    since = page.mark()
    os.kill(mine[0], signal.SIGTERM)
    page.expect(message("camera_state", available=False), 5, "the camera to go", since)
    again = subprocess.Popen([sys.executable, f"{TEST_APPS}/pipewire.py", pipewire], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    try:
        page.expect(message("camera_state", available=True), 15, "the camera to be back", since)
    finally:
        again.stdin.close()
        again.wait(10)


def test_whether_an_app_may_use_it_is_asked(page):
    def ask(app, answer):
        path = f"{page.folder}/answer-{app}"
        since = page.mark()
        page.spawn(f"python3 {TEST_APPS}/access.py {app} > {path}")
        asked = page.expect(message("access", app=app), 10, "the question", since)
        assert asked["camera"]
        page.send({"t": "access_done", "id": asked["id"], **answer})
        until(lambda: os.path.getsize(path), 5, "the app to hear")
        with open(path) as f:
            return f.read().strip()

    assert ask("test.yes", {"allow": True, "choices": {}}) == "allowed"
    assert ask("test.no", {"allow": False}) == "refused"
    # An error to the portal, so it doesn't keep it as an answer.
    assert ask("test.later", {}) == "unanswered"
