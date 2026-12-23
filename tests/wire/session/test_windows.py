"""Windows of Wayland apps: opening, sizes and states, dialogs, menus."""

import math

import pytest

from harness.apps import Probe, Protocols
from harness.page import LEFT, RIGHT, SCREEN, first_pixel, message


def test_an_ordinary_window(page):
    probe = Probe(page, "probe")
    assert probe.window["app_id"] == "webde-probe"
    assert not probe.window.get("x11") and not probe.window.get("parent")

    since = page.mark()
    page.resize(probe.id, (500, 350))
    page.expect(message("geometry", id=probe.id, w=500, h=350), 10, "the app to take the size", since)

    since = page.mark()
    page.close_window(probe.id)
    page.expect(message("destroy", id=probe.id), 10, "the window to close", since)


@pytest.mark.parametrize("ask, state", [("maximize", "maximized"), ("fullscreen", "fullscreen")])
def test_asking_for_a_state(page, ask, state):
    """An app asks to be maximized or full screen; the page decides, and
    answers with a size and the state."""
    probe = Probe(page, "probe")

    since, log = page.mark(), probe.mark()
    probe.do(ask)
    page.expect(message(f"{ask}_request", id=probe.id, on=True), 10, f"the {ask} request", since)
    page.resize(probe.id, SCREEN, **{state: True})
    probe.wait_log(lambda line: line.startswith("state") and state in line, 10, f"the app to be {state}", log)

    since, log = page.mark(), probe.mark()
    probe.do(f"un{ask}")
    page.expect(message(f"{ask}_request", id=probe.id, on=False), 10, f"the un{ask} request", since)
    page.resize(probe.id, (500, 350))
    probe.wait_log(lambda line: line.startswith("state") and state not in line, 10, f"the app to be {state} no more", log)


def test_a_dialog_has_its_parent(page):
    probe = Probe(page, "probe")
    probe.do("dialog")
    dialog = page.expect(message("new_toplevel", parent=probe.id), 10, "the dialog")
    probe.do("close-dialog")
    page.expect(message("destroy", id=dialog["id"]), 10, "the dialog to close")


def test_a_menu_is_a_popup_of_its_window(page):
    probe = Probe(page, "probe")
    page.click(probe.id, probe.BODY, RIGHT)
    menu = page.expect(message("new_popup", parent=probe.id), 10, "the menu")
    probe.do("unmenu")
    page.expect(message("destroy", id=menu["id"]), 10, "the menu to close")


def test_becoming_a_dialog_later(page):
    """A window can be given a parent, and lose it, while it's open."""
    app = Protocols(page, "windows")
    other = page.expect(message("new_toplevel", title="protocols dialog"), 10, "the second window")
    assert not other.get("parent"), "on its own at first"
    app.do("join")
    page.expect(message("parent", id=other["id"], parent=app.id), 5, "the window to become the other's dialog")
    app.do("leave")
    page.expect(message("parent", id=other["id"], parent=None), 5, "and its own again")


def test_a_window_with_its_own_icon(page):
    app = Protocols(page, "windows")

    def icon():
        return page.icons.get(app.id, (None, b""))

    app.do("icon")
    page.until(lambda: icon()[0] == "image/png", 5, "the window's own icon")
    png = icon()[1]
    size = png[16:24]
    assert size == (128).to_bytes(4, "big") * 2, f"the bigger of the two it has: {size}"
    assert first_pixel(png) == (255, 0, 0, 255)
    app.do("noicon")
    page.until(lambda: icon()[0] == "", 5, "no icon any more")


def test_dragging_a_tab_out(page):
    """A window that goes with a drag and drop, as a browser's tab does."""
    app = Protocols(page, "tab", title="main")
    page.wait_frame(app.id)

    def press(at):
        page.send({"t": "motion", "id": app.id, "x": at[0], "y": at[1], "dx": 1, "dy": 1})
        page.send({"t": "button", "button": LEFT, "pressed": True})

    def let_go():
        page.send({"t": "button", "button": LEFT, "pressed": False})

    log = app.mark()
    press((50, 50))
    app.do("pull")
    page.expect(message("dnd", on=True), 5, "the drag")
    tab = page.expect(message("new_toplevel", title="protocols tab"), 5, "the tab as a window")
    assert tab["drag"] == {"x": 20, "y": 10}, "it goes with the pointer, held at that point"
    page.send({"t": "motion", "id": app.id, "x": 80, "y": 60, "dx": 1, "dy": 1})
    let_go()
    page.expect(message("dnd", on=False), 5, "the drag to end")
    app.wait_log("cancelled", 5, "the app to be told", log)
    # "dropped" first: otherwise the tab would go back to where it was.
    assert [line for line in app.lines(log) if line != "started"] == ["dropped", "cancelled"]

    # The same window again, though it's shown already.
    since = page.mark()
    press((50, 50))
    app.do("carry")
    page.expect(message("drag_window", id=tab["id"], drag={"x": 20, "y": 10}), 5, "the window to go with the next drag", since)
    let_go()
    page.expect(message("dnd", on=False), 5, "that drag to end", since)
    page.expect_none(message("destroy"), 0.3, "its windows stay", since)


