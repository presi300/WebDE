"""Drags between X11 apps and Wayland ones, and files from the page's device
dropped on X11 apps (src/wayland/xdnd.rs)."""

import pytest
from harness.apps import Probe
from harness.page import LEFT, message

FILE = "file:///etc/hostname"


class Drag:
    """The drag of a probe's file, by mouse or finger."""

    def __init__(self, page, source, by="mouse"):
        self.page, self.by, self.source = page, by, source
        x, y = Probe.BODY
        since = page.mark()
        if by == "mouse":
            self.at(source.id, x, y)
            page.send({"t": "button", "button": LEFT, "pressed": True})
        else:
            page.send({"t": "touch", "kind": "down", "id": source.id, "slot": 0, "x": x, "y": y})
        for step in range(6):
            self.at(source.id, x + 10 * step, y)
            page.pump(0.05)
        page.expect(message("dnd", on=True), 5, "the drag", since)

    def at(self, app, x, y):
        if self.by == "mouse":
            self.page.send({"t": "motion", "id": app, "x": x, "y": y, "dx": 0, "dy": 0})
        else:
            self.page.send({"t": "touch", "kind": "motion", "id": app, "slot": 0, "x": x, "y": y})

    def over(self, app):
        """Some moves over an app, as a person's."""
        x, y = Probe.BODY
        for step in range(5):
            self.at(app.id, x + 3 * step, y)
            self.page.pump(0.05)

    def let_go(self):
        since = self.page.mark()
        if self.by == "mouse":
            self.page.send({"t": "button", "button": LEFT, "pressed": False})
        else:
            self.page.send({"t": "touch", "kind": "up", "slot": 0})
        self.page.expect(message("dnd", on=False), 5, "the end of the drag", since)


@pytest.fixture
def apps(page):
    """Opens apps side by side: "x11" or "wayland" each. The first has a file
    to drag."""

    def opened(*kinds):
        probes = []
        for i, kind in enumerate(kinds):
            probe = Probe(page, f"{kind}-{i}", x11=kind == "x11")
            page.place(probe.id, 20 + 420 * i, 60)
            probes.append(probe)
        probes[0].do(f"files {FILE}")
        page.pump(0.3)
        return probes

    return opened


def drops(app):
    return [line for line in app.lines() if line.startswith("dropped")]


@pytest.mark.parametrize("by", ["mouse", "finger"])
@pytest.mark.parametrize("kinds", [("x11", "wayland"), ("wayland", "x11"), ("x11", "x11")], ids=" to ".join)
def test_a_file_dragged_to_another_app(page, apps, kinds, by):
    source, target = apps(*kinds)
    # (Twice: nothing of the first is in the way of the second.)
    for count in (1, 2):
        drag = Drag(page, source, by)
        drag.over(target)
        drag.let_go()
        page.until(lambda: len(drops(target)) == count, 5, "the file to reach the other app")
        page.until(lambda: source.lines().count("drag ends") == count, 5, "the drag to end")
    assert drops(target) == [f"dropped {FILE}"] * 2
    assert drops(source) == []
    assert "drag fails" not in source.lines(), "the app was told that its file was taken"


@pytest.mark.parametrize("kinds", [("x11", "wayland"), ("wayland", "x11")], ids=" to ".join)
def test_a_drag_let_go_over_nothing(page, apps, kinds):
    source, target = apps(*kinds)
    drag = Drag(page, source)
    drag.over(target)
    page.send({"t": "leave"})
    page.pump(0.2)
    drag.let_go()
    source.wait_log("drag fails", 5, "the drag to fail")
    assert drops(target) == []
    # The mouse is as it was before.
    since = target.mark()
    page.click(target.id, target.BODY, LEFT)
    target.wait_log("button 1", 5, "a click", since)


@pytest.mark.parametrize("by", ["mouse", "finger"])
def test_going_on_before_an_x11_app_has_taken_a_drop(page, apps, by):
    """An app that's slow to answer has the drop for a while. A click or tap
    elsewhere meanwhile isn't lost."""
    source, target = apps("wayland", "x11")
    drag = Drag(page, source, by)
    drag.over(target)
    target.do("hang 3")
    page.pump(0.3)
    drag.let_go()
    since = source.mark()
    x, y = Probe.BODY
    if by == "mouse":
        page.click(source.id, source.BODY, LEFT)
        source.wait_log("button 1", 2, "the click", since)
    else:
        page.send({"t": "touch", "kind": "down", "id": source.id, "slot": 0, "x": x, "y": y})
        page.send({"t": "touch", "kind": "up", "slot": 0})
        source.wait_log("touch begin", 2, "the tap", since)


def test_a_drag_past_other_windows(page, apps):
    """From an X11 app over Wayland and X11 ones by turns: the last gets it."""
    source, wayland, x11 = apps("x11", "wayland", "x11")
    drag = Drag(page, source)
    for app in (wayland, x11, wayland, x11):
        drag.over(app)
    drag.let_go()
    x11.wait_log(f"dropped {FILE}", 5, "the file to reach the X11 app")
    drag = Drag(page, source)
    for app in (x11, wayland, x11, wayland):
        drag.over(app)
    drag.let_go()
    wayland.wait_log(f"dropped {FILE}", 5, "the file to reach the Wayland app")
    assert len(drops(x11)) == len(drops(wayland)) == 1


def test_files_dragged_in_x11_apps_can_be_downloaded(page, webde, apps):
    source, = apps("x11")
    since = page.mark()
    drag = Drag(page, source)
    files = page.expect(message("dnd_files"), 5, "the file dragged", since)
    assert (files["name"], files["count"]) == ("hostname", 1)
    page.send({"t": "leave"})
    drag.let_go()
    with open("/etc/hostname", "rb") as f:
        assert webde.get(f"/api/downloads/{files['id']}", cookie=webde.owner).raw == f.read()


def test_an_x11_app_that_closes_while_dragging(page, apps):
    source, target = apps("x11", "wayland")
    drag = Drag(page, source)
    drag.over(target)
    since = page.mark()
    source.do("quit")
    page.expect(message("dnd", on=False), 5, "the end of the drag", since)
    page.send({"t": "button", "button": LEFT, "pressed": False})
    page.click(target.id, target.BODY, LEFT)
    target.wait_log("button 1", 5, "a click in the other app")
    assert drops(target) == []


def test_a_file_of_the_devices_dropped_on_an_x11_app(page, webde):
    probe = Probe(page, "probe", x11=True)
    page.place(probe.id, 50, 60)
    x, y = probe.BODY
    page.send({"t": "drag_start", "files": True, "text": False, "uri": False})
    for step in range(4):
        page.send({"t": "motion", "id": probe.id, "x": x + step, "y": y, "dx": 0, "dy": 0})
        page.pump(0.05)
    page.send({"t": "drop_begin", "files": [{"name": "an x11 drop.txt"}], "text": None, "uris": None})
    page.send(b"\x03" + (0).to_bytes(4, "little") + b"dropped text")
    page.send({"t": "drop_end"})
    line = probe.wait_log(lambda line: line.startswith("dropped"), 5, "the file to reach the app")
    assert line.endswith("an%20x11%20drop.txt")
    with open(line.removeprefix("dropped file://").replace("%20", " "), "rb") as f:
        assert f.read() == b"dropped text"
