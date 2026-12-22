"""How a tab's connection fared, in the server's log (src/server/link.rs)."""

import re

from harness.apps import Protocols
from harness.wait import until


def test_a_tabs_connection_is_logged(webde, session, page):
    """Each busy second, and the sum once the tab is gone. Over HTTPS: what's
    counted is the connection to the browser, not the relay's inner one."""
    Protocols(page, "moving").do("start")
    name = rf"session {session.id}, connection \d+"
    busy = rf"{name}: \d+ kB arrived, \d+ of [1-9]\d* packets sent again .*round trip up to \d+ ms"
    page.until(lambda: re.search(busy, webde.output()), 15, "a busy second in the log")
    page.close()
    until(lambda: re.search(rf"{name} ended: [1-9]\d* kB arrived, ", webde.output()), 10, "the sum in the log")
