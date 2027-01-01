"""Keyboard, mouse, touch, touchpad gestures and pens reaching apps."""

import os

import pytest

from harness.apps import Probe, Protocols
from harness.page import EXTRA, KEYS, LEFT, SIDE, message


@pytest.mark.parametrize("on_gpu", [False, True], ids=["without a GPU", "with a GPU"])
def test_typing_in_a_terminal(new_webde, request, on_gpu):
    if on_gpu:
        request.getfixturevalue("gpu")
    webde = new_webde(gpu=on_gpu)
    webde.set_up()
    page = webde.new_session().connect()
    page.spawn(f"foot --working-directory={page.folder}")
    window = page.expect(message("new_toplevel"), 20, "the terminal's window")["id"]
    page.wait_frame(window)
    page.place(window)
    page.click(window, (50, 50))
    page.focus(window)
    page.pump(1)  # for the shell in it
    page.type("touch smoke\n")
    page.until(lambda: os.path.exists(f"{page.folder}/smoke"), 10, "the typed command to make a file")


@pytest.fixture
def probe(page):
    """An app in front, with the keyboard."""
    app = Probe(page, "probe")
    page.place(app.id)
    page.focus(app.id)
    page.pump(0.5)
    return app


def test_back_and_forward_buttons(page, probe):
    page.click(probe.id, probe.BODY, SIDE)
    page.click(probe.id, probe.BODY, EXTRA)
    probe.wait_log("button 8", 10, "the back button")
    probe.wait_log("button 9", 10, "the forward button")


def test_touchpad_scrolling(page, probe):
    """Not in steps as a wheel's, and apps hear when the fingers leave."""
    page.send({"t": "motion", "id": probe.id, "x": 200, "y": 220, "dx": 0, "dy": 0})
    for _ in range(3):
        page.send({"t": "axis", "dx": 0, "dy": 10, "discrete": False})
    page.send({"t": "axis_stop", "v": True})
    probe.wait_log("scroll stop", 10, "the end of the scroll")
    assert [line for line in probe.lines() if line.startswith("scroll ")][0] != "scroll stop", "the scroll before its end"


def test_touch(page, probe):
    x, y = probe.BODY
    page.send({"t": "touch", "kind": "down", "id": probe.id, "slot": 0, "x": x, "y": y})
    page.send({"t": "touch", "kind": "up", "id": probe.id, "slot": 0})
    probe.wait_log("touch begin", 10, "a touch")
    probe.wait_log("touch end", 10, "its end")
    # One the browser takes back (a gesture of its own, say).
    page.send({"t": "touch", "kind": "down", "id": probe.id, "slot": 0, "x": x, "y": y})
    page.send({"t": "touch", "kind": "cancel", "id": probe.id, "slot": 0})
    probe.wait_log("touch cancel", 10, "a touch to be taken back")


@pytest.mark.parametrize("closed", [True, False], ids=["its page closes", "another page takes over"])
def test_fingers_are_let_go_when_the_page_goes(session, page, probe, closed):
    x, y = probe.BODY
    page.send({"t": "touch", "kind": "down", "id": probe.id, "slot": 0, "x": x, "y": y})
    page.send({"t": "touch", "kind": "down", "id": probe.id, "slot": 1, "x": x + 20, "y": y})
    probe.wait_log("touch begin", 10, "the touch")
    if closed:
        page.close()
        page.pump = None  # (nothing more comes here)
    probe.page = session.connect()
    probe.wait_log("touch cancel", 10, "the touch to be taken back")
    # Neither finger is down any more: a touch elsewhere gets there.
    other = Probe(probe.page, "other")
    x, y = other.BODY
    probe.page.send({"t": "touch", "kind": "down", "id": other.id, "slot": 0, "x": x, "y": y})
    probe.page.send({"t": "touch", "kind": "up", "id": other.id, "slot": 0})
    other.wait_log("touch end", 10, "a touch elsewhere")
    probe.page.close()


