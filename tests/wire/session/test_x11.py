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


# ---- on a screen with a scale (xwayland.rs, "scale")

# 1.44 is what a browser zoomed to 144% has, as WebDE rounds it: no size
# divides by it.
SCALES = [1.5, 2, 173 / 120]


def set_scale(page, scale):
    page.send({"t": "output", "w": SCREEN[0], "h": SCREEN[1], "scale": scale})
    page.pump(0.5)


def ask(app, question):
    """What the app answers: the numbers in it."""
    since = app.mark()
    app.do(question)
    line = app.wait_log(lambda line: line.startswith(f"{question} "), 5, f"its {question}", since)
    return [int(word) for word in line.split() if word.lstrip("-").isdigit()]


@pytest.mark.parametrize("scale", SCALES)
def test_x11_apps_know_the_scale(page, scale):
    """And full screen is exactly the screen: games hold the mouse only then."""
    set_scale(page, scale)
    app = Probe(page, "probe", x11=True)
    gtk, dpi = ask(app, "scale")
    assert (gtk, dpi) == (2 if scale == 2 else 1, round(96 * scale))

    pixels = [round(side * scale) / gtk for side in SCREEN]
    assert ask(app, "screen")[:2] == pixels
    since = app.mark()
    page.send({"t": "position", "id": app.id, "x": 0, "y": 0})
    page.send({"t": "configure", "id": app.id, "w": SCREEN[0], "h": SCREEN[1], "maximized": False, "fullscreen": True})
    app.wait_log(f"size {pixels[0]:g} {pixels[1]:g}", 5, "it to fill the screen to the pixel", since)
    page.expect(message("geometry", id=app.id, w=SCREEN[0], h=SCREEN[1]), 5, "and the page to show it at the screen's size")


@pytest.mark.parametrize("scale", SCALES)
def test_x11_points_and_menus_at_a_scale(page, scale):
    set_scale(page, scale)
    app = Probe(page, "probe", x11=True)
    gtk, _ = ask(app, "scale")
    page.place(app.id, 100, 60)
    page.pump(0.3)
    at = (150, 130)
    since = page.mark()
    page.click(app.id, at, RIGHT)
    menu = page.expect(message("new_override"), 10, "its menu", since)
    x, y, left, top = ask(app, "pointer")
    for got, want in ((left, 100), (top, 60), (x, 100 + at[0]), (y, 60 + at[1])):
        assert abs(got * gtk - want * scale) <= 1 + gtk, f"{(x, y, left, top)} in the app's pixels"
    for got, want in ((menu["x"], 100 + at[0]), (menu["y"], 60 + at[1])):
        assert abs(got - want) <= 3, f"the menu is at {menu['x']}, {menu['y']}, not at the pointer"


@pytest.mark.parametrize("scale", [1, *SCALES])
def test_a_game_holding_the_mouse_at_a_scale(page, scale):
    """Full screen, it gets the mouse, and as many of its own pixels as the
    mouse moved on the screen."""
    set_scale(page, scale)
    app = Probe(page, "probe", x11=True)
    page.focus(app.id)
    page.place(app.id, 0, 0)
    page.resize(app.id, SCREEN, fullscreen=True)
    page.pump(1)
    page.click(app.id, (600, 500))
    page.pump(0.3)
    since = page.mark()
    app.do("capture")
    app.wait_log("capture 0", 5, "its grab")
    page.expect(message("pointer_lock", on=True), 5, "the page to be asked for the mouse", since)
    page.pump(0.5)
    since = app.mark()
    for _ in range(10):
        page.send({"t": "rel", "dx": 12, "dy": -6})
        page.pump(0.05)

    def moved(axis):
        return sum(int(line.split()[1 + axis]) for line in app.lines(since) if line.startswith("moved "))

    for axis, want in ((0, 120), (1, -60)):
        page.until(lambda: abs(moved(axis) - want * scale) <= 12, 5, f"it to move by {want * scale}")
    page.pump(0.3)
    for axis, want in ((0, 120), (1, -60)):
        assert abs(moved(axis) - want * scale) <= 12, "and no further"


