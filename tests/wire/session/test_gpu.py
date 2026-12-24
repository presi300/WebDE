"""Frames that apps draw on the GPU. Skipped where there's none."""

import re
import shutil
import subprocess

import pytest

from harness.apps import Protocols
from harness.page import H264, HEVC, SCREEN, message
from test_frames import settles_around_the_square, wait_corner

# As many frames as the page's screen shows in a second, with some slack.
REFRESHES = 66


@pytest.fixture
def desktop(gpu, new_webde):
    """A session that uses the GPU, and compares each frame it draws with
    what the CPU would have drawn (WEBDE_CHECK_DAMAGE)."""
    webde = new_webde(gpu=True, WEBDE_CHECK_DAMAGE="true", WEBDE_LOG="trace")
    webde.set_up()
    session = webde.new_session()
    yield session
    wrong = [line for line in session.log().splitlines() if "damage check" in line or ("drawing check" in line and "right" not in line)]
    assert not wrong, f"some pixels aren't what they should be: {wrong[0]}"


def open_cube(page, size, mode):
    """vkcube; mode 1 (mailbox) never waits for the screen, 2 (fifo) does."""
    since = len(page.seen)
    page.spawn(f"vkcube --wsi wayland --present_mode {mode} --width {size[0]} --height {size[1]} --suppress_popups")
    window = page.expect(message("new_toplevel"), 20, "the cube's window", since)["id"]
    page.wait_frame(window)
    return window


def rates(log):
    """From the session's log: frames drawn by the app, and read from the
    GPU, a second."""
    entries = re.findall(r"in ([\d.]+) s: (\d+) frames drawn, .*?\((\d+) read\)", log)
    assert entries, "the session logs its frames"
    seconds, drawn, read = (sum(map(float, column)) for column in zip(*entries))
    return drawn / seconds, read / seconds


def test_an_app_that_draws_without_waiting(desktop):
    """Only the frames that are shown are read from the GPU, and the app is
    held to a few a refresh, not all it can draw."""
    page = desktop.connect()
    cube = open_cube(page, (200, 200), mode=1)
    page.pump(2.5)
    assert page.corners[cube] == (51, 51, 51, 255), "the cube's grey background"
    drawn, read = rates(desktop.log())
    assert read <= REFRESHES
    assert drawn <= REFRESHES * 8

    # Out of sight it goes on, unread, and shows again at once.
    page.send({"t": "hidden", "id": cube, "on": True})
    page.pump(0.5)
    page.forget_frames()
    page.pump(2)
    assert cube not in page.codecs, "nothing is sent of a hidden window"
    since = len(desktop.log())
    page.send({"t": "hidden", "id": cube, "on": False})
    page.wait_frame(cube, 3, "its frames, once shown again")
    page.pump(1.5)
    drawn, read = rates(desktop.log()[since:])
    assert drawn > REFRESHES, "it kept drawing"
    assert read <= REFRESHES, "and little of it was read"


def test_video_stays_on_the_gpu(desktop):
    """Frames sent as video are drawn and encoded there, never read back."""
    page = desktop.connect()
    page.send({"t": "caps", "h264": True, "webp": True})
    # (An odd size: video's are even.)
    cube = open_cube(page, (501, 301), mode=2)
    page.pump(4)
    log = desktop.log()
    if re.search("GPU buffer:|encoder unavailable|can't take windows", log):
        pytest.skip("no video encoder on the GPU here")
    assert page.codecs[cube][-5:] == [H264] * 5
    by_gpu = re.findall(r"\((\d+) by the GPU\)", log)
    assert by_gpu and int(by_gpu[-1]) >= 30, f"frames drawn by the GPU: {by_gpu}"
    assert log.count("drawing check: 501x301 right") >= 60, "drawn as the CPU would"


def test_a_game_that_covers_a_see_through_window_stays_on_the_gpu(desktop):
    """Wine's games on Wayland: the window itself is empty, and the game a
    surface on top. What shows is as solid as that."""
    page = desktop.connect()
    page.send({"t": "caps", "h264": True, "webp": True, "shape": True})
    app = Protocols(page, "covered")

    def by_gpu(what):
        """Of its frames in the last whole second. (One may be read back
        now and then, to look at the window's shape.)"""
        since = len(desktop.log())
        page.pump(2.5)
        log = desktop.log()
        if re.search("GPU buffer:|encoder unavailable|can't take windows", log):
            pytest.skip("no video encoder on the GPU here")
        found = re.findall(r"\((\d+) read\), .*?\((\d+) by the GPU\)", log[since:])
        assert found, f"the session logs its frames, {what}"
        return tuple(map(int, found[-1]))

    read, drawn = by_gpu("covered")
    assert drawn >= 20 and read <= 1, f"covered: {drawn} drawn by the GPU, {read} read back"
    since = len(desktop.log())
    app.do("half")
    page.pump(2)
    assert "its shape as video: [R { x: 640, y: 0, w: 640, h: 900 }]" in desktop.log()[since:], "the other half is see-through"
    app.do("all")
    read, drawn = by_gpu("covered again")
    assert drawn >= 20 and read <= 1, f"covered again: {drawn} drawn by the GPU, {read} read back"

    # Still seen, through the window: what the `desktop` fixture compares.
    app.do("below")
    page.forget_frames()
    page.wait_frame(app.id, 5, "its frames, below the window")
    page.pump(1)


