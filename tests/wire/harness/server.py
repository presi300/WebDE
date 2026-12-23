"""A WebDE of the test's own: its process, its HTTP API and its sessions."""

import http.client
import json
import os
import re
import signal
import socket
import ssl
import subprocess
import urllib.parse
from glob import glob

from . import ROOT
from .page import Page
from .wait import Failed, until
from .websocket import WebSocket

PASSWORD = "wire test pass 1"

# The system defaults the test server starts with: one of WebDE's settings
# (as built in), one of the default shell's and one of another shell's.
DEFAULTS = """ticket_hours = 12

[shell.theme]
mode = "light"

[shells.mine]
dock = "left"
"""


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def sound_server(folder):
    """The environment that has a WebDE use the test's own PipeWire (the
    `pipewire` fixture) instead of the user's."""
    return {"PIPEWIRE_REMOTE": f"{folder}/pipewire-0", "PULSE_SERVER": f"unix:{folder}/pulse/native"}


class Reply:
    """An HTTP answer. `body` is the JSON, or the text if it isn't JSON."""

    def __init__(self, response):
        self.raw = response.read()
        self.status = response.status
        self.headers = response.headers
        try:
            self.body = json.loads(self.raw) if self.raw else {}
        except ValueError:
            self.body = self.raw.decode(errors="replace")

    def __repr__(self):
        return f"<{self.status} {str(self.body)[:300]}>"


class WebDE:
    """A WebDE server on a spare port, with every folder it uses in `folder`.

    It can't touch a WebDE you're running: its address, settings, logs and
    sockets are all its own.

        webde = WebDE(binary, folder)
        webde.start()
        webde.set_up()                  # logs in and sets the password
        session = webde.new_session()
        page = session.connect()
        webde.stop()
    """

    def __init__(self, binary, folder, gpu=False, **env):
        self.binary = binary
        self.folder = folder
        self.port = free_port()
        self.host = f"127.0.0.1:{self.port}"
        self.owner = None  # the cookie of the login that set the password
        self.process = None
        self.tls = ssl.create_default_context()
        self.tls.check_hostname = False
        self.tls.verify_mode = ssl.CERT_NONE
        self.env = {
            # Nothing of a WebDE the tests may be running in.
            **{k: v for k, v in os.environ.items() if not k.startswith(("WEBDE_", "XDG_SESSION_ID"))},
            "WEBDE_LISTEN": self.host,
            "WEBDE_ADDR": self.host,
            "WEBDE_RUNTIME_DIR": f"{folder}/run",
            "WEBDE_KIOSK_DIR": f"{folder}/run",
            "WEBDE_CONFIG": f"{folder}/config/config.toml",
            "WEBDE_DEFAULTS": f"{folder}/config/defaults.toml",
            "WEBDE_LOG_DIR": f"{folder}/logs",
            # (WebDE keeps shaders there: not in the user's.)
            "XDG_DATA_HOME": f"{folder}/share",
            # (It writes GTK's colours there.)
            "XDG_CONFIG_HOME": f"{folder}/xdg-config",
            "WEBDE__SESSION__SCREENSHOT_DIR": f"{folder}/screenshots",
            "WEBDE_DROP_DIR": f"{folder}/dropped",
            "WEBDE_LOG": "debug",
            "WEBDE_TLS": "true",
            "WEBDE_GPU": "true" if gpu else "false",
            # Never the machine's real Tailscale (test_tailscale.py has a
            # fake one).
            "WEBDE_TAILSCALE": "false",
            "WEBDE_NETWORK_MANAGER": "false",
            # No camera in the user's PipeWire (test_camera.py has its own).
            "WEBDE_CAMERA": "false",
            **env,
        }
        os.makedirs(f"{folder}/config")
        with open(f"{folder}/config/defaults.toml", "w") as f:
            f.write(DEFAULTS)

    # -- the process

    def start(self):
        with open(f"{self.folder}/server.out", "wb") as out:
            self.process = subprocess.Popen([self.binary], env=self.env, stdin=subprocess.DEVNULL, stdout=out, stderr=out, start_new_session=True)

        def answers():
            if self.process.poll() is not None:
                raise Failed(f"WebDE exited at start: {self.output()[-500:]}")
            try:
                return self.get("/api/ping").status == 200
            except OSError:
                return False

        until(answers, 30, "WebDE to answer")

    def stop(self):
        """Stop the server and all it started (sessions outlive the server,
        so stopping that alone would leave them running)."""
        for sig in (signal.SIGTERM, signal.SIGKILL):
            for pid in self.processes():
                try:
                    os.kill(pid, sig)
                except OSError:
                    pass
            try:
                until(lambda: not self.processes(), 5, "its processes to end")
                break
            except Failed:
                continue
        if self.process:
            self.process.wait(5)

    def processes(self):
        """PIDs of the server, its sessions and their apps, found by the
        address in their environment. Never anyone else's."""
        mark = f"WEBDE_ADDR={self.host}".encode()
        pids = []
        for pid in filter(str.isdigit, os.listdir("/proc")):
            try:
                with open(f"/proc/{pid}/environ", "rb") as f:
                    if mark in f.read().split(b"\0"):
                        pids.append(int(pid))
            except OSError:
                pass
        return pids

    def command(self, *args, env=None):
        """Run the `webde` command against this server; the finished process."""
        return subprocess.run([self.binary, *args], env={**self.env, **(env or {})}, capture_output=True, text=True, timeout=60)

    def output(self):
        """What the server itself has printed."""
        with open(f"{self.folder}/server.out", errors="replace") as f:
            return f.read()

    def log_files(self):
        return [f"{self.folder}/server.out", *glob(f"{self.folder}/logs/*.log")]

    def panics(self):
        """Lines of its logs that say a part of it crashed."""
        lines = []
        for path in self.log_files():
            with open(path, errors="replace") as f:
                lines += [f"{path}: {line.strip()}" for line in f if re.search("panicked|panic in thread", line)]
        return lines

    # -- the HTTP API

    def request(self, method, path, body=None, cookie=None, headers=None, host=None):
        """One request. A dict is sent as JSON, with the headers a page sends.

        `host` is the address it's asked by, if not the server's own.
        """
        host = host or self.host
        send = {"Host": host}
        if cookie:
            send["Cookie"] = cookie
        if method != "GET":
            send |= {"X-WebDE": "1", "Origin": f"https://{host}", "Content-Type": "application/json"}
        send |= headers or {}
        connection = http.client.HTTPSConnection("127.0.0.1", self.port, context=self.tls, timeout=30)
        try:
            connection.request(method, path, body=json.dumps(body) if isinstance(body, dict) else body, headers=send)
            return Reply(connection.getresponse())
        finally:
            connection.close()

    def get(self, path, **options):
        return self.request("GET", path, **options)

    def post(self, path, body=None, **options):
        return self.request("POST", path, {} if body is None else body, **options)

    # -- logging in

    def login_link(self):
        made = self.command("--login-link")
        assert made.returncode == 0, f"webde --login-link: {made.stderr}"
        return made.stdout.strip()

    def log_in(self, link, **options):
        """Use a login link (or just its path); the cookie it gives."""
        url = urllib.parse.urlsplit(link)
        reply = self.get(f"{url.path}?{url.query}", **options)
        cookie = reply.headers["Set-Cookie"]
        assert reply.status == 303 and cookie, f"the login link is refused: {reply}"
        return cookie.split(";")[0]

    def login_state(self, cookie, **options):
        """"ok", "locked" or "setup", or "login" if the cookie is worth nothing."""
        reply = self.get("/api/me", cookie=cookie, **options)
        return reply.body.get("state") if reply.status == 200 else reply.body.get("error")

    def set_up(self):
        """Log in and set the password, as on a first start. The login's
        cookie is kept as `owner`."""
        self.owner = self.log_in(self.login_link())
        reply = self.post("/api/password", {"new": PASSWORD}, cookie=self.owner)
        assert reply.status == 200, f"setting the password: {reply}"

    # -- sessions

    def new_session(self, name="test"):
        """Start a desktop session and wait until it runs."""
        reply = self.post("/api/sessions", {"name": name}, cookie=self.owner)
        assert reply.status == 200, f"starting a session: {reply}"
        session = Session(self, reply.body["id"])
        session.wait_running()
        return session

    def sessions(self):
        return self.get("/api/sessions", cookie=self.owner).body["sessions"]

    def restorable(self):
        """Sessions that crashed and can be restored."""
        return self.get("/api/sessions", cookie=self.owner).body["restorable"]


