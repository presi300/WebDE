#!/usr/bin/env python3
"""WebDE smoke test: start a WebDE of its own and check the main paths.

Run it with `tests/smoke.sh` (inside `nix develop`). It never touches a
WebDE you're running: its own port, runtime, config and log folders, all in
a temporary folder that's removed afterwards (kept with --keep).

Checks, in order:
  login     links, the password (set, change, lock, unlock, wrong ones),
            the kiosk's lock, the hand-off between addresses
  session   the first session runs; an app opens and sends frames
  input     keys typed into a terminal reach it (it creates a file)
  sound     an app's sound reaches the page
  reconnect a new connection gets the window back, with its saved state
  locking   a device that locks loses its connection
  security  the cookie's __Host- name (the old one still works), the
            security headers
  settings  the layers: system defaults (a defaults file, environment),
            your changes (PATCH /api/config, Reset), deployment settings
            the system sets, the command line; migrating an old config.toml
  shell dir a second WebDE serving a shell from a folder (shell_dir), and
            refusing a folder that isn't one
  fuzz      mangled requests to everything reachable without a login
            (tests/fuzz_http.py; last, as they count as failed logins)

Standard library only. Exit status 0 when everything passed.
"""

import argparse
import base64
import http.client
import json
import os
import re
import shutil
import signal
import socket
import ssl
import struct
import subprocess
import sys
import tempfile
import time
import tomllib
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


def text_is(t):
    return lambda kind, m: kind == "text" and m.get("t") == t


# ---------------------------------------------------------------- checks

def check_login(w):
    status, body, _, _ = w.get("/api/me")
    check(status == 401 and body.get("error") == "login", "a browser without a login gets 401")
    code, out, err = w.cli("--login-link", "--device", "X")
    check(code != 0 and "password" in err, "device links need a password first")
    code, link, _ = w.cli("--login-link")
    check(code == 0, "webde --login-link works")
    main = w.login(link.replace("http:", "https:"))
    check(w.state(main) == "setup", "no password yet: setup")
    check(w.get("/api/sessions", cookie=main)[0] == 401, "nothing works before the password is set")
    check(w.post("/api/password", {"new": "short"}, cookie=main)[0] == 400, "a short password is refused")
    check(w.post("/api/password", {"new": PASSWORD}, cookie=main)[0] == 200, "setting the password")
    check(w.state(main) == "ok", "unlocked after setting it")

    remote = {"X-Forwarded-For": "10.9.8.7"}
    status, link, _, _ = w.post("/api/devices", {"name": "Phone"}, cookie=main)
    check(status == 200, "a device link")
    phone = w.login(link["urls"][0], headers=remote)
    check(w.state(phone, remote) == "ok", "a paired device is unlocked")
    status, link, _, _ = w.post("/api/devices", {"name": "Tablet"}, cookie=main)
    tablet = w.login(link["urls"][0], headers=remote)

    code, token, _ = w.cli("--kiosk-token")
    kiosk = w.login(f"/login?t={token}&to=kiosk")
    check(w.state(kiosk) == "locked", "the kiosk starts locked")
    for _ in range(3):
        w.post("/api/unlock", {"password": "wrong"}, cookie=kiosk)
    status, body, _, _ = w.post("/api/unlock", {"password": PASSWORD}, cookie=kiosk)
    check(status == 429 and body.get("retry_at"), "the kiosk waits after wrong passwords")

    status, body, _, _ = w.post("/api/password", {"current": "wrong", "new": NEW_PASSWORD}, cookie=main)
    check(status == 403 and body.get("left") == 4, "changing needs the current password")
    check(w.post("/api/password", {"current": PASSWORD, "new": NEW_PASSWORD}, cookie=main)[0] == 200, "changing the password")
    check(w.state(main) == "ok" and w.state(phone, remote) == "locked", "a change locks the other devices only")
    check(w.post("/api/unlock", {"password": NEW_PASSWORD}, cookie=phone, headers=remote)[0] == 200, "unlocking")
    for i in range(5):
        status, body, _, _ = w.post("/api/unlock", {"password": "wrong"}, cookie=tablet, headers=remote)
    check(body.get("unpaired") and w.state(tablet, remote) == "login", "5 wrong passwords unpair a device")

    # The hand-off to another address of this machine.
    status, body, _, _ = w.get("/api/me", host=f"localhost:{w.port}")
    check(f"https://127.0.0.1:{w.port}" in body.get("origins", []), "the login screen offers a hand-off")
    to = urllib.parse.quote(f"https://localhost:{w.port}", safe="")
    check(w.get(f"/handoff?to=https%3A%2F%2Fevil.example", cookie=main)[0] == 400, "hand-off only to this machine")
    status, _, _, location = w.request(
        "POST", "/handoff", f"to={to}", cookie=main, headers={"Content-Type": "application/x-www-form-urlencoded"}
    )
    check(status == 303 and location and location.startswith(f"https://localhost:{w.port}/login?t="), "the hand-off makes a link")
    there = w.login(location, host=f"localhost:{w.port}")
    check(w.get("/api/me", cookie=there, host=f"localhost:{w.port}")[1].get("state") == "ok", "logged in at the other address")
    return main, phone, remote


