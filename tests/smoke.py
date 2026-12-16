"""What the browser tests (shell_test.py, ui_test.py) share, until they move
to Playwright. The wire tests have helpers of their own in wire/harness."""

import base64
import http.client
import json
import os
import signal
import socket
import ssl
import struct
import subprocess
import sys
import time
import urllib.parse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PASSWORD = "smoke test pass 1"
NEW_PASSWORD = "smoke test pass 2"
# evdev key codes for typing into the terminal.
KEYS = {"t": 20, "o": 24, "u": 22, "c": 46, "h": 35, "k": 37, " ": 57, "\n": 28, "s": 31, "m": 50, "e": 18}


# The test server's system defaults: harmless to the other checks
# (ticket_hours as built in).
DEFAULTS = """ticket_hours = 12

[shell.theme]
mode = "light"

[shells.mine]
dock = "left"
"""


class Failed(Exception):
    pass


def check(cond, what):
    if not cond:
        raise Failed(what)


class WebDE:
    """A WebDE server of the test's own, and HTTP helpers for it."""

    def __init__(self, binary, tmp, port, gpu):
        self.tmp = tmp
        self.port = port
        self.origin = f"https://127.0.0.1:{port}"
        self.env = {k: v for k, v in os.environ.items() if not k.startswith(("WEBDE_", "XDG_SESSION_ID"))}
        self.env.update(
            WEBDE_LISTEN=f"127.0.0.1:{port}",
            WEBDE_ADDR=f"127.0.0.1:{port}",
            WEBDE_RUNTIME_DIR=f"{tmp}/run",
            WEBDE_CONFIG=f"{tmp}/cfg/config.toml",
            WEBDE_DEFAULTS=f"{tmp}/cfg/defaults.toml",
            WEBDE_LOG_DIR=f"{tmp}/logs",
            WEBDE_KIOSK_DIR=f"{tmp}/run",
            WEBDE_TLS="true",
            WEBDE_LOG="debug",
            WEBDE_GPU="true" if gpu else "false",
        )
        self.binary = binary
        self.proc = None
        self.ctx = ssl.create_default_context()
        self.ctx.check_hostname = False
        self.ctx.verify_mode = ssl.CERT_NONE

    def start(self):
        os.makedirs(f"{self.tmp}/cfg", exist_ok=True)
        with open(f"{self.tmp}/cfg/defaults.toml", "w") as f:
            f.write(DEFAULTS)
        out = open(f"{self.tmp}/server.out", "wb")
        self.proc = subprocess.Popen([self.binary], env=self.env, stdout=out, stderr=out, stdin=subprocess.DEVNULL, start_new_session=True)
        for _ in range(150):
            try:
                if self.get("/api/ping")[0] == 200:
                    return
            except OSError:
                pass
            if self.proc.poll() is not None:
                raise Failed(f"WebDE exited at start (see {self.tmp}/server.out)")
            time.sleep(0.2)
        raise Failed("WebDE didn't answer within 30 s")

    def ours(self):
        """Processes of this test's WebDE (the server, its sessions, their apps)."""
        mark = f"WEBDE_ADDR=127.0.0.1:{self.port}".encode()
        pids = []
        for p in os.listdir("/proc"):
            if p.isdigit() and int(p) != os.getpid():
                try:
                    with open(f"/proc/{p}/environ", "rb") as f:
                        if mark in f.read().split(b"\0"):
                            pids.append(int(p))
                except OSError:
                    pass
        return pids

    def stop(self):
        """Stop the server and anything it left running (sessions run on
        their own, so a failed test could leave one)."""
        for sig in (signal.SIGTERM, signal.SIGKILL):
            pids = self.ours()
            for p in pids:
                try:
                    os.kill(p, sig)
                except OSError:
                    pass
            for _ in range(50):
                if not self.ours():
                    break
                time.sleep(0.1)
        if self.proc:
            self.proc.wait(5)

    def cli(self, *args, stdin=None, env=None):
        r = subprocess.run([self.binary, *args], env={**self.env, **(env or {})}, input=stdin, capture_output=True, text=True, timeout=60)
        return r.returncode, r.stdout.strip(), r.stderr.strip()

    def request(self, method, path, body=None, cookie=None, headers=None, host=None):
        conn = http.client.HTTPSConnection("127.0.0.1", self.port, context=self.ctx, timeout=30)
        h = {"Host": host or f"127.0.0.1:{self.port}"}
        if cookie:
            h["Cookie"] = cookie
        if method != "GET":
            h.update({"X-WebDE": "1", "Origin": f"https://{h['Host']}", "Content-Type": "application/json"})
        h.update(headers or {})
        data = body if isinstance(body, (bytes, str)) or body is None else json.dumps(body)
        conn.request(method, path, body=data, headers=h)
        r = conn.getresponse()
        raw = r.read()
        conn.close()
        try:
            parsed = json.loads(raw) if raw else {}
        except ValueError:
            parsed = raw.decode(errors="replace")
        return r.status, parsed, r.getheader("Set-Cookie"), r.getheader("Location")

    def get(self, path, **kw):
        return self.request("GET", path, **kw)

    def post(self, path, body=None, **kw):
        return self.request("POST", path, body if body is not None else {}, **kw)

    def login(self, link, headers=None, host=None):
        """Use a login link; the cookie it sets."""
        u = urllib.parse.urlsplit(link)
        status, _, cookie, _ = self.get(f"{u.path}?{u.query}", headers=headers, host=host)
        check(status == 303 and cookie, f"login link refused ({status})")
        return cookie.split(";")[0]

    def state(self, cookie, headers=None):
        status, me, _, _ = self.get("/api/me", cookie=cookie, headers=headers)
        return me.get("state") if status == 200 else me.get("error")


