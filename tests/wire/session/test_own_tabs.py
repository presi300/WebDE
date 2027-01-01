"""A window in a browser tab of its own: a second page beside the desktop's,
which has that window and what hangs off it."""

from concurrent.futures import ThreadPoolExecutor

import pytest

from harness.apps import Probe
from harness.page import RIGHT, SCREEN, message

# Longer than a window keeps its tab after the tab's connection closed, in
# seconds (RELOAD_GRACE in src/session/viewers.rs).
AFTER_RELOAD_GRACE = 6


@pytest.fixture(params=["wayland", "x11"])
def probe(page, request):
    return Probe(page, "probe", x11=request.param == "x11")


@pytest.fixture
def tab(session, page, probe):
    connected = session.connect(window=probe.id)
    yield connected
    connected.close()


def redraw(page, probe, size):
    """Have the app draw a new frame, at that size."""
    page.resize(probe.id, size)


def wait_for_screen(tab, probe):
    """Until the app knows the tab's screen: X takes a moment to grow, and
    the pointer can't go where there's none yet."""
    def seen():
        log = probe.mark()
        probe.do("monitors")
        return len(probe.wait_log(lambda line: line.startswith("monitors"), 5, "the app's screens", log).split()) == 3

    tab.until(seen, 5, "the app to see the tab's screen")


def test_the_window_moves_to_its_tab(page, probe, tab):
    """The tab gets the window's frames and decides its size; the desktop
    only hears that it's elsewhere, and goes on with its other windows."""
    assert tab.hello["window"] == probe.id
    shown = tab.expect(message("new_toplevel", id=probe.id), 5, "the window in the tab")
    assert shown["own_tab"]
    page.expect(message("own_tab", id=probe.id, on=True), 5, "the desktop to hear of it")
    assert not any(m["t"] == "replaced" for m in page.seen), "the desktop keeps its connection"

    tab.wait_frame(probe.id)
    page.pump(0.3)
    page.forget_frames()
    since = tab.mark()
    redraw(tab, probe, (520, 360))
    tab.expect(message("geometry", id=probe.id, w=520, h=360), 10, "the tab's size", since)
    page.resize(probe.id, (300, 300))
    page.pump(1)
    assert probe.id not in page.pieces, "its frames go to the tab only"
    tab.expect_none(message("geometry", id=probe.id, w=300), 0.5, "the desktop has no say in it", since)

    other = Probe(page, "other")
    tab.expect_none(message("new_toplevel", id=other.id), 0.5, "other windows open on the desktop")
    probe.do("title renamed")
    for at in (page, tab):
        at.expect(message("title", id=probe.id, title="renamed"), 5, "both to know its title")


def test_menus_and_dialogs_go_along(page, probe, tab):
    wait_for_screen(tab, probe)
    tab.focus(probe.id)
    tab.click(probe.id, probe.BODY, RIGHT)
    menu = tab.expect(lambda m: m["t"] in ("new_popup", "new_override"), 10, "the menu in the tab")
    tab.wait_frame(menu["id"])
    probe.do("unmenu")
    tab.expect(message("destroy", id=menu["id"]), 5, "it to close")
    probe.do("dialog")
    dialog = tab.expect(message("new_toplevel", parent=probe.id), 10, "the dialog in the tab")
    page.expect_none(lambda m: m.get("id") in (menu["id"], dialog["id"]), 0.5, "the desktop has neither")

    # Back on the desktop, the dialog comes along.
    since = page.mark()
    page.send({"t": "own_tab_end", "id": probe.id})
    page.expect(message("own_tab", id=probe.id, on=False), 5, "the window to come back", since)
    page.expect(message("new_toplevel", id=dialog["id"]), 5, "and its dialog", since)
    page.forget_frames()
    page.wait_frame(dialog["id"])


