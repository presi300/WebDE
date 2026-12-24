"""What a session does for an AI assistant (src/session/assistant.rs): pictures
of windows, input, windows without a page, and the user's say in it."""

import os

import pytest

from harness import TEST_APPS
from harness.apps import App
from harness.assistant import Asks
from harness.page import LEFT, SCREEN, message
from harness.wait import until

TITLEBAR = 32


class Alone:
    """The probe in a session without a page, used by an assistant only."""

    lines, mark = App.lines, App.mark
    do = App.do

    def __init__(self, session, x11=False, name="probe"):
        self.folder = f"{session.webde.folder}/apps/{session.id}/{name}"
        os.makedirs(self.folder, exist_ok=True)
        self.asks = Asks(session)
        if x11:
            until(lambda: session.helpers("Xwayland") and session.info().get("x_display") is not None, 15, "Xwayland to be ready")
        env = f"GDK_BACKEND={'x11' if x11 else 'wayland'}"
        self.opened = self.asks("launch", cmd=f"{env} python3 {TEST_APPS}/probe.py {self.folder} {name}", look=True)
        assert len(self.opened.get("opened", [])) == 1, self.opened
        self.window = self.opened["opened"][0]
        self.id = self.window["id"]

    def wait_log(self, line, timeout, what, since=0):
        matches = line if callable(line) else lambda text: text == line
        return until(lambda: next(filter(matches, self.lines(since)), None), timeout, what)


@pytest.fixture(params=["wayland", "x11"])
def alone(session, request):
    return Alone(session, x11=request.param == "x11")


def test_an_app_without_a_page(alone):
    """It opens, has the keyboard, and can be seen."""
    assert alone.window["title"] == "probe" and alone.window["active"]
    picture = alone.asks.picture
    assert [picture.w, picture.h] == alone.window["size"], "the window without its shadow, pixel for pixel"
    assert len({picture.at(x, y) for x in range(0, picture.w, 7) for y in range(0, picture.h, 7)}) > 1, "something in it"
    listed = alone.asks("windows")["windows"]
    assert [w["id"] for w in listed] == [alone.id]


def test_clicks_and_keys(alone):
    since = alone.mark()
    answer = alone.asks("click", id=alone.id, x=200, y=220, look=True)
    assert answer["ok"] and answer["picture"]["window"] == alone.id
    alone.wait_log("button 1", 5, "the click", since)
    alone.asks("type", id=alone.id, text="aB\n")
    alone.asks("keys", id=alone.id, keys="ctrl+shift+t")
    alone.asks("scroll", id=alone.id, x=200, y=220, down=2)
    keys = [f"key press {k}" for k in ("a -", "B shift", "Return -", "T ctrl,shift")]
    for key in keys:
        alone.wait_log(key, 5, key, since)
    alone.wait_log(lambda line: line.startswith("scroll 0") and float(line.split()[2]) > 0, 5, "scrolling down", since)
    assert not [line for line in alone.lines(since) if line.startswith("unknown")]


def test_a_menu_is_in_the_picture(alone):
    """It's seen with its window, and a point in it is the menu's."""
    whole = (alone.asks.picture.w, alone.asks.picture.h)
    # Near the right edge: the menu reaches out of the window.
    at = (whole[0] - 10, 200)
    alone.asks("click", id=alone.id, x=at[0], y=at[1], button="right", look=True)
    menu = alone.asks.picture
    assert menu.w > whole[0], "the menu, too"
    assert menu.at(menu.w - 3, 3) == (128, 128, 128), "nothing beside it"
    # A click elsewhere in the window closes it.
    alone.asks("click", id=alone.id, x=30, y=whole[1] - 30, look=True)
    assert (alone.asks.picture.w, alone.asks.picture.h) == whole


def test_part_of_a_window(alone):
    whole = alone.asks.picture
    alone.asks("look", id=alone.id, area=[100, 40, 100, 50])
    part = alone.asks.picture
    assert (part.w, part.h) == (300, 150), "three times as big"
    assert part.at(151, 76) == whole.at(150, 65)
    # Points still count in the whole one.
    since = alone.mark()
    alone.asks("click", id=alone.id, x=whole.w - 5, y=whole.h - 5)
    alone.wait_log("button 1", 5, "a click outside the part", since)
    assert "outside" in alone.asks("click", id=alone.id, x=whole.w + 50, y=5)["error"]


