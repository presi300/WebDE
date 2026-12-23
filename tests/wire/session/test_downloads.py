"""Files apps copy or drag, offered to the page's device as a download."""

import io
import os
import shutil
import zipfile

import pytest
from harness.apps import Probe
from harness.page import LEFT, message


@pytest.fixture
def folder(webde, request):
    """Some files: "a b.txt", "é.bin" (3 MB), and "pictures", a folder."""
    path = f"{webde.folder}/{request.node.name.replace('[', '-').strip(']')}"
    os.makedirs(f"{path}/pictures/empty")
    files = {"a b.txt": b"some text", "é.bin": os.urandom(3_000_000), "pictures/one.png": b"one", "pictures/run.sh": b"#!/bin/sh\n"}
    for name, data in files.items():
        with open(f"{path}/{name}", "wb") as f:
            f.write(data)
    os.chmod(f"{path}/pictures/run.sh", 0o755)
    yield path
    shutil.rmtree(path)


def uri(path):
    return "file://" + path.replace(" ", "%20").replace("é", "%C3%A9")


def copy(page, *uris):
    """Copy files, as a file manager does; what the page is told."""
    since = page.mark()
    page.spawn(f"printf '%s\\r\\n' {' '.join(repr(u) for u in uris)} | wl-copy -t text/uri-list")
    return page.expect(message("clipboard"), 10, "what was copied", since)


def test_a_copied_file(page, webde, folder):
    files = copy(page, uri(f"{folder}/é.bin"))["files"]
    assert (files["name"], files["count"]) == ("é.bin", 1)
    path = f"/api/downloads/{files['id']}"
    assert webde.get(path).status == 401, "needs a login"
    reply = webde.get(path, cookie=webde.owner)
    assert reply.status == 200, reply
    with open(f"{folder}/é.bin", "rb") as f:
        assert reply.raw == f.read()
    assert reply.headers["Content-Disposition"] == "attachment; filename*=UTF-8''%C3%A9.bin"
    assert reply.headers["Content-Type"] == "application/octet-stream"
    assert webde.get(path, cookie=webde.owner).status == 404, "it works once"
    assert webde.get("/api/downloads/..%2Fsettings", cookie=webde.owner).status == 404


def test_copied_files_come_as_a_zip(page, webde, folder):
    files = copy(page, uri(f"{folder}/a b.txt"), uri(f"{folder}/pictures"), "https://example.org/")["files"]
    assert files["count"] == 2
    reply = webde.get(f"/api/downloads/{files['id']}", cookie=webde.owner)
    assert reply.headers["Content-Disposition"].endswith("''Files.zip")
    with zipfile.ZipFile(io.BytesIO(reply.raw)) as z:
        assert z.testzip() is None
        assert z.namelist() == ["a b.txt", "pictures/", "pictures/empty/", "pictures/one.png", "pictures/run.sh"]
        assert z.read("a b.txt") == b"some text"
        assert z.getinfo("pictures/run.sh").external_attr >> 16 & 0o777 == 0o755
    assert webde.get(f"/api/downloads/{copy(page, uri(f'{folder}/pictures'))['files']['id']}", cookie=webde.owner).headers["Content-Disposition"].endswith("''pictures.zip")


def test_links_and_missing_files_are_no_download(page, folder):
    assert "files" not in copy(page, "https://example.org/", uri(f"{folder}/not there"))


@pytest.mark.parametrize("by", ["mouse", "finger"])
def test_dragged_files(page, webde, folder, by):
    source, target = Probe(page, "source"), Probe(page, "target")
    source.do(f"files {uri(f'{folder}/a b.txt')}")
    x, y = source.BODY

    def at(app, x, y):
        if by == "mouse":
            page.send({"t": "motion", "id": app, "x": x, "y": y, "dx": 0, "dy": 0})
        else:
            page.send({"t": "touch", "kind": "motion", "id": app, "slot": 0, "x": x, "y": y})

    def drag():
        since = page.mark()
        if by == "mouse":
            at(source.id, x, y)
            page.send({"t": "button", "button": LEFT, "pressed": True})
        else:
            page.send({"t": "touch", "kind": "down", "id": source.id, "slot": 0, "x": x, "y": y})
        for step in range(6):
            at(source.id, x + 10 * step, y)
            page.pump(0.05)
        page.expect(message("dnd", on=True), 5, "the drag", since)
        return page.expect(message("dnd_files"), 5, "the files dragged", since)

    def let_go():
        since = page.mark()
        if by == "mouse":
            page.send({"t": "button", "button": LEFT, "pressed": False})
        else:
            page.send({"t": "touch", "kind": "up", "slot": 0})
        page.expect(message("dnd", on=False), 5, "the end of the drag", since)

    # Onto the page's own place for it: over no window.
    files = drag()
    assert (files["name"], files["count"]) == ("a b.txt", 1)
    at(target.id, x, y)
    page.pump(0.2)
    if by == "mouse":
        page.send({"t": "leave"})
    else:
        at(0, 0, 0)
    let_go()
    source.wait_log("drag fails", 5, "the drag to end")
    assert webde.get(f"/api/downloads/{files['id']}", cookie=webde.owner).raw == b"some text"
    assert not [line for line in target.lines() if line.startswith("dropped")]

    # And onto an app, as ever.
    drag()
    for step in range(4):
        at(target.id, x + step, y)
        page.pump(0.1)
    let_go()
    target.wait_log(f"dropped {uri(f'{folder}/a b.txt')}", 5, "the file to reach the other app")


def test_dragged_links_are_no_download(page):
    source = Probe(page, "source")
    source.do("files https://example.org/")
    x, y = source.BODY
    page.send({"t": "motion", "id": source.id, "x": x, "y": y, "dx": 0, "dy": 0})
    page.send({"t": "button", "button": LEFT, "pressed": True})
    for step in range(6):
        page.send({"t": "motion", "id": source.id, "x": x + 10 * step, "y": y, "dx": 0, "dy": 0})
        page.pump(0.05)
    page.expect(message("dnd", on=True), 5, "the drag")
    page.expect_none(message("dnd_files"), 1, "no files are dragged")
    page.send({"t": "button", "button": LEFT, "pressed": False})
