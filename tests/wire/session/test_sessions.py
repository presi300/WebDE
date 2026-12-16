"""Connecting to sessions, and having several."""

import pytest

from harness.apps import Probe
from harness.page import message
from harness.server import client_library_protocol
from harness.wait import until


def test_protocol_versions_agree(page, webde):
    """The server's, the session's and the client library's."""
    server = webde.get("/api/ping").body["protocol"]
    assert server == page.hello["protocol"] == client_library_protocol()


def test_windows_are_there_after_reconnecting(session):
    """With what the page has saved about them."""
    page = session.connect()
    probe = Probe(page, "probe")
    page.send({"t": "wm", "id": probe.id, "s": {"x": 321, "y": 123, "z": 7, "max": False}})
    page.pump(0.5)
    page.close()
    again = session.connect()
    window = again.expect(message("new_toplevel", id=probe.id), 15, "the window again")
    assert window["wm"]["x"] == 321


def test_sessions_are_independent(webde, page):
    other = webde.new_session("other")
    other_page = other.connect()
    Probe(other_page, "elsewhere")
    page.expect_none(message("new_toplevel", title="elsewhere"), 1, "another session's window")

    other.end()
    until(lambda: not other.info(), 15, "it to be gone from the list")
    with pytest.raises(EOFError):
        other_page.pump(3)