@pytest.mark.parametrize("closed", [True, False], ids=["its page closes", "another page takes over"])
def test_what_is_held_is_let_go_when_the_page_goes(session, page, probe, closed):
    x, y = probe.BODY
    page.send({"t": "motion", "id": probe.id, "x": x, "y": y, "dx": 0, "dy": 0})
    page.send({"t": "key", "code": KEYS["ctrl"], "pressed": True})
    page.send({"t": "button", "button": LEFT, "pressed": True})
    probe.wait_log(lambda line: line.startswith("key press Control_L"), 10, "the key")
    probe.wait_log("button 1", 10, "the button")
    if closed:
        page.close()
        page.pump = None  # (nothing more comes here)
    probe.page = session.connect()
    probe.wait_log(lambda line: line.startswith("key release Control_L"), 10, "the key to be let go")
    # The button, too: a grab of it would keep the pointer on the first one.
    other = Probe(probe.page, "other")
    probe.page.click(other.id, other.BODY)
    other.wait_log("button 1", 10, "a click elsewhere")
    probe.page.close()


def test_keys_sent_to_an_app_behind(page):
    """A shortcut can send keys to an app (send_keys): only that app gets
    them, and the one in front keeps the keyboard."""
    behind, ahead = Probe(page, "behind"), Probe(page, "ahead")
    page.focus(ahead.id)
    page.pump(0.5)
    since_behind, since_ahead = behind.mark(), ahead.mark()
    page.send({"t": "send_keys", "id": behind.id, "codes": [KEYS["ctrl"], KEYS["shift"], KEYS["m"]]})
    behind.wait_log("key release Control_L ctrl", 10, "the last key to be let go", since_behind)
    assert behind.keys(since_behind) == [
        "key press Control_L -", "key press Shift_L ctrl", "key press M ctrl,shift",
        "key release M ctrl,shift", "key release Shift_L ctrl,shift", "key release Control_L ctrl",
    ], "pressed in order, then let go backwards"

    page.type("t")
    ahead.wait_log("key release t -", 10, "a key to reach the window in front", since_ahead)
    assert ahead.keys(since_ahead) == ["key press t -", "key release t -"], "its own key and nothing else"
    assert len(behind.keys(since_behind)) == 6, "which the one behind didn't get"


def test_pinch(page):
    app = Protocols(page, "input")
    page.wait_frame(app.id)
    page.send({"t": "motion", "id": app.id, "x": 50, "y": 60})
    for part in ({"scale": 1.5}, {"scale": 2, "rotation": 10}, {"end": True}, {"end": True}):
        page.send({"t": "pinch", **part})
    app.wait_log("pinch end cancelled=0", 5, "the pinch to end")
    page.pump(0.3)
    assert [line for line in app.lines() if line.startswith("pinch")] == [
        "pinch begin fingers=2", "pinch scale=1.5 turn=0.0", "pinch scale=2.0 turn=10.0", "pinch end cancelled=0",
    ], "a pinch, ended once"


def test_pen(page):
    """For an app that knows pens: pressure, tilt, buttons and the eraser."""
    app = Protocols(page, "input")
    page.wait_frame(app.id)
    page.send({"t": "motion", "id": app.id, "x": 50, "y": 60})
    app.wait_log(lambda line: line.startswith("pointer"), 5, "the mouse over it")

    def pen(*states, until, but=()):
        """Move the pen through these states (None: away), until the app has
        logged that line; what it logged, but lines that start so."""
        since = app.mark()
        for state in states:
            page.send({"t": "pen", "id": app.id, **state} if state else {"t": "pen_away"})
        app.wait_log(until, 5, until, since)
        page.pump(0.2)
        return [line for line in app.lines(since) if not line.startswith(("pointer motion", *but))]

    got = pen({"x": 20, "y": 30, "tilt": [30, -10]}, until="tilt 30.0,-10.0")
    assert got == ["pointer leave", "in pen", "at 20.0,30.0", "at 20.0,30.0", "pressure 0", "tilt 30.0,-10.0", "turn 0.0"], "the pen is over it, and the mouse gone"

    got = pen({"x": 21, "y": 30, "buttons": 1, "pressure": 0.5, "twist": 90}, {"x": 900, "y": 30, "buttons": 1, "pressure": 1}, {"x": 22, "y": 30}, until="up", but=["tilt"])
    assert "turn 90.0" in got, "how it's turned"
    got = [line for line in got if not line.startswith("turn")]
    assert got == ["at 21.0,30.0", "pressure 32768", "down", "at 900.0,30.0", "pressure 65535", "at 22.0,30.0", "pressure 0", "up"], "a stroke, past the window's edge too"

    got = pen({"x": 22, "y": 30, "buttons": 2}, {"x": 22, "y": 30}, until="button 0x14b 0")
    assert [line for line in got if line.startswith(("button", "down"))] == ["button 0x14b 1", "button 0x14b 0"], "the button on its side, in the air"

    got = pen({"x": 22, "y": 30, "buttons": 32, "pressure": 0.2}, None, until="out", but=["at", "tilt", "turn"])
    assert got == ["out", "in eraser", "pressure 13107", "down", "up", "out"], "its other end"
    assert not [line for line in app.lines() if line.startswith("pointer button")], "none of it was a mouse's"