def test_windows_open_and_close(alone):
    alone.do("dialog")
    dialog = until(lambda: next((w for w in alone.asks("windows")["windows"] if w["id"] != alone.id), None), 10, "the dialog")
    assert dialog["dialog_of"] == alone.id and dialog["title"] == "probe dialog"
    assert alone.asks("close", id=dialog["id"])["closed"] == [dialog["id"]]
    alone.wait_log("dialog closed", 5, "the dialog to close")
    assert "no window" in alone.asks("look", id=dialog["id"])["error"]


@pytest.mark.parametrize("ask, state, size", [("maximize", "maximized", (SCREEN[0], SCREEN[1] - TITLEBAR)), ("fullscreen", "fullscreen", SCREEN)])
def test_an_app_asks_for_a_state_without_a_page(alone, ask, state, size):
    """Nobody else would answer it."""
    before = alone.window["size"]
    since = alone.mark()
    alone.do(ask)
    alone.wait_log(lambda line: line.startswith("state") and state in line, 10, f"the app to be {state}", since)
    until(lambda: alone.asks("windows")["windows"][0]["size"] == list(size), 10, "its size")
    alone.do(f"un{ask}")
    until(lambda: alone.asks("windows")["windows"][0]["size"] == before, 10, "its size from before")


def test_sizes(alone):
    alone.asks("resize", id=alone.id, w=600, h=400)
    assert alone.asks("windows")["windows"][0]["size"] == [600, 400]
    alone.asks("show", id=alone.id, how="maximized", look=True)
    assert (alone.asks.picture.w, alone.asks.picture.h) == (SCREEN[0], SCREEN[1] - TITLEBAR)
    alone.asks("show", id=alone.id, how="normal")
    assert alone.asks("windows")["windows"][0]["size"] == [600, 400]


def test_the_clipboard(alone):
    assert alone.asks("clipboard")["text"] is None
    alone.asks("set_clipboard", text="from the assistant")
    assert alone.asks("clipboard")["text"] == "from the assistant"
    alone.asks("click", id=alone.id, x=200, y=220)
    alone.do("copy")
    until(lambda: alone.asks("clipboard")["text"] == "bold word", 10, "what the app copied")


def test_what_cannot_be_typed_is_said(session):
    alone = Alone(session)
    assert alone.asks("type", id=alone.id, text="a語")["left_out"] == "語"
    assert "banana" in alone.asks("keys", id=alone.id, keys="ctrl+banana")["error"]


def test_a_text_field(session):
    """Text goes to the app's text field, and Enter as a key."""
    alone = Alone(session)
    alone.do("entry one")
    until(lambda: len(alone.asks("windows")["windows"]) == 2, 10, "the field's window")
    field = next(w for w in alone.asks("windows")["windows"] if w["title"] == "entry")
    alone.asks("type", id=field["id"], text=" two é")
    alone.wait_log("text one two é|", 5, "the text")
    alone.asks("drag", id=field["id"], **{"from": [150, 40], "to": [2, 40]})
    alone.asks("type", id=field["id"], text="x")
    alone.wait_log("text x|", 5, "what was marked by dragging to be replaced")


def test_no_window(session):
    asks = Asks(session)
    answer = asks("launch", cmd="true", timeout=40)
    assert answer["nothing_opened"] and "picture" not in answer


# ------------------------------------------------------------- with a page


def test_looking_takes_nothing_from_the_page(session):
    """The page gets each change, though the assistant looked at it first."""
    page = session.connect()
    app = App(page, "probe", "probe.py", "probe", env="GDK_BACKEND=wayland")
    window = page.expect(message("new_toplevel", title="probe"), 10, "the window")["id"]
    page.wait_frame(window)
    asks = Asks(session)
    asks("look", id=window)
    before = asks.picture
    page.forget_frames()
    asks.send("click", id=window, x=200, y=60, look=True)
    page.pump(1.5)  # (The app draws on as the page keeps up.)
    asks.answer()
    assert before.differs(asks.picture), "the button looks different"
    assert window in page.codecs, "the change, for the page as well"
    app.stop()
    page.close()


