"""What windows draw: the pixels that arrive, and when."""

import pytest

from harness.apps import Protocols, fields
from harness.page import H264, SCREEN


def wait_corner(page, window, colour, what, tolerance=1):
    """Wait until the window's top left pixel has that colour (RGBA)."""

    def near():
        corner = page.corners.get(window)
        return corner and all(abs(a - b) <= tolerance for a, b in zip(corner, colour))

    try:
        page.until(near, 10, what)
    except AssertionError as error:
        raise type(error)(f"{error}: it's {page.corners.get(window)}, not {colour}") from None


def test_drawing(page):
    """Windows made of scaled, cropped and see-through surfaces."""
    app = Protocols(page, "drawing")
    wait_corner(page, app.id, (0, 0, 255, 255), "a window of one blue pixel")
    for command, colour, what in (
        ("fade", (0, 0, 255, 128), "it faded to a half"),
        ("over", (0, 128, 127, 255), "half a green square over it"),
        ("left", (255, 0, 0, 255), "the left of a picture"),
        ("right", (0, 255, 0, 255), "its right, with nothing else changed"),
    ):
        app.do(command)
        wait_corner(page, app.id, colour, what)


def test_a_game_is_sent_at_the_size_it_draws(page):
    """Full screen with fewer pixels than the screen: the page enlarges it."""
    app = Protocols(page, "drawing")
    app.do("small {} {}".format(*SCREEN))
    page.until(lambda: page.sizes.get(app.id) == SCREEN, 10, "enlarged, in a window")
    since = page.mark()
    page.resize(app.id, SCREEN, fullscreen=True)
    app.do("small {} {}".format(*SCREEN))
    page.until(lambda: page.sizes.get(app.id) == (320, 200), 10, "its own size, full screen")
    wait_corner(page, app.id, (255, 0, 0, 255), "its picture")
    moved = [m for m in page.seen[since:] if m["t"] == "geometry" and m["id"] == app.id]
    assert all((m["sw"], m["sh"]) == SCREEN for m in moved), f"it covers the screen as before: {moved}"
    app.do("label")
    page.until(lambda: page.sizes.get(app.id) == SCREEN, 10, "the screen's size, for something sharp in it")


@pytest.fixture
def timing(page):
    return Protocols(page, "timing")


def test_queued_frames_are_each_shown(timing):
    """(fifo) One each refresh, with the time it was shown
    (presentation-time): 20 at 60 a second take a third of a second."""
    got = timing.ask("fifo")
    assert (got["shown"], got["steps"], got["clock"]) == ("20", "ok", "1"), got
    assert 250 <= int(got["span"]) <= 1500, f"at the display's pace: {got}"


def test_a_game_runs_on_when_the_page_falls_behind(page, timing):
    """Its frames aren't sent meanwhile, but it isn't held up."""
    page.resize(timing.id, SCREEN, fullscreen=True)
    page.pump(0.5)
    page.socket.answers = False
    got = timing.ask("fifo")
    assert int(got["discarded"]) >= 10, f"most weren't sent: {got}"


def test_without_a_queue_only_the_newest_is_shown(timing):
    got = timing.ask("mailbox")
    assert int(got["shown"]) <= 5 and int(got["discarded"]) >= 15, got


def test_a_frame_waits_for_its_time(timing):
    """(commit-timing)"""
    got = timing.ask("timer")
    assert -1 <= int(got["late"]) <= 100, got


def test_a_hidden_windows_queue_moves_on(page, timing):
    """Slowly, and none of it is called shown; otherwise the app would hang."""
    page.send({"t": "hidden", "id": timing.id, "on": True})
    page.pump(0.3)
    timing.do("fifo")
    page.pump(2.5)
    assert not [line for line in timing.lines() if line.startswith("fifo")], "20 frames take longer than that unseen"
    page.send({"t": "hidden", "id": timing.id, "on": False})
    got = fields(timing.wait_log(lambda line: line.startswith("fifo"), 20, "the rest, once shown"))
    assert int(got["shown"]) + int(got["discarded"]) == 20, got
    assert 1 <= int(got["discarded"]) <= 5, f"a few were taken unseen: {got}"


@pytest.mark.parametrize("what, video", [("content-game", True), ("content-none", False)])
def test_only_a_game_is_video_from_its_first_frame(page, what, video):
    """(content-type) One new frame a second isn't enough to be sent as video
    for any other window."""
    page.send({"t": "caps", "h264": True, "webp": False})
    app = Protocols(page, what)
    page.wait_frame(app.id)
    page.pump(1)
    page.forget_frames()
    app.do("frame")
    page.wait_frame(app.id, what="its next frame")
    assert (page.codecs[app.id][0] == H264) == video


def test_frames_the_browser_never_shows_are_noticed(page):
    """It tells which pictures no refresh of its screen showed (`shown`); the
    session says what that means, and remembers it."""
    assert page.expect(lambda m: m["t"] == "net", 5, "the connection's numbers")["slow"] is None
    for bunched, cause, sure in ((0, "screen", True), (20, "network", False)):
        since = page.mark()
        page.send({"t": "shown", "drawn": 60, "refreshes": 60, "skipped": 20, "bunched": bunched})
        slow = page.expect(lambda m: m["t"] == "net" and (m["slow"] or {}).get("cause") == cause, 5, f"{cause} as the cause", since)["slow"]
        assert (slow["sure"], slow["ago"]) == (sure, 0), slow