def test_the_keyboard_is_where_the_user_is(page, probe, tab):
    """Each tab has a window the keyboard goes to while it's used."""
    other = Probe(page, "other")
    page.focus(other.id)
    tab.focus(probe.id)
    tab.send({"t": "active"})
    log = probe.mark()
    tab.type("t")
    probe.wait_log(lambda line: line.startswith("key press t"), 5, "the key in the tab's window", log)

    # The desktop gives another window the keyboard meanwhile: not while the
    # user is in the tab.
    page.focus(None)
    page.focus(other.id)
    page.pump(0.3)
    log, elsewhere = probe.mark(), other.mark()
    tab.type("o")
    probe.wait_log(lambda line: line.startswith("key press o"), 5, "the next key too", log)
    assert not other.keys(elsewhere)

    page.send({"t": "active"})
    page.type("u")
    other.wait_log(lambda line: line.startswith("key press u"), 5, "the key on the desktop", elsewhere)
    assert not [k for k in probe.keys(log) if " u " in k]


def test_a_reload_and_closing_the_tab(session, page, probe, tab):
    tab.close()
    page.pump(1)
    again = session.connect(window=probe.id)
    again.wait_frame(probe.id)
    page.expect_none(message("own_tab", on=False), AFTER_RELOAD_GRACE, "a reload keeps the window in its tab")

    # A second tab for the same window takes over from the first.
    third = session.connect(window=probe.id)
    again.expect(message("replaced"), 5, "the first tab to hear of it")
    third.wait_frame(probe.id)

    since = page.mark()
    page.forget_frames()
    third.close()
    page.expect(message("own_tab", id=probe.id, on=False), AFTER_RELOAD_GRACE, "the window to come back", since)
    page.wait_frame(probe.id)


def test_a_tab_with_something_to_say_hears_that_it_was_replaced(session, page):
    """Its connection ends while it's sending: were the news lost, it would
    connect again and take the window back."""
    probe = Probe(page, "probe")
    tab = session.connect(window=probe.id)
    for _ in range(20):
        with ThreadPoolExecutor() as other:
            newer = other.submit(session.connect, window=probe.id)
            try:
                while not newer.done():
                    tab.send({"t": "pong", "n": 0})
            except OSError:
                pass  # It ended. What it was told is still to be read.
            tab.expect(message("replaced"), 5, "the tab to hear of it")
            tab.close()
            tab = newer.result()
    tab.close()


def test_the_desktop_can_come_and_go(session, page, probe, tab):
    """The window's tab goes on without the desktop's, whose next page hears
    where the window is."""
    tab.wait_frame(probe.id)
    page.close()
    tab.forget_frames()
    redraw(tab, probe, (540, 380))
    tab.wait_frame(probe.id)
    desktop = session.connect()
    known = desktop.expect(message("new_toplevel", id=probe.id), 5, "the window in the task bar")
    assert known["own_tab"]
    tab.expect_none(message("replaced"), 0.5, "the tab keeps its connection")
    desktop.close()


def test_the_tab_is_a_screen_of_its_own(page, probe, tab):
    """Beside the desktop's, as big as the tab; X11 games, which take the
    primary one's size, find it there."""
    x11 = bool(probe.window.get("x11"))

    def monitors():
        log = probe.mark()
        probe.do("monitors")
        return probe.wait_log(lambda line: line.startswith("monitors"), 5, "the app's screens", log).split()[1:]

    # (Wayland apps are told multiples of 16: test_windows.py.)
    tall = 900 if x11 else 896
    small = "1000,700" if x11 else "992,688"

    def expect(desktop, own, primary):
        want = [m for m in (desktop, own) if m]
        if x11:
            want = [m + ("*" if m == primary else "") for m in want]
        page.until(lambda: sorted(monitors()) == sorted(want), 5, f"the screens to be {want}, not {monitors()}")

    desktop = f"0,0,{SCREEN[0]},{SCREEN[1]}"
    tab.send({"t": "output", "w": 1600, "h": 900, "scale": 1})
    own = f"{SCREEN[0]},0,1600,{tall}"
    expect(desktop, own, own)

    # Its window is there, and its menus are placed from the tab's corner.
    tab.send({"t": "position", "id": probe.id, "x": 0, "y": 0})
    tab.resize(probe.id, (1600, 900), fullscreen=True)
    tab.expect(message("geometry", id=probe.id, w=1600, h=900), 10, "it to fill the tab")
    tab.focus(probe.id)
    tab.click(probe.id, (1590, 800), RIGHT)
    menu = tab.expect(lambda m: m["t"] in ("new_popup", "new_override"), 10, "the menu")
    assert 1200 < menu["x"] < 1600 and 0 < menu["y"] < 900, f"inside the tab: {menu}"
    probe.do("unmenu")

    # The desktop gets smaller: the tab's screen moves up to it.
    page.send({"t": "output", "w": 1000, "h": 700, "scale": 1})
    desktop, own = f"0,0,{small}", f"1000,0,1600,{tall}"
    expect(desktop, own, own)
    if x11:
        log = probe.mark()
        probe.do("pointer")
        at = probe.wait_log(lambda line: line.startswith("pointer"), 5, "where the window is", log).split()
        assert at[-2:] == ["1000", "0"], f"the window moves along: {at}"

    page.send({"t": "own_tab_end", "id": probe.id})
    expect(desktop, None, desktop)