def check_security(w, main):
    name = main.split("=", 1)[0]
    check(name == f"__Host-webde_{w.port}", f"the cookie over HTTPS is __Host-webde_<port> (got {name})")
    old = main.replace("__Host-", "", 1)
    check(w.state(old) == "ok", "the cookie's old name still works")
    conn = http.client.HTTPSConnection("127.0.0.1", w.port, context=w.ctx, timeout=10)
    conn.request("GET", "/", headers={"Host": f"127.0.0.1:{w.port}"})
    r = conn.getresponse()
    r.read()
    conn.close()
    csp = r.getheader("Content-Security-Policy") or ""
    check("frame-ancestors 'none'" in csp and "default-src 'self'" in csp, f"the page has a Content-Security-Policy ({csp!r})")
    check(r.getheader("X-Content-Type-Options") == "nosniff", "nosniff")
    check(r.getheader("Referrer-Policy") == "same-origin", "Referrer-Policy: same-origin")
    check(r.getheader("Strict-Transport-Security") is None, "no HSTS with a self-signed certificate")


def check_settings(w, cookie):
    def config():
        status, info, _, _ = w.get("/api/config", cookie=cookie)
        check(status == 200, f"GET /api/config: {status}")
        return info

    def patch(body):
        status, out, _, _ = w.request("PATCH", "/api/config", body, cookie=cookie)
        return status, out

    def stored():
        try:
            with open(f"{w.tmp}/cfg/config.toml", "rb") as f:
                return tomllib.load(f)
        except FileNotFoundError:
            return {}

    info = config()
    src = info["sources"]
    check(src.get("ticket_hours") == "defaults", f"ticket_hours from the defaults file: {src.get('ticket_hours')}")
    check(src.get("listen") == "env" and "listen" in info["locked"], f"listen locked by the environment: {src.get('listen')}, {info['locked']}")
    check(src.get("stream.max_fps") == "builtin", f"stream.max_fps built in: {src.get('stream.max_fps')}")
    status, shell, _, _ = w.get("/api/shell", cookie=cookie)
    check(status == 200 and shell.get("defaults") == {"theme": {"mode": "light"}}, f"shell defaults: {status} {shell}")
    # Other shells have their own, by id.
    status, shell, _, _ = w.get("/api/shell/mine", cookie=cookie)
    check(status == 200 and shell.get("defaults") == {"dock": "left"}, f"another shell's defaults: {status} {shell}")
    status, _, _, _ = w.get("/api/shell/..", cookie=cookie)
    check(status in (400, 404), f"a bad shell id: {status}")
    status, _, _, _ = w.get("/api/shell/Mine", cookie=cookie)
    check(status == 400, f"a bad shell id: {status}")

    status, out = patch({"listen": "0.0.0.0:1"})
    check(status == 409, f"changing a locked setting: {status} {out}")
    status, out = patch({"nope": 1})
    check(status == 400, f"an unknown setting: {status} {out}")
    status, out = patch({"shell": {"theme": {"mode": "dark"}}})
    check(status == 400, f"a shell setting through /api/config: {status} {out}")

    status, out = patch({"stream": {"max_fps": 30}, "ticket_hours": 12})
    check(status == 200, f"PATCH /api/config: {status} {out}")
    check(out["effective"]["stream"]["max_fps"] == 30 and out["sources"].get("stream.max_fps") == "user", "a change takes effect")
    check(stored() == {"stream": {"max_fps": 30}}, f"config.toml holds only the change: {stored()}")
    status, out = patch({"stream": {"max_fps": None}})
    check(status == 200 and out["effective"]["stream"]["max_fps"] == 60, f"Reset: {status}")
    check(out["sources"].get("stream.max_fps") == "builtin" and stored() == {}, f"Reset empties config.toml: {stored()}")

    # The layers in order, without the server: --print-config with files of
    # its own.
    d = f"{w.tmp}/layers"
    os.makedirs(d)
    with open(f"{d}/defaults.toml", "w") as f:
        f.write('listen = "127.0.0.1:1"\n[keyboard]\nlayout = "de"\n[stream]\nquality = "balanced"\nmax_kbps = 100\n')
    with open(f"{d}/config.toml", "w") as f:
        f.write('listen = "127.0.0.1:2"\n[stream]\nquality = "low"\n')
    env = {"WEBDE_DEFAULTS": f"{d}/defaults.toml", "WEBDE_CONFIG": f"{d}/config.toml", "WEBDE__STREAM__MAX_FPS": "45", "WEBDE__STREAM__MAX_KBPS": "200"}
    code, out, err = w.cli("--print-config", "--max-fps", "50", "--set", "session.xwayland=false", env=env)
    check(code == 0, f"--print-config: {err}")
    c = tomllib.loads(out)
    check(c["keyboard"]["layout"] == "de", "the defaults file")
    check(c["stream"]["max_kbps"] == 200, "the environment over the defaults file")
    check(c["stream"]["quality"] == "low", "config.toml over the system defaults")
    check(c["stream"]["max_fps"] == 50 and c["session"]["xwayland"] is False, "the command line over the rest")
    check(c["listen"] == w.env["WEBDE_LISTEN"], f"a locked setting ignores config.toml: {c['listen']}")
    code, _, err = w.cli("--print-config", "--set", "shell.theme.mode=dark", env=env)
    check(code != 0 and "shell" in err, f"--set refuses shell settings: {code} {err}")
    code, _, err = w.cli("--print-config", "--set", "nope=1", env=env)
    check(code != 0 and "no such setting" in err, f"--set refuses unknown settings: {code} {err}")

    # An old config.toml (every setting) keeps only what differs from the
    # built-in defaults, and is backed up.
    old = f"{d}/old.toml"
    with open(old, "w") as f:
        f.write('# WebDE settings (also editable in the settings menu)\n[stream]\nquality = "auto"\nmax_fps = 60\n[keyboard]\nlayout = "fr"\n')
    code, _, err = w.cli("--print-config", env={"WEBDE_CONFIG": old})
    check(code == 0 and os.path.exists(f"{d}/old.toml.bak"), f"migrating: {code} {err}")
    with open(old, "rb") as f:
        migrated = tomllib.load(f)
    check(migrated == {"keyboard": {"layout": "fr"}}, f"the migrated config.toml keeps only the change: {migrated}")


