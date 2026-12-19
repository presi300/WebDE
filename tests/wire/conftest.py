"""What each wire test can ask for (pytest fixtures); see tests/README.md.

  page          a page connected to a new desktop session, the usual one
  session       that session (to connect again, crash it, read its log)
  webde         the WebDE it runs on, shared by the tests: don't change its
                settings or its password
  own_webde     a WebDE of the test's own, set up, to do anything with
  fresh_webde   the same, before its first login (no password yet)
  new_webde     makes one with other options: new_webde(gpu=True)
  pipewire      a sound and video server of the test's own (its folder), for
                new_webde(**sound_server(pipewire))

Each gets temporary folders and ends when the test does, whatever happened.
"""

import glob
import shutil
import subprocess
import sys
import tempfile

import pytest

from harness import ROOT, TEST_APPS
from harness.server import WebDE


def pytest_addoption(parser):
    parser.addoption("--binary", default=f"{ROOT}/target/release/webde", help="the webde to test (default: the release build)")
    parser.addoption("--keep", action="store_true", help="keep the tests' folders (logs) even when they pass")


def pytest_configure(config):
    missing = [program for program in ("foot", "pacat", "wl-copy", "Xwayland") if not shutil.which(program)]
    if missing:
        raise pytest.UsageError(f"needs {', '.join(missing)} on PATH: run it inside `nix develop`")


@pytest.hookimpl(wrapper=True)
def pytest_runtest_makereport(item, call):
    """Remember whether the test failed, for what's kept of it, and say where."""
    report = yield
    if report.failed:
        item.session.stash.setdefault(FAILED, set()).add(item.nodeid)
        folders = [value.folder for value in getattr(item, "funcargs", {}).values() if isinstance(value, WebDE)]
        for folder in folders:
            report.sections.append(("WebDE's folder", f"{folder} (logs/, server.out, and the apps' own logs in apps/)"))
    return report


FAILED = pytest.StashKey()


class Servers:
    """Starts WebDEs and, at the end, stops them and removes their folders
    (kept after a failure, or with --keep)."""

    def __init__(self, request):
        self.request = request
        self.started = []

    def start(self, **options):
        # (A short path: those of Unix sockets can't be long.)
        folder = tempfile.mkdtemp(prefix="webde-test-", dir="/tmp")
        webde = WebDE(self.request.config.getoption("binary"), folder, **options)
        self.started.append(webde)
        webde.start()
        return webde

    def stop(self):
        panics = []
        for webde in self.started:
            webde.stop()
            panics += webde.panics()
        failed = self.request.session.stash.get(FAILED, set())
        # A shared server is kept if any test failed, a test's own if it did.
        keep = any(self.request.scope == "session" or test == self.request.node.nodeid for test in failed)
        if not (keep or panics or self.request.config.getoption("keep")):
            for webde in self.started:
                shutil.rmtree(webde.folder, ignore_errors=True)
        assert not panics, f"a part of WebDE crashed: {panics[:3]}"


@pytest.fixture(scope="session")
def webde(request):
    servers = Servers(request)
    try:
        server = servers.start()
        server.set_up()
        yield server
    finally:
        servers.stop()


@pytest.fixture
def new_webde(request):
    servers = Servers(request)
    try:
        yield servers.start
    finally:
        servers.stop()


@pytest.fixture
def pipewire(tmp_path_factory):
    # (Out of WebDE's folder, which it has to be there before.)
    folder = str(tmp_path_factory.mktemp("pw"))
    process = subprocess.Popen([sys.executable, f"{TEST_APPS}/pipewire.py", folder], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    assert process.stdout.readline() == "ready\n"
    yield folder
    process.stdin.close()
    process.wait(10)


@pytest.fixture
def fresh_webde(new_webde):
    return new_webde()


@pytest.fixture
def own_webde(new_webde):
    server = new_webde()
    server.set_up()
    return server


@pytest.fixture
def session(webde, request):
    started = webde.new_session(request.node.name)
    yield started
    if started.info():
        started.end()


@pytest.fixture
def page(session):
    connected = session.connect()
    yield connected
    connected.close()


@pytest.fixture
def sound(page):
    """For tests that need sound. Without it they fail: skipped, nobody would
    notice that the session's sound is broken."""
    assert page.hello.get("audio"), "the session has no sound (is PipeWire or PulseAudio running?)"


@pytest.fixture
def gpu():
    """For tests that need a GPU: skipped without one."""
    if not glob.glob("/dev/dri/renderD*"):
        pytest.skip("no GPU here")