def test_the_tab_has_its_own_scale(page, tab, probe):
    if probe.window.get("x11"):
        return  # (X11 has one scale for all its screens)
    tab.send({"t": "output", "w": 800, "h": 600, "scale": 2})
    tab.resize(probe.id, (400, 300))
    tab.until(lambda: tab.sizes.get(probe.id, (0, 0))[0] >= 800, 10, "frames with twice the pixels")


def test_the_apps_next_window_takes_the_tab(page, probe, tab):
    """A game that replaces its window to go full screen stays in its tab."""
    since, log = tab.mark(), page.mark()
    probe.do("swap")
    tab.expect(message("destroy", id=probe.id), 10, "the first window to go", since)
    big = tab.expect(message("new_toplevel", title="probe big"), 10, "the next one in the tab", since)
    tab.expect(message("own_tab", id=big["id"], on=True), 5, "the tab to know it's its window now", since)
    tab.wait_frame(big["id"])

    # Without a next one, the tab is over.
    probe.do("close-big")
    tab.expect(message("own_tab", id=big["id"], on=False), 10, "the tab to end", since)
    page.expect(message("own_tab", id=big["id"], on=False), 5, "the desktop to hear of it", log)


def test_a_window_that_is_not_there(session, page):
    tab = session.connect(window=9999, hello=False)
    tab.expect(message("own_tab", id=9999, on=False), 5, "the tab to be told")
    tab.close()


def test_it_comes_back_as_it_was(page, tab, probe):
    """The desktop hears the size the window had there, and whether the app
    is full screen now."""
    size = [m for m in page.seen if m.get("t") == "geometry" and m["id"] == probe.id][-1]
    tab.resize(probe.id, (800, 600), fullscreen=True)
    tab.expect(message("geometry", id=probe.id, w=800, h=600), 10, "it to fill the tab")
    since = page.mark()
    tab.send({"t": "own_tab_end", "id": probe.id})
    back = page.expect(message("own_tab", id=probe.id, on=False), 5, "the window to come back", since)
    assert (back["w"], back["h"], back["fullscreen"]) == (size["w"], size["h"], True)


def test_the_tab_knows_of_the_desktop(session, page, probe, tab):
    """The window's tab plays the sound while no page has the desktop."""
    assert tab.hello["desktop"]
    since = tab.mark()
    page.close()
    tab.expect(message("desktop", on=False), 5, "the tab to hear the desktop closed", since)
    since = tab.mark()
    desktop = session.connect()
    tab.expect(message("desktop", on=True), 5, "the tab to hear it's back", since)
    desktop.close()


def test_a_file_dialogs_questions_are_answered_in_the_tab(page, tab, webde):
    """The page that asked gets the answer, whichever it is."""
    questions = [("fs_list", {"path": webde.folder}), ("fs_places", {}), ("fs_find", {"path": webde.folder, "query": "config"}),
                 ("fs_mkdir", {"path": f"{webde.folder}/made in a tab"})]
    for n, (what, fields) in enumerate(questions):
        tab.send({"t": what, "req": 100 + n, **fields})
        tab.expect(message(what, req=100 + n), 10, f"the answer to {what}")
    tab.send({"t": "fs_list", "req": 200, "path": webde.folder, "names": ["config", "not there"]})
    assert [e["name"] for e in tab.expect(message("fs_list", req=200), 10, "some names")["entries"]] == ["config"]
    page.pump(0.3)
    assert not any(m["t"].startswith("fs_") for m in page.seen), "the desktop didn't ask"