class Socket:
    """A minimal WebSocket client (enough for WebDE's session socket)."""

    def __init__(self, webde, cookie, path="/"):
        raw = socket.create_connection(("127.0.0.1", webde.port), timeout=10)
        self.s = webde.ctx.wrap_socket(raw, server_hostname="127.0.0.1")
        key = base64.b64encode(os.urandom(16)).decode()
        self.s.sendall(
            (
                f"GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{webde.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\nOrigin: {webde.origin}\r\nCookie: {cookie}\r\n\r\n"
            ).encode()
        )
        head = b""
        while b"\r\n\r\n" not in head:
            chunk = self.s.recv(1)
            if not chunk:
                raise Failed("the session socket closed during the handshake")
            head += chunk
        self.status = head.split(b" ")[1].decode()
        self.buf = b""
        self.closed = False

    def send(self, msg, opcode=0x81):
        """A JSON message, or bytes as a binary one."""
        data = msg if isinstance(msg, bytes) else json.dumps(msg).encode()
        if isinstance(msg, bytes):
            opcode = 0x82
        mask = os.urandom(4)
        n = len(data)
        head = bytes([opcode]) + (bytes([0x80 | n]) if n < 126 else bytes([0x80 | 126]) + struct.pack(">H", n) if n < 65536 else bytes([0x80 | 127]) + struct.pack(">Q", n))
        self.s.sendall(head + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

    def _read(self, n, deadline):
        while len(self.buf) < n:
            self.s.settimeout(max(0.05, deadline - time.time()))
            chunk = self.s.recv(65536)
            if not chunk:
                self.closed = True
                raise EOFError
            self.buf += chunk
        out, self.buf = self.buf[:n], self.buf[n:]
        return out

    def recv(self, timeout=10):
        """The next message: ('text', dict) or ('bin', bytes); None on timeout."""
        deadline = time.time() + timeout
        try:
            b0, b1 = self._read(2, deadline)
            n = b1 & 0x7F
            if n == 126:
                n = struct.unpack(">H", self._read(2, deadline))[0]
            elif n == 127:
                n = struct.unpack(">Q", self._read(8, deadline))[0]
            payload = self._read(n, deadline + 10)
        except (socket.timeout, TimeoutError, ssl.SSLError):
            return None
        op = b0 & 0x0F
        if op == 8:
            self.closed = True
            raise EOFError
        if op == 1:
            return ("text", json.loads(payload))
        if op == 2:
            # Acknowledge frames as a browser does (at a frame's last region);
            # without it the session thinks the link is congested.
            if payload[:1] == b"\x07" and len(payload) >= 20:
                wid, seq = struct.unpack("<II", payload[1:9])
                if not payload[18] & 2:
                    self.send({"t": "ack", "id": wid, "seq": seq})
            return ("bin", payload)
        return self.recv(max(0.1, deadline - time.time()))

    def wait(self, pred, timeout, what):
        """Read until pred(kind, msg) is true; fail after timeout."""
        deadline = time.time() + timeout
        while time.time() < deadline:
            m = self.recv(deadline - time.time())
            if m and pred(*m):
                return m
        raise Failed(f"timed out waiting for {what}")

    def close(self):
        try:
            self.s.close()
        except OSError:
            pass


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p
