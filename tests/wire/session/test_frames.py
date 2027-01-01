"""What windows draw: the pixels that arrive, and when."""

import pytest

from harness.apps import Protocols, fields
from harness.page import H264, PNG, SCREEN, first_pixel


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


def test_an_idle_session_sleeps(session, page):
    """With a window open and nothing going on, its main loop wakes up for what
    it does once a second, not for each refresh of the screen."""
    Protocols(page, "drawing")

    def woken():
        with open(f"/proc/{session.pid()}/status") as f:
            return sum(int(line.split()[1]) for line in f if "ctxt_switches" in line)

    def asleep():
        before = woken()
        page.pump(2)
        return woken() - before < 40

    page.until(asleep, 20, "the session to sleep (at each refresh it's 120 times in 2 s)")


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


def test_games_have_a_resolution_of_their_own(page):
    """Asked for, a full-screen window is sent smaller, for the page to
    enlarge; its app isn't told, and other windows stay as they are."""
    app = Protocols(page, "drawing")
    page.resize(app.id, SCREEN, fullscreen=True)
    app.do("small {} {}".format(*SCREEN))
    app.do("label")
    page.until(lambda: page.sizes.get(app.id) == SCREEN, 10, "all of its pixels")
    since = page.mark()
    page.send({"t": "stream", "games": {"resolution": 0.5}})
    half = tuple(side // 2 for side in SCREEN)
    page.until(lambda: page.sizes.get(app.id) == half, 10, "half of them each way, though it holds still")
    assert all((m["sw"], m["sh"]) == SCREEN for m in page.seen[since:] if m["t"] == "geometry"), "it covers the screen as before"
    page.send({"t": "stream"})
    page.until(lambda: page.sizes.get(app.id) == SCREEN, 10, "all of them again")


def test_games_have_a_frame_rate_of_their_own(page, timing):
    page.send({"t": "stream", "games": {"max_fps": 10}})
    assert int(timing.ask("fifo")["span"]) <= 1500, "an ordinary window: as fast as ever"
    page.resize(timing.id, SCREEN, fullscreen=True)
    page.pump(0.5)
    got = timing.ask("fifo")
    assert int(got["span"]) >= 1700, f"20 frames at 10 a second: {got}"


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


def test_a_window_hidden_while_held_up_draws_on(page):
    """Its app waited for the page to catch up when it was hidden. Nothing of it
    is sent from then on, so it isn't to wait any longer."""
    page.socket.answers = False
    app = Protocols(page, "paced")

    def held_up():
        before = app.mark()
        page.pump(1)
        return app.mark() == before

    page.until(held_up, 20, "the app to be held up")
    since = app.mark()
    page.send({"t": "hidden", "id": app.id, "on": True})
    page.until(lambda: app.mark() >= since + 2, 5, "it to draw on, about once a second")
    page.pump(2)
    assert app.mark() - since < 10, f"slowly: {app.lines(since)}"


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


def test_how_a_window_starts_to_move_is_logged(session, page):
    """The page says how it showed a window's first seconds after a rest."""
    page.send({"t": "start", "id": 7, "rested": 40, "came": [60] * 6, "drawn": [60] * 6, "refreshes": [5, 4, 60, 60, 60, 60], "slowest": [9] * 6})
    told = "window 7 moves, after 40 s at rest; in its first seconds [60, 60, 60, 60, 60, 60] pictures came"
    page.until(lambda: told in session.log() and "[5, 4, 60, 60, 60, 60] refreshes" in session.log(), 5, "the line in the log")


# What is drawn of the "moving" app's square: the tiles it is on (src/picture/lossy.rs).
SQUARE = (320, 160, 160, 96)


def settles_around_the_square(page, app):
    """Once only the square moves, the rest of the window comes exactly, once,
    and the page is told to leave it alone; the video goes on. Returns the
    colours (RGBA) that came, each with whether it's in the lower half."""
    since = app.mark()
    app.do("start")
    page.until(lambda: H264 in page.codecs.get(app.id, []), 10, "it to be sent as video")
    # (Counted in frames: a busy machine takes longer.)
    app.wait_log("only the square moves", 10, "the rest of it to hold still", since)
    page.forget_frames()

    def parts():
        told = [m["parts"] for m in page.seen if m["t"] == "video_parts" and m["id"] == app.id]
        return told and told[-1]

    page.until(lambda: parts() == [list(SQUARE)], 10, "only the square to be drawn from the video")
    exact = [p for p in page.pieces[app.id] if p[0] == PNG]
    assert sum(w * h for _, (_, _, w, h), _ in exact) == 640 * 400 - SQUARE[2] * SQUARE[3], "each part once"
    page.pump(1)
    page.forget_frames()
    page.pump(2)
    assert set(page.codecs[app.id]) == {H264}, f"nothing is sharpened twice, and it doesn't flip: {[p[:2] for p in page.pieces[app.id] if p[0] != H264]}"
    assert len(page.codecs[app.id]) > 40, "the square moves on"
    page.forget_frames()
    app.do("stop")
    page.until(lambda: PNG in page.codecs.get(app.id, []), 5, "the square, exactly")
    sharpened = [p[1] for p in page.pieces[app.id] if p[0] == PNG]
    assert sharpened == [SQUARE], f"only what isn't yet: {sharpened}"
    page.forget_frames()
    page.pump(1)
    assert app.id not in page.codecs, "then nothing, though the app draws on"
    return {(y >= 200, first_pixel(data)) for _, (_, y, _, _), data in exact}


def test_what_holds_still_is_sharp_next_to_a_video(page):
    page.send({"t": "caps", "h264": True, "webp": False, "shape": True, "parts": True})
    app = Protocols(page, "moving")
    colours = {colour for _, colour in settles_around_the_square(page, app)}
    assert colours == {(0, 0, 255, 255)}, "as the app last drew it"