@pytest.fixture
def shown(session):
    """The user's own session, with a page and the probe."""
    page = session.connect()
    app = App(page, "probe", "probe.py", "probe", env="GDK_BACKEND=wayland")
    app.session = session
    app.id = page.expect(message("new_toplevel", title="probe"), 10, "the window")["id"]
    page.wait_frame(app.id)
    yield app
    page.close()


def allow(page, allow=True, since=0):
    asked = page.expect(lambda m: m.get("t") == "assistant" and "asks" in m, 10, "the question", since)
    page.send({"t": "assistant_may", "n": asked["asks"]["n"], "allow": allow})
    return asked["asks"]


def test_the_user_is_asked(shown):
    page, asks = shown.page, Asks(shown.session, own=False)
    asks.send("windows")
    assert allow(page)["name"] == "Helper"
    assert [w["id"] for w in asks.answer()["windows"]] == [shown.id]
    # Not again; and the page is told who's here and what it does.
    since = page.mark()
    asks("click", id=shown.id, x=200, y=220)
    told = page.expect(lambda m: m.get("t") == "assistant" and m.get("at") and m["log"], 5, "what it does", since)
    assert told["on"] and told["name"] == "Helper" and not told["own"]
    assert told["log"][-1]["text"] == "Clicked in “probe”"
    asks("look", id=shown.id)
    page.expect(lambda m: m.get("t") == "assistant" and any(l["text"] == "Looked at “probe”" for l in m["log"]), 5, "that it looks, too", since)
    # Another one isn't let in along with it.
    assert "Another assistant" in Asks(shown.session, id="other", own=False)("windows")["error"]


def test_the_user_says_no(shown):
    page, asks = shown.page, Asks(shown.session, own=False)
    asks.send("windows")
    allow(page, False)
    assert "didn’t allow" in asks.answer()["error"]
    since = page.mark()
    assert "didn’t allow" in asks("windows")["error"], "without asking again at once"
    page.expect_none(lambda m: "asks" in m, 0.5, "another question", since)


def test_nobody_to_ask(session):
    assert "doesn't have this session open" in Asks(session, own=False)("windows")["error"]


def test_paused_and_stopped(shown):
    page, asks = shown.page, Asks(shown.session)
    asks("windows")
    page.send({"t": "assistant_go", "go": "paused"})
    page.expect(message("assistant", go="paused"), 5, "it to be paused")
    since = shown.mark()
    assert "paused" in asks("click", id=shown.id, x=200, y=220)["error"]
    assert asks("look", id=shown.id)["ok"]
    page.send({"t": "assistant_go", "go": "stopped"})
    page.expect(message("assistant", go="stopped"), 5, "it to be stopped")
    assert "stopped" in asks("look", id=shown.id)["error"]
    page.send({"t": "assistant_go", "go": "on"})
    page.expect(message("assistant", go="on"), 5, "it to go on", page.mark() - 1)
    assert "button 1" not in shown.lines(since)
    assert asks("click", id=shown.id, x=200, y=220)["ok"]
    shown.wait_log("button 1", 5, "the click", since)


def test_it_waits_for_the_user(shown):
    """What it does waits until the user has let go for so long; looking
    doesn't."""
    page, asks = shown.page, Asks(shown.session, wait=2)
    asks("windows")
    since = shown.mark()
    page.click(shown.id, (200, 220), LEFT)
    shown.wait_log("button 1", 5, "the user's click", since)
    assert asks("look", id=shown.id)["ok"]
    asks.send("keys", id=shown.id, keys="a")
    page.pump(1)
    assert not [line for line in shown.lines(since) if line.startswith("key")], "it waits"
    shown.wait_log("key press a -", 5, "its key, later", since)
    assert asks.answer()["ok"]


def test_stopped_in_the_middle(shown):
    """Nothing stays held down."""
    page, asks = shown.page, Asks(shown.session)
    asks("windows")
    since = shown.mark()
    asks.send("keys", id=shown.id, keys="a", times=100)
    shown.wait_log("key press a -", 5, "the first of them", since)
    page.send({"t": "assistant_go", "go": "stopped"})
    assert "stopped" in asks.answer()["error"]
    page.pump(0.5)
    keys = [line for line in shown.lines(since) if line.startswith("key")]
    assert len(keys) < 200 and keys[-1].startswith("key release")