def test_a_window_comes_back_where_it_was(page):
    """Apps can name their windows (xdg-session-management): opened again,
    they're as they were."""
    place = {"x": 222, "y": 111, "z": 14, "desk": 1, "min": False, "max": False, "fs": False}

    def start(how):
        since = page.mark()
        app = Protocols(page, how, title="named")
        page.wait_frame(app.id)
        page.expect(message("geometry", id=app.id, w=400), 5, "its size", since)
        return app

    def stop(app):
        page.send({"t": "wm", "id": app.id, "s": place})
        page.pump(0.3)
        app.stop()
        page.expect(message("destroy", id=app.id), 5, "it to close")

    app = start("named-launch")
    assert app.lines()[:2] == ["session created", "window new 0x0"]
    assert not app.window.get("wm"), "no place yet"
    stop(app)

    log = app.mark()
    app = start("named-launch")
    assert app.lines(log)[:2] == ["session restored", "window restored 400x300"]
    assert app.window["wm"] == {"x": 222, "y": 111, "max": False}, "its place, on the desktop that's shown"
    stop(app)

    app = start("named-restore")
    assert app.window["wm"] == place, "after a crash, exactly as it was"


def test_an_app_comes_to_the_front_only_after_a_click(page):
    """Not on its own, but right after a click on its notification."""
    app, other = Probe(page, "behind"), Probe(page, "in-front")
    page.focus(other.id)
    page.wait_out_clicks()
    since = page.mark()
    app.do("present")
    page.expect_none(message("activate", id=app.id), 2, "it came to the front on its own", since)

    log = app.mark()
    app.do("notify")
    notification = page.expect(message("notify", summary="Probe"), 10, "the notification")
    page.shell_click({"t": "notification_action", "id": notification["id"], "action": "default"})
    app.wait_log("action default", 10, "the click to reach the app", log)
    page.expect(message("activate", id=app.id), 10, "the app to come to the front", since)


def test_starting_an_app_thats_running_brings_it_to_the_front(page):
    """The new copy hands the token it's started with to the one that runs."""
    app, other = Probe(page, "behind"), Probe(page, "in-front")
    page.focus(other.id)
    page.wait_out_clicks()
    since = page.mark()
    app.do("present made-up")
    page.expect_none(message("activate", id=app.id), 2, "it came to the front with a made-up token", since)

    page.spawn(f'echo "present $XDG_ACTIVATION_TOKEN" > {app.folder}/ctl')
    page.expect(message("activate", id=app.id), 10, "the app to come to the front", since)


def test_the_screens_size_is_one_wine_can_count_with(page):
    """Wine 11 ends a game when the size it started with and the screen's
    size now, times the DPI, don't reduce to a fraction of 16 bits. Alt+Tab
    out of Warframe did, after the browser had gone full screen: these are
    its sizes. Xwayland is told the real ones (test_x11.py)."""
    app = Protocols(page, "screen")
    told = []
    for w, h, scale in [(1462, 915, 2), (1470, 923, 2), (1463, 917, 1), (1279, 719, 173 / 120), (1470, 885, 2)]:
        since = app.mark()
        page.send({"t": "output", "w": w, "h": h, "scale": scale})
        line = app.wait_log(lambda line: line.startswith("screen "), 5, "the screen's size", since)
        words = line.split()
        size, logical = [int(n) for n in words[1:3]], [int(n) for n in words[4:6]]
        for side, there, shown in zip(size, (w, h), logical):
            assert there * scale - 16 < side <= there * scale + 0.5, "nearly all of it, and no more"
            assert abs(shown - side / scale) <= 0.5
        told.append(size)

    for dpi in (96, 192):
        for then in told:
            for now in told:
                for a, b in zip(now, then):
                    assert a * dpi // math.gcd(a * dpi, b) < 1 << 16, f"{then}, then {now}, at {dpi} DPI"
