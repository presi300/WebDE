"""What the wire tests are built from (see tests/README.md).

  server.py     WebDE: a server of the test's own, its HTTP API, its sessions
  websocket.py  WebSocket: the connection a page has to a session
  page.py       Page: the test acting as the page; what it sends and has seen
  apps.py       App, Probe, Protocols: the test apps in tests/apps
  fuzz_http.py  mangled HTTP requests
  wait.py       until(): wait for something to become true

Standard library only.
"""

import os

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "../../.."))
TEST_APPS = os.path.join(ROOT, "tests/apps")