def test_hevc_where_the_browser_and_the_gpu_can(desktop):
    """By default games (full screen) get HEVC and other windows H.264; asked
    for, every window gets it. A browser that can't decode it gets H.264."""
    page = desktop.connect()
    page.send({"t": "caps", "h264": True, "hevc": True, "webp": True})
    cube = open_cube(page, (501, 301), mode=2)
    page.pump(3)
    if re.search("GPU buffer:|encoder unavailable|can't take windows", desktop.log()):
        pytest.skip("no video encoder on the GPU here")
    assert page.codecs[cube][-5:] == [H264] * 5, "an ordinary window: H.264"

    page.resize(cube, SCREEN, fullscreen=True)
    page.pump(3)
    if "no HEVC encoder" in desktop.log():
        pytest.skip("the GPU here doesn't encode HEVC")
    assert page.codecs[cube][-5:] == [HEVC] * 5, "full screen: HEVC"
    first = next(data for codec, _, data in page.pieces[cube] if codec == HEVC)
    assert b"\x00\x00\x01\x40" in first[:64], "it starts with a keyframe, its parameter sets (VPS) first"

    page.resize(cube, (501, 301))
    page.pump(3)
    assert page.codecs[cube][-5:] == [H264] * 5, "not full screen any more: H.264 again"
    page.send({"t": "stream", "codec": "hevc"})
    page.pump(3)
    assert page.codecs[cube][-5:] == [HEVC] * 5, "asked for HEVC: every window"

    page.send({"t": "caps", "h264": True, "hevc": False, "webp": True})
    page.pump(3)
    assert page.codecs[cube][-5:] == [H264] * 5, "a browser that can't decode it"


def test_what_holds_still_is_sharp_next_to_a_video_on_the_gpu(desktop):
    """Read back from there bit by bit, while the video goes on."""
    page = desktop.connect()
    page.send({"t": "caps", "h264": True, "webp": False, "shape": True, "parts": True})
    app = Protocols(page, "moving-gpu")
    colours = settles_around_the_square(page, app)
    log = desktop.log()
    if re.search("GPU buffer:|encoder unavailable|can't take windows", log):
        pytest.skip("no video encoder on the GPU here")
    assert "by the GPU" in log
    assert colours == {(False, (255, 167, 94, 255)), (True, (227, 121, 47, 255))}


def test_colours_of_a_video_players_buffers(desktop):
    """What colours YUV buffers hold is up to the app to say
    (color-representation): matrix/range, where 2 is BT.709, 4 BT.601 and
    6 BT.2020; 1 is full range and 2 limited."""
    page = desktop.connect()
    app = Protocols(page, "yuv")
    wait_corner(page, app.id, (204, 98, 24, 255), "unless told, a small one is BT.601", tolerance=2)
    for said, colour in (
        ("2/2", (214, 104, 20, 255)),
        ("2/1", (202, 105, 31, 255)),
        ("4/1", (193, 99, 35, 255)),
        ("6/2", (208, 96, 18, 255)),
        ("4/2", (204, 98, 24, 255)),
    ):
        app.do(said)
        wait_corner(page, app.id, colour, f"the colour as {said}", tolerance=2)


def test_video_through_vulkan(gpu, new_webde):
    """Encoded by the GPU through Vulkan, if asked for. A window it doesn't
    take (GPUs have a largest size) goes to another encoder, alone."""
    webde = new_webde(gpu=True, WEBDE_VIDEO="vulkan", WEBDE_LOG="debug")
    webde.set_up()
    session = webde.new_session()
    page = session.connect()
    page.send({"t": "caps", "h264": True, "webp": True})
    cube = open_cube(page, (501, 301), mode=2)
    page.pump(3)
    if "Vulkan encoder unavailable" in session.log():
        pytest.skip("no Vulkan video encoder here")
    assert page.codecs[cube][-5:] == [H264] * 5
    assert f"window {cube}: Vulkan H.264 encoder" in session.log()

    huge = open_cube(page, (4200, 2600), mode=2)
    page.pump(4)
    log = session.log()
    assert f"window {huge}: Vulkan can't encode it" in log
    assert f"window {huge}: X264 H.264 encoder" in log
    fetched = re.findall(rf"window {huge}: in .*\((\d+) fetched for it\)", log)
    assert fetched and int(fetched[-1]) > 0, "its frames come through memory"
    assert page.codecs[huge][-1] == H264
    since = len(log)
    again = open_cube(page, (640, 360), mode=2)
    page.pump(3)
    assert f"window {again}: Vulkan H.264 encoder" in session.log()[since:], "the others still get it"


