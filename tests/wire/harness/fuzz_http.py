"""Black-box fuzzing of everything a browser can reach without logging in.

Run by server/test_security.py, on a WebDE of its own (random login tokens
count as failed logins, which would hold up later ones), or by hand against a
running test WebDE: `python3 fuzz_http.py PORT [REQUESTS] [SEED]`.

Sends malformed and mangled requests, over HTTPS and plain HTTP, to
/login, /handoff, /api/pair, /api/auth/drop, /api/ping, the API without a
cookie, WebSocket upgrades, and the static files: odd methods, broken
heads, escapes that aren't, multi-byte text where bytes are expected,
lying Content-Lengths, forged cookies and origins, oversized heads. Then
checks that:
  - WebDE still answers, and never crashed (no panic in its log);
  - nothing without a login got a 2xx from the API (but ping) or a socket;
  - no response had a header with a line break in it.

Standard library only; the same seed sends the same requests.
"""

import random
import re
import socket
import ssl
import sys
import time
from concurrent.futures import ThreadPoolExecutor

PATHS = ["/login", "/handoff", "/api/pair", "/api/auth/drop", "/api/ping", "/api/me", "/api/sessions",
         "/api/unlock", "/api/password", "/api/devices", "/", "/index.html", "/net-worker.js", "/assets/x.js",
         "/s/abc", "/api/", "/api//", "/..", "/%2e%2e/etc/passwd", "/api/../api/me"]
METHODS = ["GET", "POST", "HEAD", "PUT", "DELETE", "PATCH", "OPTIONS", "CONNECT", "TRACE", "", "G\x00T", "POST POST"]
PARAMS = ["t", "to", "ticket", "r", "kiosk", "x", ""]
# Requests sent at once; WebDE is checked for life after each batch.
BATCH = 50
# How long a request's answer is waited for (some never come: heads that
# never end, bodies shorter than they said).
TIMEOUT = 0.3
# Not answers to a request without a login.
OPEN_API = {"/api/ping", "/api/pair", "/api/auth/drop"}


def junk(rng, n=None):
    """A string of the awkward kind: escapes, multi-byte text, controls."""
    pieces = ["%", "%%", "%a", "%zz", "%41", "%c3%a9", "%ff", "é", "€", "𝄞", "\x00", "\t", "+", "&", "=", "?", "#", "/",
              "\\", "\"", "<script>", "'", ";", ",", " ", "..", "https://", "http://evil.example", "@", ":", "[::1]",
              "a" * rng.randint(1, 50), str(rng.randint(-10, 10**12)), "kiosk"]
    return "".join(rng.choice(pieces) for _ in range(n if n is not None else rng.randint(0, 12)))


def query(rng):
    parts = []
    for _ in range(rng.randint(0, 5)):
        k = rng.choice(PARAMS) if rng.random() < 0.8 else junk(rng, 2)
        parts.append(k if rng.random() < 0.1 else f"{k}={junk(rng)}")
    return "&".join(parts)


def head_lines(rng, host):
    hosts = [host, "127.0.0.1", "localhost", "[::1]", "evil.example", "", junk(rng, 3), host + ":99999", "a" * 300]
    lines = []
    if rng.random() < 0.9:
        lines.append(f"Host: {rng.choice(hosts)}")
    extra = [
        lambda: f"Origin: {rng.choice(['https://' + host, 'http://' + host, 'null', 'https://evil.example', junk(rng)])}",
        lambda: "X-WebDE: 1",
        lambda: f"Cookie: {rng.choice(['webde_1', '__Host-webde_1', 'webde_' + junk(rng, 1)])}={junk(rng)}" + ("; a=b" * rng.randint(0, 3)),
        lambda: f"Content-Length: {rng.choice(['0', '5', '-1', '99999999999', 'abc', '', str(rng.randint(0, 2000))])}",
        lambda: f"Content-Type: {rng.choice(['application/json', 'application/x-www-form-urlencoded', junk(rng)])}",
        lambda: f"{rng.choice(['X-Forwarded-For', 'X-Forwarded-Proto', 'Forwarded', 'Via'])}: {junk(rng)}",
        lambda: "Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
        lambda: f"{junk(rng, 2)}: {junk(rng)}",
        lambda: junk(rng, 3),  # no colon
        lambda: f"X-Long: {'x' * rng.choice([10, 1000, 8000])}",
    ]
    for _ in range(rng.randint(0, 6)):
        lines.append(rng.choice(extra)())
    return lines


def body(rng):
    kinds = [
        lambda: b"",
        lambda: b'{"code":"' + junk(rng).encode() + b'","url":"' + junk(rng).encode() + b'"}',
        lambda: b'{"ticket":' + rng.choice([b'null', b'1', b'"' + junk(rng).encode() + b'"', b'[]', b'{}']) + b"}",
        lambda: ("to=" + junk(rng)).encode(),
        lambda: bytes(rng.randrange(256) for _ in range(rng.randint(1, 300))),
        lambda: b"{" * rng.randint(1, 2000),
    ]
    return rng.choice(kinds)()