def check_shell_dir(w):
    d = f"{w.tmp}/shell2"
    os.makedirs(f"{d}/shell/assets")
    with open(f"{d}/shell/index.html", "w") as f:
        f.write("<!doctype html><title>test shell</title>")
    with open(f"{d}/shell/assets/app-1.js", "w") as f:
        f.write("console.log(1)")
    with open(f"{d}/secret.txt", "w") as f:
        f.write("not served")
    other = WebDE(w.binary, d, free_port(), False)
    other.env["WEBDE_SHELL_DIR"] = f"{d}/shell"
    try:
        other.start()
        status, body, _, _ = other.get("/")
        check(status == 200 and "test shell" in str(body), f"the folder's index.html: {status} {body!r}"[:200])
        conn = http.client.HTTPSConnection("127.0.0.1", other.port, context=other.ctx, timeout=10)
        conn.request("GET", "/assets/app-1.js", headers={"Host": f"127.0.0.1:{other.port}"})
        r = conn.getresponse(); data = r.read(); conn.close()
        check(r.status == 200 and data == b"console.log(1)" and "javascript" in r.getheader("Content-Type", "") and "immutable" in r.getheader("Cache-Control", ""), f"a file of the folder: {r.status}")
        for bad in ("/../secret.txt", "/assets/../../secret.txt", "/%2e%2e/secret.txt"):
            status, body, _, _ = other.get(bad)
            check(status == 404, f"{bad}: {status}")
        status, info, _, _ = other.get("/api/ping")
        check(status == 200, f"the API next to it: {status}")
    finally:
        other.stop()
    # A folder that isn't a shell: WebDE says so and stops.
    bad = WebDE(w.binary, f"{d}/bad", free_port(), False)
    bad.env["WEBDE_SHELL_DIR"] = f"{d}/shell/assets"
    os.makedirs(f"{d}/bad/cfg", exist_ok=True)
    with open(f"{d}/bad/cfg/defaults.toml", "w") as f:
        f.write(DEFAULTS)
    r = subprocess.run([w.binary], env=bad.env, capture_output=True, text=True, timeout=30)
    check(r.returncode != 0 and "index.html" in r.stderr, f"a folder without index.html: {r.returncode} {r.stderr[-200:]}")