class Session:
    """One desktop session of a WebDE."""

    def __init__(self, webde, id):
        self.webde = webde
        self.id = id
        self.path = f"/api/sessions/{id}"

    def info(self):
        """How the session list describes it ({} if it's not there)."""
        return next((s for s in self.webde.sessions() if s["id"] == self.id), {})

    def wait_running(self):
        until(lambda: self.info().get("state") == "running", 30, f"session {self.id} to run")

    def connect(self, cookie=None, window=None, hello=True):
        """Connect as a page does (which takes the session over from a page
        connected before). `window`: as that window's own tab, which leaves
        the desktop's page alone. `hello`: wait for the session's."""
        cookie = cookie or self.webde.owner
        path = f"/s/{self.id}" + (f"?window={window}" if window else "")
        page = Page(WebSocket(self.webde.port, path, cookie, self.webde.tls), f"{self.webde.folder}/apps/{self.id}")
        if hello:
            page.say_hello()
        return page

    def kill(self):
        """Crash it. (Only ever a process of this test's.)"""
        pid = self.pid()
        os.kill(pid, signal.SIGKILL)
        return pid

    def pid(self):
        pid = self.info()["pid"]
        assert pid in self.webde.processes(), "the session is the test's own"
        return pid

    def helpers(self, program):
        """PIDs of the programs of that name the session itself started, such
        as "Xwayland" (which has a clean environment: it's found by its parent)."""
        found, parent = [], self.pid()
        for pid in filter(str.isdigit, os.listdir("/proc")):
            try:
                with open(f"/proc/{pid}/stat") as f:
                    stat = f.read()
            except OSError:
                continue
            # "pid (name) state parent …"; the name may have brackets in it.
            name = stat[stat.index("(") + 1:stat.rindex(")")]
            if name == program and int(stat[stat.rindex(")") + 2:].split()[1]) == parent:
                found.append(int(pid))
        return found

    def log(self):
        """The session's log (not its apps')."""
        with open(f"{self.webde.folder}/logs/session-{self.id}.log", errors="replace") as f:
            return f.read()

    def end(self):
        reply = self.webde.request("DELETE", self.path, cookie=self.webde.owner)
        assert reply.status == 200, f"ending session {self.id}: {reply}"


def client_library_protocol():
    """The protocol version web/packages/client speaks."""
    with open(f"{ROOT}/web/packages/client/src/protocol.ts") as f:
        return int(re.search(r"export const PROTOCOL = (\d+);", f.read()).group(1))
