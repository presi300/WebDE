"""Connections that carry several requests, compressed answers, and answers the
browser has already (src/server/http.rs). Requests here are written out byte by
byte: what matters is where one ends and the next begins."""

import gzip
import json
import os
import socket

import pytest

from harness.pictures import png


class Line:
    """One connection to WebDE."""

    def __init__(self, webde):
        self.webde = webde
        self.socket = webde.tls.wrap_socket(socket.create_connection(("127.0.0.1", webde.port), timeout=5))
        self.rest = b""

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.socket.close()

    def send(self, method, path, *headers, body=b"", cookie=True):
        lines = [f"{method} {path} HTTP/1.1", f"Host: {self.webde.host}", *([f"Cookie: {self.webde.owner}"] if cookie else []), *headers]
        self.socket.sendall("\r\n".join([*lines, "", ""]).encode() + body)

    def answer(self):
        """The next answer: its status, headers (names in lower case) and body."""
        while b"\r\n\r\n" not in self.rest:
            self.more()
        head, self.rest = self.rest.split(b"\r\n\r\n", 1)
        first, *lines = head.decode().split("\r\n")
        headers = {name.lower(): value for name, value in (line.split(": ", 1) for line in lines)}
        length = int(headers.get("content-length", 0))
        while len(self.rest) < length:
            self.more()
        body, self.rest = self.rest[:length], self.rest[length:]
        return int(first.split()[1]), headers, body

    def more(self):
        chunk = self.socket.recv(65536)
        assert chunk, f"the connection closed after {self.rest!r}"
        self.rest += chunk

    def closed(self):
        """It closes, with nothing more said."""
        return not self.rest and self.socket.recv(1) == b""


@pytest.fixture
def line(webde):
    with Line(webde) as line:
        yield line


def ours(webde, body):
    return "X-WebDE: 1", f"Origin: https://{webde.host}", "Content-Type: application/json", f"Content-Length: {len(body)}"


def test_requests_follow_one_another(webde, line):
    for _ in range(3):
        line.send("GET", "/api/me")
        status, headers, body = line.answer()
        assert (status, headers["connection"], json.loads(body)["state"]) == (200, "keep-alive", "ok")
        line.send("POST", "/api/active", *ours(webde, b"{}"), body=b"{}")
        assert line.answer()[0] == 200
        line.send("GET", "/")
        assert b"<!DOCTYPE html>" in line.answer()[2]
        line.send("GET", "/no-such-file")
        assert line.answer()[0] == 404


def test_requests_sent_at_once_are_answered_in_order(line):
    line.send("GET", "/api/ping")
    line.send("GET", "/api/me")
    line.send("GET", "/api/ping")
    assert [b"protocol" in line.answer()[2] for _ in range(3)] == [True, False, True]


def test_each_request_is_checked_by_itself(line):
    """The login of one isn't the next one's."""
    line.send("GET", "/api/config")
    assert line.answer()[0] == 200
    line.send("GET", "/api/config", cookie=False)
    status, _, body = line.answer()
    assert (status, json.loads(body)["error"]) == (401, "login")
    line.send("GET", "/api/config")
    assert line.answer()[0] == 200


def test_a_refused_body_isnt_the_next_request(webde, line):
    """The server answers without reading the body, which holds a request."""
    hidden = f"GET /api/config HTTP/1.1\r\nHost: {webde.host}\r\nCookie: {webde.owner}\r\n\r\n".encode()
    line.send("POST", "/api/config", f"Content-Length: {len(hidden)}", body=hidden)  # (without our page's header)
    status, headers, _ = line.answer()
    assert (status, headers["connection"]) == (403, "close")
    assert line.closed()


@pytest.mark.parametrize("headers", [
    ("Transfer-Encoding: chunked",),
    ("Transfer-Encoding: chunked", "Content-Length: 4"),
    ("Content-Length: 0", "Content-Length: 40"),
    ("Content-Length : 40",),
    ("Content-Length: +0",),
    ("X-A: b\r\n Content-Length: 40",),
    ("X-A: b\nContent-Length: 40",),
])
def test_a_request_with_an_unclear_end_is_the_last(line, headers):
    """A proxy in front could see another end than WebDE does, and what's
    after it as someone else's request."""
    line.send("GET", "/api/ping", *headers)
    line.send("GET", "/api/me")
    assert line.answer()[1]["connection"] == "close"
    assert line.closed()


def test_browsers_can_ask_to_close(line):
    line.send("GET", "/api/ping", "Connection: close")
    assert line.answer()[1]["connection"] == "close"
    assert line.closed()


def test_text_is_compressed_for_those_who_take_it(webde, line):
    page = webde.get("/").body
    script = "/assets/" + (page if isinstance(page, str) else page.decode()).split('src="/assets/')[1].split('"')[0]
    line.send("GET", script)
    _, plain, whole = line.answer()
    line.send("GET", script, "Accept-Encoding: gzip, br")
    _, packed, small = line.answer()
    assert "content-encoding" not in plain and packed["content-encoding"] == "gzip"
    assert plain["vary"] == packed["vary"] == "Accept-Encoding"
    assert gzip.decompress(small) == whole and len(small) < len(whole) / 2
    line.send("GET", "/api/config", "Accept-Encoding: gzip", "X-WebDE: 1")
    _, headers, body = line.answer()
    assert headers["content-encoding"] == "gzip" and "effective" in json.loads(gzip.decompress(body))


def test_what_other_sites_could_ask_for_isnt_compressed(line):
    """The length of a compressed answer tells of what's in it."""
    line.send("GET", "/api/config", "Accept-Encoding: gzip")
    assert "content-encoding" not in line.answer()[1]


def test_what_the_browser_has_isnt_sent_again(line):
    line.send("GET", "/")
    _, headers, page = line.answer()
    line.send("GET", "/", f"If-None-Match: {headers['etag']}")
    status, again, body = line.answer()
    assert (status, body, again["etag"]) == (304, b"", headers["etag"])
    line.send("GET", "/", 'If-None-Match: W/"another"')
    assert line.answer()[::2] == (200, page)
    line.send("GET", "/api/me")
    assert "etag" not in line.answer()[1], "never kept"


def test_icons_come_as_big_as_they_are_shown(new_webde, tmp_path):
    folder = tmp_path / "icons" / "hicolor" / "512x512" / "apps"
    folder.mkdir(parents=True)
    # (Noise, as a plain picture is small at any size.)
    (folder / "webde-test-big.png").write_bytes(png(512, 512, noise=True))
    webde = new_webde(XDG_DATA_DIRS=f"{tmp_path}:{os.environ.get('XDG_DATA_DIRS', '/usr/share')}")
    webde.set_up()
    whole = webde.get("/api/icon/webde-test-big", cookie=webde.owner)
    assert whole.status == 200 and whole.headers["Content-Type"] == "image/png", whole
    small = webde.get("/api/icon/webde-test-big?size=48", cookie=webde.owner)
    assert small.headers["Content-Type"] == "image/webp" and len(small.raw) < len(whole.raw) / 10
    assert "stale-while-revalidate" in small.headers["Cache-Control"], "shown from the cache, and asked about after"
    for odd in ["0", "-1", "huge", "99999999999999999999"]:
        assert webde.get(f"/api/icon/webde-test-big?size={odd}", cookie=webde.owner).status == 200