def check_fuzz(w):
    import fuzz_http
    problems = fuzz_http.run(w.port, 1500, seed=int(os.environ.get("WEBDE_FUZZ_SEED", "1")),
                             logs=[f"{w.tmp}/server.out", *[os.path.join(f"{w.tmp}/logs", f) for f in os.listdir(f"{w.tmp}/logs")]])
    check(not problems, "; ".join(problems[:3]))


def check_session(w, main):
    deadline = time.time() + 30
    sessions = []
    while time.time() < deadline:
        sessions = w.get("/api/sessions", cookie=main)[1].get("sessions", [])
        if sessions and sessions[0].get("state") == "running":
            break
        time.sleep(0.5)
    check(sessions and sessions[0].get("state") == "running", "the first session runs")
    return sessions[0]["id"]


def open_socket(w, cookie, sid):
    ws = Socket(w, cookie, f"/s/{sid}")
    check(ws.status == "101", f"the session socket opens ({ws.status})")
    ws.send({"t": "caps", "h264": False, "webp": False})
    ws.send({"t": "output", "w": 1280, "h": 800, "scale": 1})
    ws.send({"t": "visible", "on": True})
    hello = ws.wait(lambda k, m: k == "text" and m.get("t") == "hello", 15, "hello")[1]
    # The protocol version: the server's, the session's and the client
    # library's agree.
    ping = w.get("/api/ping")[1]
    with open(os.path.join(ROOT, "web/packages/client/src/protocol.ts")) as f:
        lib = int(re.search(r"export const PROTOCOL = (\d+);", f.read()).group(1))
    check(ping.get("protocol") == hello.get("protocol") == lib, f"protocol versions: server {ping.get('protocol')}, session {hello.get('protocol')}, library {lib}")
    return ws, hello


def check_app_and_input(w, ws):
    marker = os.path.join(w.tmp, "work")
    os.makedirs(marker, exist_ok=True)
    ws.send({"t": "spawn", "cmd": f"foot --working-directory={marker}"})
    top = ws.wait(text_is("new_toplevel"), 20, "the terminal's window")[1]
    wid = top["id"]
    ws.wait(lambda k, m: k == "bin" and m[0] == 7 and struct.unpack("<I", m[1:5])[0] == wid, 15, "a frame of the window")
    ws.send({"t": "position", "id": wid, "x": 100, "y": 100})
    ws.send({"t": "motion", "id": wid, "x": 50, "y": 50, "dx": 0, "dy": 0})
    ws.send({"t": "button", "button": 0x110, "pressed": True})
    ws.send({"t": "button", "button": 0x110, "pressed": False})
    ws.send({"t": "focus", "id": wid})
    time.sleep(1)
    for ch in "touch smoke\n":
        ws.send({"t": "key", "code": KEYS[ch], "pressed": True})
        ws.send({"t": "key", "code": KEYS[ch], "pressed": False})
    deadline = time.time() + 10
    while time.time() < deadline and not os.path.exists(os.path.join(marker, "smoke")):
        ws.recv(0.2)
    check(os.path.exists(os.path.join(marker, "smoke")), "typed keys reach the app")
    return wid


def check_sound(ws, hello):
    if not hello.get("audio"):
        raise Failed("the session has no sound (is PipeWire/PulseAudio running?)")
    ws.send({"t": "audio", "on": True})
    # Short, and never moved to another output when the session's sink
    # goes away (PipeWire would move it to the user's speakers). No
    # --volume: WirePlumber would remember it for every pacat.
    ws.send({"t": "spawn", "cmd": "head -c 1152000 /dev/urandom | timeout 8 pacat --rate=48000 --channels=2 --format=s16le "
                                  "--property=node.dont-reconnect=true"})
    # A page that doesn't decode Opus gets PCM.
    ws.wait(lambda k, m: k == "bin" and m[0] == 4 and any(m[1:200]), 15, "sound from an app")
    # One that does gets Opus, a new stream first, far smaller.
    ws.send({"t": "audio", "on": True, "opus": True})
    first = ws.wait(lambda k, m: k == "bin" and m[0] == 8, 5, "the sound as Opus")[1]
    check(first[1] == 1, "its first packet starts a stream")
    later = ws.wait(lambda k, m: k == "bin" and m[0] == 8 and m[1] == 0, 5, "more Opus")[1]
    check(len(later) < 1000, f"an Opus packet is small ({len(later)} bytes, PCM is 1921)")
    # Uncompressed in its settings: PCM again.
    ws.send({"t": "stream", "sound": "uncompressed"})
    ws.wait(lambda k, m: k == "bin" and m[0] == 4, 5, "uncompressed sound when asked for")
    ws.send({"t": "audio", "on": False})