def test_x11_follows_a_new_scale(page):
    """A window stays where it is and as big as it is; at 1x nobody's told
    anything until then."""
    app = Probe(page, "probe", x11=True)
    page.place(app.id, 100, 60)
    page.pump(0.5)
    since = page.mark()
    for scale in (2, 1.5, 1):
        set_scale(page, scale)
        page.until(lambda: ask(app, "scale")[1] == round(96 * scale), 5, f"it to hear of {scale}")
        page.pump(0.5)
        gtk, _ = ask(app, "scale")
        assert [v * gtk for v in ask(app, "pointer")[2:]] == [100 * scale, 60 * scale]
    sizes = [(m["w"], m["h"]) for m in page.seen[since:] if m.get("t") == "geometry" and m["id"] == app.id]
    assert not sizes or sizes[-1] == (400, 300), sizes


def screen_of(page, app, scale):
    """X's screen is this one's pixels at that scale."""
    page.until(lambda: ask(app, "screen")[:2] == [round(side * scale) for side in SCREEN], 5, f"the screen to be at {scale}")


def test_a_full_screen_game_keeps_its_resolution(page):
    """Games don't follow a new one: they'd go on in a corner of the screen.
    Its picture is scaled to fill it, until it leaves full screen."""
    set_scale(page, 1.25)
    app = Probe(page, "probe", x11=True)
    page.place(app.id, 0, 0)
    page.resize(app.id, SCREEN, fullscreen=True)
    page.pump(1)
    screen_of(page, app, 1.25)
    since = page.mark()
    log = app.mark()
    set_scale(page, 1.5)
    page.pump(1)
    screen_of(page, app, 1.25)
    assert not [line for line in app.lines(log) if line.startswith("size ")], "it was resized"
    # It's still the whole screen, for the page and for the mouse.
    assert all((m["w"], m["h"]) == SCREEN for m in page.seen[since:] if m.get("t") == "geometry" and m["id"] == app.id)
    page.send({"t": "motion", "id": app.id, "x": 800, "y": 400, "dx": 0, "dy": 0})
    page.pump(0.3)
    assert ask(app, "pointer")[:2] == [1000, 500]
    page.resize(app.id, (400, 300))
    screen_of(page, app, 1.5)
    assert ask(app, "scale")[1] == round(96 * 1.5)


def test_wine_keeps_the_screen_it_started_with(page):
    """Proton's games never hear of a new one, even in a window, so it's kept
    until the last of them has gone."""
    set_scale(page, 1.25)
    other = Probe(page, "other", x11=True)
    wine = Probe(page, "game", x11=True, x11_class="game.exe")
    set_scale(page, 1.5)
    page.pump(1)
    screen_of(page, other, 1.25)
    page.close_window(wine.id)
    screen_of(page, other, 1.5)


def test_x11_scrolls_alike_at_any_scale(page):
    """An app makes each step as big as the scale asks for by itself."""
    app = Probe(page, "probe", x11=True)
    page.place(app.id)
    moved = []
    for scale in (1, 2):
        set_scale(page, scale)
        page.send({"t": "motion", "id": app.id, "x": 200, "y": 200, "dx": 0, "dy": 0})
        since = app.mark()
        for _ in range(10):
            page.send({"t": "axis", "dx": 0, "dy": 20, "discrete": False})
        page.pump(0.5)
        moved.append(sum(float(line.split()[2]) for line in app.lines(since) if line.startswith("scroll ") and "stop" not in line))
    assert moved[0] > 0 and abs(moved[1] - moved[0]) <= moved[0] / 8, moved


def test_x11_at_1x_if_set_so(new_webde):
    webde = new_webde(WEBDE__SESSION__SHARP_X11="false")
    webde.set_up()
    page = webde.new_session("blurry").connect()
    set_scale(page, 2)
    app = Probe(page, "probe", x11=True)
    assert ask(app, "scale") == [1, 96]
    assert ask(app, "screen")[:2] == list(SCREEN)
    page.close()
