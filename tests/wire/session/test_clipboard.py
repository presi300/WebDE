"""The clipboard, shared by the page and the session's apps, and what's dropped on them."""

import os
import struct

import pytest
from harness.apps import Probe
from harness.page import message

DROPPED_FILE, PASTED_FILE = 3, 4  # The kinds of binary message.


def test_from_the_page_to_an_app(page):
    page.send({"t": "set_clipboard", "text": "from the page 123"})
    assert page.output_of("wl-paste -n") == "from the page 123"
    assert "text/html" not in page.output_of("wl-paste -l")


def test_from_an_app_to_the_page(page):
    page.spawn("wl-copy 'from an app 456'")
    copied = page.expect(message("clipboard", text="from an app 456"), 10, "what an app copied")
    assert "html" not in copied


def test_formatted_text_from_the_page(page):
    page.send({"t": "set_clipboard", "text": "é word", "html": "<b>é</b> word"})
    assert page.output_of("wl-paste -n") == "é word"
    html = page.output_of("wl-paste -n -t text/html")
    assert html.endswith("<b>é</b> word") and "charset=utf-8" in html


@pytest.mark.parametrize("x11", [False, True], ids=["wayland", "x11"])
def test_formatted_text_from_an_app(page, x11):
    app = Probe(page, "copies", x11=x11)
    page.focus(app.id)
    page.click(app.id, app.BODY)
    app.wait_log(lambda line: line.startswith("button"), 10, "the click")
    app.do("copy")
    page.expect(message("clipboard", text="bold word", html="<b>bold</b> word"), 10, "what it copied")
    # The page having read it takes nothing from other apps, however often they paste.
    for _ in range(2):
        assert page.output_of("wl-paste -n -t text/html") == "<b>bold</b> word"
        assert page.output_of("wl-paste -n") == "bold word"


def test_the_page_hears_that_the_clipboard_was_emptied(page):
    """What an X11 app copied goes with it."""
    page.wait_for_x11()
    app = Probe(page, "copies", x11=True)
    page.focus(app.id)
    page.click(app.id, app.BODY)
    app.wait_log(lambda line: line.startswith("button"), 10, "the click")
    app.do("copy")
    page.expect(message("clipboard", text="bold word"), 10, "what it copied")
    since = page.mark()
    app.stop()
    page.expect(message("clipboard_cleared"), 10, "the page to hear of it", since)


def test_files_that_cannot_be_saved(new_webde, tmp_path):
    """The drop folder can't be made: it's said, and nothing is pasted."""
    (tmp_path / "file").touch()
    webde = new_webde(WEBDE_DROP_DIR=f"{tmp_path}/file/dropped")
    webde.set_up()
    page = webde.new_session().connect()
    page.send({"t": "set_clipboard", "text": "from before"})
    page.send({"t": "paste_begin", "files": [{"name": "a.txt"}]})
    page.send(struct.pack("<BI", PASTED_FILE, 0) + b"some notes")
    page.send({"t": "paste_end"})
    page.expect(lambda m: m["t"] == "error" and "Couldn’t save “a.txt”" in m["msg"], 10, "the user to be told")
    assert page.output_of("wl-paste -n") == "from before"
    page.close()


def test_files_pasted_in_the_page(page, webde):
    png = b"\x89PNG\r\n\x1a\n made up"

    def paste(**files):
        page.send({"t": "paste_begin", "files": [{"name": name.replace("_", ".")} for name in files]})
        for index, data in enumerate(files.values()):
            for part in (data[:4], data[4:]):
                page.send(struct.pack("<BI", PASTED_FILE, index) + part)
        page.send({"t": "paste_end"})

    paste(notes_txt=b"some notes", picture_png=png)
    paths = page.output_of("wl-paste -n -t text/plain").splitlines()
    assert [os.path.basename(p) for p in paths] == ["notes.txt", "picture.png"]
    assert all(p.startswith(webde.folder) for p in paths), "in the drop folder"
    assert [open(p, "rb").read() for p in paths] == [b"some notes", png]
    assert page.output_of("wl-paste -n -t text/uri-list").split() == [f"file://{p}" for p in paths]
    assert page.output_of("wl-paste -n -t x-special/gnome-copied-files").split() == ["copy", *(f"file://{p}" for p in paths)]
    assert "image/png" not in page.output_of("wl-paste -l")

    paste(picture_png=png)
    assert page.output_of("wl-paste -n -t text/plain").endswith("picture (1).png"), "nothing is overwritten"
    assert "image/png" in page.output_of("wl-paste -l"), "one picture can be pasted as such"


def test_a_file_dropped_on_an_app(page, webde):
    app = Probe(page, "takes")
    x, y = app.BODY
    page.send({"t": "drag_start", "files": True, "text": False, "uri": False})
    page.send({"t": "motion", "id": app.id, "x": x, "y": y, "dx": 0, "dy": 0})
    page.pump(0.2)
    page.send({"t": "drop_begin", "files": [{"name": "a drop.txt"}], "text": None, "uris": None})
    page.send(struct.pack("<BI", DROPPED_FILE, 0) + b"dropped text")
    page.send({"t": "drop_end"})
    uri = app.wait_log(lambda line: line.startswith("dropped"), 10, "the file to reach the app").split()[1]
    assert uri == f"file://{webde.folder}/dropped/a%20drop.txt"
    with open(f"{webde.folder}/dropped/a drop.txt") as f:
        assert f.read() == "dropped text"