def check_reconnect(w, main, sid, ws, wid):
    saved = {"x": 321, "y": 123, "z": 7, "max": False}
    ws.send({"t": "wm", "id": wid, "s": saved})
    time.sleep(0.5)
    ws.close()
    ws2, _ = open_socket(w, main, sid)
    top = ws2.wait(lambda k, m: k == "text" and m.get("t") == "new_toplevel" and m.get("id") == wid, 15, "the window again")[1]
    check((top.get("wm") or {}).get("x") == 321, "the window's saved state comes back")
    return ws2


def check_locking(w, ws, phone, remote, sid):
    """A device that locks loses its open connection."""
    pws, _ = open_socket(w, phone, sid)  # takes the session over from ws
    check(w.post("/api/password", {"current": NEW_PASSWORD, "new": PASSWORD}, cookie=w.main)[0] == 200, "changing the password again")
    deadline = time.time() + 5
    try:
        while time.time() < deadline:
            pws.recv(0.5)
        raise Failed("a locked device keeps its connection")
    except EOFError:
        pass
    pws.close()
    ws.close()


# ---------------------------------------------------------------- main

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--binary", default=os.path.join(ROOT, "target/release/webde"))
    ap.add_argument("--keep", action="store_true", help="keep the temporary folder (logs) afterwards")
    ap.add_argument("--no-gpu", action="store_true", help="run the session without the GPU")
    args = ap.parse_args()
    if not shutil.which("foot") or not shutil.which("pacat"):
        sys.exit("needs foot and pacat on PATH (run it inside `nix develop`)")
    tmp = tempfile.mkdtemp(prefix="webde-smoke-")
    w = WebDE(args.binary, tmp, free_port(), not args.no_gpu)
    results, sid, main_cookie, logins = [], None, None, None

    def step(name, fn, *a):
        t = time.time()
        try:
            out = fn(*a)
            results.append((name, True, f"{time.time() - t:.1f}s"))
            print(f"  ok    {name} ({time.time() - t:.1f}s)", flush=True)
            return out
        except (Failed, EOFError, OSError) as e:
            results.append((name, False, str(e) or type(e).__name__))
            print(f"  FAIL  {name}: {e or type(e).__name__}", flush=True)
            return None

    print(f"WebDE smoke test on port {w.port} ({tmp})", flush=True)
    try:
        step("start", w.start)
        logins = step("login", check_login, w)
        if logins:
            main_cookie, phone, remote = logins
            w.main = main_cookie
            step("security", check_security, w, main_cookie)
            step("settings", check_settings, w, main_cookie)
            step("shell dir", check_shell_dir, w)
            sid = step("session", check_session, w, main_cookie)
        if sid:
            opened = step("socket", open_socket, w, main_cookie, sid)
            if opened:
                ws, hello = opened
                wid = step("app + input", check_app_and_input, w, ws)
                step("sound", check_sound, ws, hello)
                if wid:
                    ws = step("reconnect", check_reconnect, w, main_cookie, sid, ws, wid) or ws
                step("locking", check_locking, w, ws, phone, remote, sid)
        if sid and main_cookie:
            w.post("/api/unlock", {"password": PASSWORD}, cookie=main_cookie)
            w.request("DELETE", f"/api/sessions/{sid}", cookie=main_cookie)
        if logins:
            step("fuzz", check_fuzz, w)
    finally:
        w.stop()
        failed = [r for r in results if not r[1]]
        if failed or args.keep:
            print(f"logs: {tmp}/logs, {tmp}/server.out")
        else:
            shutil.rmtree(tmp, ignore_errors=True)
    print(f"{len(results) - len(failed)} passed, {len(failed)} failed")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