def test_without_vaapi_video_goes_through_vulkan(gpu, new_webde):
    """As with NVIDIA's driver: here VAAPI's isn't found."""
    webde = new_webde(gpu=True, LIBVA_DRIVERS_PATH="/nonexistent", WEBDE_LOG="debug")
    webde.set_up()
    session = webde.new_session()
    page = session.connect()
    page.send({"t": "caps", "h264": True, "hevc": True, "webp": True})
    cube = open_cube(page, (501, 301), mode=2)
    page.pump(4)
    log = session.log()
    if "Vulkan encoder unavailable" in log:
        pytest.skip("no Vulkan video encoder here")
    assert "Vaapi encoder unavailable" in log
    assert f"window {cube}: Vulkan H.264 encoder" in log
    assert page.codecs[cube][-5:] == [H264] * 5


def test_another_video_encoder_takes_over_at_once(gpu, new_webde):
    """Chosen while a window is already sent as video, and staying the same size."""
    webde = new_webde(gpu=True, WEBDE_VIDEO="x264", WEBDE_LOG="debug")
    webde.set_up()
    session = webde.new_session()
    page = session.connect()
    page.send({"t": "caps", "h264": True, "webp": True})
    cube = open_cube(page, (501, 301), mode=2)
    page.pump(2)
    assert f"window {cube}: X264 H.264 encoder" in session.log()
    for video, name in (("vulkan", "Vulkan"), ("x264", "X264"), ("vaapi", "Vaapi")):
        since = len(session.log())
        page.send({"t": "stream", "video": video})
        page.pump(1.5)
        log = session.log()
        if f"{name} encoder unavailable" in log:
            continue
        assert f"window {cube}: {name} H.264 encoder" in log[since:]
        assert log[since:].count(" H.264 encoder ") == 1, "opened once, not for each frame"
        assert page.codecs[cube][-5:] == [H264] * 5
        told = page.expect(lambda m: m["t"] == "net", 3, "the connection's numbers", len(page.seen))
        assert told["encoder"] == video, "the page is told what's really used"


def test_after_an_encoder_that_does_not_work_another_does(gpu, new_webde):
    """The window it failed for isn't left with pictures."""
    webde = new_webde(gpu=True, WEBDE_VIDEO="vaapi", LIBVA_DRIVERS_PATH="/nonexistent", WEBDE_LOG="debug")
    webde.set_up()
    session = webde.new_session()
    page = session.connect()
    page.send({"t": "caps", "h264": True, "webp": True})
    cube = open_cube(page, (501, 301), mode=2)
    page.pump(2)
    assert "Vaapi encoder unavailable" in session.log()
    assert H264 not in page.codecs[cube]
    page.send({"t": "stream", "video": "x264"})
    page.pump(2)
    assert page.codecs[cube][-5:] == [H264] * 5


@pytest.mark.parametrize("video", ["vaapi", "vulkan", "x264"])
def test_video_shows_the_window_upright(gpu, new_webde, video):
    """What the browser decodes: the window's upper half is dark and its lower
    half bright, in the colour it has. Drawn on the GPU for every encoder, and
    never waited for: those that take no frames there get them from memory."""
    webde = new_webde(gpu=True, WEBDE_VIDEO=video, WEBDE_LOG="debug")
    webde.set_up()
    session = webde.new_session()
    page = session.connect()
    page.send({"t": "caps", "h264": True, "webp": True, "shape": True})
    app = Protocols(page, "covered-halves")
    page.pump(4)
    log = session.log()
    if re.search("(Vaapi|Vulkan) encoder unavailable|GPU buffer:|can't take windows", log):
        pytest.skip("no such video encoder here")
    assert "can't be fetched" not in log
    by_gpu = re.findall(r"\((\d+) by the GPU\)", log)
    assert by_gpu and int(by_gpu[-1]) >= 20, f"frames drawn by the GPU: {by_gpu}"

    fetched = int(re.findall(r"\((\d+) fetched for it\)", log)[-1])
    assert (fetched > 0) == (video == "x264"), f"through memory only for x264: {fetched} frames"

    if not shutil.which("ffmpeg"):
        pytest.skip("no ffmpeg to decode it with")
    stream = b"".join(data for codec, _, data in page.pieces[app.id] if codec == H264)
    decoded = subprocess.run(["ffmpeg", "-v", "error", "-f", "h264", "-i", "-", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-"], input=stream, stdout=subprocess.PIPE, check=True).stdout
    w, h = page.sizes[app.id]
    frame = decoded[-w * h * 3 // 2:]
    above, below = (frame[w * (h * at // 4) + w // 2] for at in (1, 3))
    assert below > 200 and above < below - 30, f"brightness above {above}, below {below}"
    # (Above: below it's too bright for the colour to fit.)
    middle = (w // 2) * (h // 8) + w // 4
    colour = tuple(frame[w * h + plane * (w * h // 4) + middle] for plane in (0, 1))
    # The app draws three pictures in turn, and any of them may be the last:
    # each one's brightness above, and its colour.
    pictures = {70: (97, 179), 125: (75, 182), 178: (79, 170)}
    wanted = pictures[min(pictures, key=lambda brightness: abs(brightness - above))]
    assert all(abs(got - want) <= 3 for got, want in zip(colour, wanted)), f"its colour (U, V): {colour}, not {wanted}"