def test_dragging_with_a_pen(page):
    """An app that knows pens starts a drag with one; from then on it's a
    mouse's, till the pen is lifted."""
    app, target = Protocols(page, "input"), Probe(page, "probe")
    page.wait_frame(app.id)

    def pen(id, x, y, held=True):
        page.send({"t": "pen", "id": id, "x": x, "y": y, **({"buttons": 1, "pressure": 0.5} if held else {})})

    x, y = target.BODY
    for n, (drop_on, end) in enumerate([(target.id, "finished"), (None, "cancelled")]):
        since, log = page.mark(), app.mark()
        pen(app.id, 20, 30, held=False)
        pen(app.id, 20, 30)
        app.wait_log("down", 5, "the pen to touch", log)
        app.do("drag")
        page.expect(message("dnd", on=True), 5, "the drag", since)
        app.wait_log("out", 5, "the pen to leave the app", log)
        if drop_on:
            for step in range(3):
                pen(drop_on, x + step, y)
                page.pump(0.1)
            pen(drop_on, x + 2, y, held=False)
        else:
            # Let go over nothing: the page says so like this.
            page.send({"t": "leave"})
            page.send({"t": "button", "button": LEFT, "pressed": False})
        app.wait_log(end, 5, f"drag {n} to end", log)
        page.expect(message("dnd", on=False), 5, "the end of the drag", since)
        assert not [line for line in app.lines(log) if line.startswith("pointer button")], "the app sees no mouse clicks"
        page.send({"t": "pen_away"})
    assert [line for line in target.lines() if line.startswith("dropped")] == ["dropped file:///dragged"]

    # And it's a pen again.
    log = app.mark()
    pen(app.id, 40, 40)
    app.wait_log("down", 5, "the pen to touch again", log)


@pytest.mark.parametrize("x11", [False, True], ids=["GTK", "X11"])
def test_pen_clicks_in_ordinary_apps(page, x11):
    """(GTK asks for pens itself; for X11 apps Xwayland does.)"""
    probe = Probe(page, "probe", x11=x11)
    page.place(probe.id)
    page.focus(probe.id)
    page.pump(0.5)
    x, y = probe.BODY
    for state in ({}, {"buttons": 1, "pressure": 0.5}, {}, {"buttons": 2}, {}):
        page.send({"t": "pen", "id": probe.id, "x": x, "y": y, **state})
    probe.wait_log("button 1", 5, "a pen's click")


def test_pen_is_a_mouse_for_apps_that_do_not_know_pens(page):
    app = Protocols(page, "no-pens")
    page.wait_frame(app.id)
    since = app.mark()
    for state in ({"x": 20, "y": 30}, {"x": 21, "y": 30, "buttons": 1, "pressure": 0.5}, {"x": 25, "y": 30, "buttons": 1, "pressure": 0.5}, {"x": 25, "y": 30}):
        page.send({"t": "pen", "id": app.id, **state})
    page.send({"t": "pen_away"})
    app.wait_log("pointer leave", 5, "the pen to leave", since)
    assert app.lines(since) == [
        "pointer enter", "pointer motion 21.0,30.0", "pointer button 0x110 1", "pointer motion 25.0,30.0",
        "pointer motion 25.0,30.0", "pointer button 0x110 0", "pointer leave",
    ]
