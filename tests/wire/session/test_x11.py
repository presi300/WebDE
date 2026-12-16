"""X11 apps, through Xwayland.

Several of these check the patch to Smithay (see vendor/README.md)."""

import pytest

from harness import TEST_APPS
from harness.apps import Probe
from harness.page import RIGHT, SCREEN, message


def test_an_x11_window(page):
    probe = Probe(page, "probe", x11=True)
    assert probe.window["x11"] is True
    page.place(probe.id)

    page.click(probe.id, probe.BODY, RIGHT)
    menu = page.expect(message("new_override"), 10, "its menu (an override-redirect window)")
    probe.do("unmenu")
    page.expect(message("destroy", id=menu["id"]), 10, "the menu to close")

    probe.do("maximize")
    page.expect(message("maximize_request", id=probe.id, on=True), 10, "the maximize request")

    page.close_window(probe.id)
    page.expect(message("destroy", id=probe.id), 10, "the window to close (WM_DELETE_WINDOW)")


@pytest.fixture
def both(page):
    """An X11 window and a Wayland one."""
    return Probe(page, "x11", x11=True), Probe(page, "wayland")


def open_launcher(page, app):
    since = app.mark()
    app.do("launcher")
    app.wait_log("launcher grabbed", 5, "the launcher to take the keyboard", since)
    page.pump(0.5)


@pytest.mark.parametrize("ends_by", ["closing", "going to another window"])
def test_a_launcher_takes_the_keyboard(page, both, ends_by):
    """One that grabs the keyboard (rofi, dmenu) gets the keys until it closes
    or the user goes to another window."""
    x11, wayland = both
    page.focus(wayland.id)
    page.pump(0.5)
    page.type("m")
    wayland.wait_log("key press m -", 5, "a key in the Wayland window")

    open_launcher(page, x11)
    since = wayland.mark()
    page.type("m")
    x11.wait_log("launcher m", 5, "a key in the launcher")
    assert wayland.keys(since) == [], "and not in the Wayland window"

    if ends_by == "closing":
        x11.do("close-launcher")
    else:
        page.focus(wayland.id)
    page.pump(0.5)
    page.type("m")
    wayland.wait_log("key press m -", 5, f"a key in the Wayland window after {ends_by}", since)


def test_a_menu_hidden_and_shown_at_once_stays(page):
    """Nor does it go on blinking by itself."""
    app = Probe(page, "probe", x11=True)
    open_launcher(page, app)
    since = app.mark()
    for _ in range(5):
        app.do("blink")
        page.pump(0.3)
    assert app.lines(since).count("launcher shown") >= 5
    since = app.mark()
    page.pump(1)
    assert app.lines(since).count("launcher shown") == 0, "it went on blinking"


@pytest.mark.parametrize("kind", ["menu", "window"])
@pytest.mark.parametrize("ms", [0, 0.3, 2, 10])
def test_hidden_and_shown_before_it_was_drawn(page, kind, ms):
    """Games do this as they start. Each time it's shown a window has a new
    surface, and the first one only reaches us once X11 has already said that
    it's gone."""
    page.wait_for_x11()
    since = page.mark()
    page.spawn(f"exec python3 {TEST_APPS}/remap.py {kind} {ms} remapped 6")

    def open_windows():
        opened = [m["id"] for m in page.seen[since:] if m.get("t") in ("new_toplevel", "new_override")]
        closed = [m["id"] for m in page.seen[since:] if m.get("t") == "destroy"]
        return [id for id in opened if id not in closed]

    page.until(lambda: open_windows() and all(id in page.codecs for id in open_windows()), 5, "the window to come, and not stay empty")
    page.pump(0.3)
    assert len(open_windows()) == 1


def test_x11_hears_which_window_is_active(page, both):
    """Wine's games go by it."""
    x11, wayland = both
    for window, active in ((x11, "me"), (wayland, "none"), (x11, "me"), (wayland, "none")):
        page.focus(window.id)
        page.pump(0.5)
        since = x11.mark()
        x11.do("active")
        said = x11.wait_log(lambda line: line.startswith("active "), 5, "the active window", since)
        assert said == f"active {active}", f"with {window.window['title']} in front"


def test_x11_hears_that_it_is_minimized(page):
    app = Probe(page, "probe", x11=True)
    page.focus(app.id)
    page.pump(0.5)

    def wait_minimized(minimized, what, since):
        app.wait_log(lambda line: line.startswith("state") and ("iconified" in line) == minimized, 5, what, since)

    since = app.mark()
    app.do("minimize")
    wait_minimized(True, "the app to hear that it minimized itself", since)
    since = app.mark()
    page.focus(app.id)
    wait_minimized(False, "the app to hear that it's back", since)
    since = app.mark()
    page.send({"t": "wm", "id": app.id, "s": {"min": True}})
    wait_minimized(True, "the app to hear that the user minimized it", since)


def test_the_screen_a_game_sees(page):
    """With bars that hide for a full-screen window, X11 apps get the whole
    screen's size, and the area the bars leave free."""
    width, height = SCREEN
    bar = 44
    app = Probe(page, "probe", x11=True)
    page.send({"t": "output", "w": width, "h": height - bar, "scale": 1, "full": [width, height]})
    page.pump(1)
    app.do("screen")
    screen = app.wait_log(lambda line: line.startswith("screen "), 5, "the screen's size")
    assert screen == f"screen {width} {height} work {width} {height - bar}"

    app.do("big")
    window = page.expect(message("new_toplevel", title="probe big"), 10, "a window that's full screen before it's shown")
    assert window["fullscreen"]