def request(rng, host):
    """One request's bytes."""
    if rng.random() < 0.05:
        return bytes(rng.randrange(256) for _ in range(rng.randint(1, 600)))  # not HTTP at all
    path = rng.choice(PATHS)
    if rng.random() < 0.3:
        path += junk(rng, 2)
    q = query(rng)
    target = path + ("?" + q if q or rng.random() < 0.1 else "")
    version = rng.choice(["HTTP/1.1"] * 8 + ["HTTP/1.0", "HTTP/9", "", "HTTP/1.1 extra"])
    first = f"{rng.choice(METHODS)} {target} {version}".strip()
    lines = [first] + head_lines(rng, host)
    sep = rng.choice(["\r\n"] * 9 + ["\n"])
    head = sep.join(lines)
    end = rng.choice(["\r\n\r\n"] * 48 + ["", "\r\n"])  # a few never end
    raw = (head + end).encode("utf-8", "surrogateescape")
    if rng.random() < 0.02:
        raw = raw[:-4] + b"X-Pad: " + b"p" * 20000 + b"\r\n\r\n"  # over the head limit
    return raw + body(rng)


def send(port, raw, tls, ctx, timeout):
    s = socket.create_connection(("127.0.0.1", port), timeout=timeout)
    try:
        if tls:
            s = ctx.wrap_socket(s)
        s.sendall(raw)
        data = b""
        while True:
            try:
                chunk = s.recv(65536)
            except (socket.timeout, ssl.SSLError, ConnectionResetError):
                break
            if not chunk:
                break
            data += chunk
            # (Whole, and the connection waits for another request.)
            head, _, body = data.partition(b"\r\n\r\n")
            length = re.search(rb"\r\nContent-Length: (\d+)", head)
            if b"\r\nConnection: keep-alive" in head and length and len(body) >= int(length[1]):
                break
        return data
    finally:
        s.close()


def ping(port, ctx):
    r = send(port, f"GET /api/ping HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n".encode(), True, ctx, 10)
    return r.startswith(b"HTTP/1.1 200")


def check(i, raw, resp):
    """What's wrong with this answer, if anything."""
    head = resp.split(b"\r\n\r\n", 1)[0]
    parts = head.split(b"\r\n", 1)[0].split()
    status = int(parts[1]) if len(parts) > 1 and parts[1].isdigit() else 0
    first = raw.split(b"\r\n", 1)[0].split(b" ")
    path = first[1].split(b"?")[0].decode(errors="replace") if len(first) > 1 else ""
    out = []
    if path.startswith("/api/") and path not in OPEN_API and 200 <= status < 300:
        out.append(f"request {i}: {path} answered {status} without a login: {raw[:200]!r}")
    if status == 101:
        out.append(f"request {i}: a WebSocket without a login: {raw[:200]!r}")
    for line in head.split(b"\r\n")[1:]:
        if b"\n" in line or b"\r" in line:
            out.append(f"request {i}: a header with a line break: {line[:100]!r}")
    return out


def run(port, n=1500, seed=1, logs=(), parallel=BATCH):
    """Fuzz the WebDE on `port`. Returns a list of problems (empty: fine)."""
    rng = random.Random(seed)
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    host = f"127.0.0.1:{port}"
    # All requests first, so a seed always means the same ones.
    reqs = [(i, request(rng, host), rng.random() < 0.5) for i in range(n)]

    def one(job):
        i, raw, tls = job
        try:
            return check(i, raw, send(port, raw, tls, ctx, timeout=TIMEOUT))
        except (OSError, ssl.SSLError):
            return []  # refused or reset: fine

    problems = []
    with ThreadPoolExecutor(parallel) as pool:
        for start in range(0, n, BATCH):
            batch = reqs[start:start + BATCH]
            for found in pool.map(one, batch):
                problems += found
            if not ping(port, ctx):
                problems.append(f"no answer after requests {start}-{start + len(batch) - 1}")
                break
    time.sleep(0.5)
    for log in logs:
        try:
            with open(log, errors="replace") as f:
                problems += [f"panic in {log}: {l.strip()}" for l in f if "panicked" in l or "panic in thread" in l][:5]
        except OSError:
            pass
    return problems


if __name__ == "__main__":
    port = int(sys.argv[1])
    found = run(port, int(sys.argv[2]) if len(sys.argv) > 2 else 1500, int(sys.argv[3]) if len(sys.argv) > 3 else 1)
    for p in found:
        print(p)
    sys.exit(1 if found else 0)
