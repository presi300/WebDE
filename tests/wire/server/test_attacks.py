"""What WebDE must refuse, tried as someone would who shouldn't get in:

  a stranger on the network, with no login;
  someone holding a paired device that has locked;
  another website open in a browser that's logged in;
  someone with a copy of a browser's cookie;
  another user of the same machine.

test_security.py has the page's headers and the fuzzing; the docs' "Protections"
(docs/guide/logging-in.md) say what each of these keeps out.
"""

import json
import os
import re
import socket
import stat
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor

import pytest

from harness import ROOT
from harness.server import PASSWORD
from harness.wait import Failed
from harness.websocket import WebSocket
from test_login import NEW_PASSWORD, REMOTE, change_password, pair, unlock

DAY = 86400
# Asked without a login, or answered to a login service (by its signature).
OPEN = {"/api/ping", "/api/pair", "/api/auth/drop"}
# What a locked device may ask: to unlock, and for the login screen's look.
WHILE_LOCKED = {"/api/me", "/api/unlock", "/api/password", "/api/login-screen", "/api/wallpaper"}


def endpoints():
    """Every API endpoint in the docs, as (method, path), with something in
    place of each <part>. (One missing there isn't tested: the docs list them all.)"""
    with open(f"{ROOT}/docs/reference/http-api.md") as f:
        text = f.read()
    found = set()
    for methods, path in re.findall(r"`((?:[A-Z]+\\?\|?)+) (/api/[^`\s{]*)", text):
        path = re.sub(r"<[^>]*>", "x", path.split("?")[0].split("[")[0])
        for method in re.findall("[A-Z]+", methods):
            found.add((method, path.rstrip("/")))
    assert len(found) > 50, f"the docs' list of endpoints isn't read right: {len(found)} found"
    return sorted(found)


def raw(webde, request, timeout=5, source=None):
    """Send exactly these bytes; what comes back until it closes, or until the
    answer is whole and the connection waits for another request."""
    s = socket.create_connection(("127.0.0.1", webde.port), timeout=timeout, source_address=(source, 0) if source else None)
    with webde.tls.wrap_socket(s) as s:
        s.sendall(request)
        answer = b""
        try:
            while chunk := s.recv(65536):
                answer += chunk
                head, _, body = answer.partition(b"\r\n\r\n")
                length = re.search(rb"\r\nContent-Length: (\d+)", head)
                if b"\r\nConnection: keep-alive" in head and length and len(body) >= int(length[1]):
                    break
        except (TimeoutError, ConnectionResetError):
            pass
        return answer


def status(answer):
    return int(answer.split(b" ")[1]) if answer else 0


# -- a stranger, with no login

def test_no_endpoint_answers_a_stranger(webde):
    forged = {"cookie": f"__Host-webde_{webde.port}={'0' * 64}"}
    for method, path in endpoints():
        if path in OPEN:
            continue
        for options in ({}, forged):
            reply = webde.request(method, path, {} if method != "GET" else None, headers=REMOTE, **options)
            assert (reply.status, reply.body.get("error")) == (401, "login"), (method, path, options, reply)


def test_no_socket_opens_for_a_stranger(webde, session):
    for path in ["/", f"/s/{session.id}", "/share", "/chat", "/.webde-control", "/.webde-ask"]:
        with pytest.raises(Failed, match="40[134]"):
            WebSocket(webde.port, path, "a=b", webde.tls)


def test_the_shells_files_are_all_that_is_served(webde):
    for path in ["/../../../../etc/passwd", "/assets/../../etc/passwd", "/%2e%2e/%2e%2e/etc/passwd", "//etc/passwd", "/assets/%2e%2e/x", "/..%2fetc/passwd"]:
        answer = raw(webde, f"GET {path} HTTP/1.1\r\nHost: {webde.host}\r\n\r\n".encode())
        assert status(answer) in (400, 404) and b"root:" not in answer, path


def test_another_sites_name_for_this_machine_is_refused(webde):
    """DNS rebinding: a website that has its own name lead to 127.0.0.1."""
    assert webde.get("/", host="evil.example").status == 403
    assert webde.get("/api/me", host="evil.example", cookie=webde.owner).status == 403


def test_a_server_login_is_worth_nothing_elsewhere(webde):
    """The link and the cookie of a browser on the server, through a proxy."""
    for header in ["X-Forwarded-For", "Forwarded", "X-Real-IP", "CF-Connecting-IP", "Via"]:
        assert webde.login_state(webde.owner, headers={header: "10.9.8.7"}) == "login", header
    link = webde.login_link().split("/login")[1]
    assert webde.get(f"/login{link}", headers=REMOTE).status == 403


def test_one_strangers_wrong_logins_dont_keep_others_out(own_webde):
    """Wrong links are held to some a minute, for whoever sends them."""
    bad = f"GET /login?t={'0' * 64} HTTP/1.1\r\nHost: {own_webde.host}\r\nX-Forwarded-For: 10.9.8.7\r\n\r\n".encode()
    for _ in range(40):
        answer = raw(own_webde, bad, source="127.0.0.2")
    assert b"Too many failed logins" in answer, "the stranger is held up"
    assert own_webde.log_in(own_webde.login_link()), "a browser on the server isn't"
    assert pair(own_webde, "Phone"), "nor is a device at another address"


def test_a_stranger_cant_hold_a_request_open(webde):
    """A body has to be small, and to come, where no login is needed."""
    head = f"Host: {webde.host}\r\nOrigin: https://{webde.host}\r\n"
    for path in ["/handoff", "/api/pair", "/api/auth/drop"]:
        started = time.time()
        answer = raw(webde, f"POST {path} HTTP/1.1\r\n{head}Content-Length: 4000000\r\n\r\n".encode(), timeout=8)
        assert status(answer) == 413 and time.time() - started < 5, (path, answer[:80])


def test_what_isnt_a_path_is_refused(webde, session):
    """A request for a whole address (as sent to proxies), which the server
    and the session could read differently: the server's own way in to a
    session isn't for pages."""
    upgrade = ("Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\n"
               "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n")
    for target in ["http://x/.webde-control", "/.webde-ask", "http://x/.webde-ask", "/.webde-ask?a", "/.webde-control", "/.webde-control?a", "//.webde-control", "x", "*", "/other"]:
        answer = raw(webde, f"GET {target} HTTP/1.1\r\nHost: {webde.host}\r\nCookie: {webde.owner}\r\n{upgrade}\r\n".encode(), timeout=2)
        assert status(answer) in (400, 404), (target, answer[:80])


# -- a locked device

def test_a_locked_device_gets_nothing_else(own_webde):
    phone = pair(own_webde, "Phone")
    session = own_webde.new_session()
    change_password(own_webde, PASSWORD, NEW_PASSWORD)  # which locks it
    for method, path in endpoints():
        if path in OPEN | WHILE_LOCKED:
            continue
        reply = own_webde.request(method, path, {} if method != "GET" else None, cookie=phone, headers=REMOTE)
        assert (reply.status, reply.body.get("error")) == (401, "locked"), (method, path, reply)
    with pytest.raises(Failed, match="401"):
        session.connect(cookie=phone)
    reply = own_webde.post("/api/password", {"new": "one of my own"}, cookie=phone, headers=REMOTE)
    assert reply.status == 401, "nor can it set another password"


@pytest.mark.parametrize("kiosk", [False, True])
def test_guessing_the_password_all_at_once(own_webde, kiosk):
    """The limit on wrong passwords counts those sent at the same moment."""
    if kiosk:
        token = own_webde.command("--kiosk-token").stdout.strip()
        cookie, options = own_webde.log_in(f"/login?t={token}&to=kiosk"), {}
    else:
        cookie, options = pair(own_webde, "Phone"), {"headers": REMOTE}
        change_password(own_webde, PASSWORD, NEW_PASSWORD)  # which locks it
    with ThreadPoolExecutor(40) as pool:
        replies = list(pool.map(lambda n: unlock(own_webde, cookie, f"guess {n}", **options), range(40)))
    tried = [r for r in replies if r.status == 403 and str(r.body.get("error")).startswith("Wrong password")]
    assert 1 <= len(tried) <= 5, f"{len(tried)} passwords were tried"


# -- another website

def test_other_websites_cant_change_anything(own_webde):
    """Even where the browser sends the cookie along (a page at another port
    of the same machine): nothing without our header and our origin."""
    webde = own_webde
    evil = [
        {"Origin": "https://evil.example"},
        {"Origin": f"https://127.0.0.1:{webde.port + 1}"},
        {"Origin": "null"},
        {"X-WebDE": None},
        {"X-WebDE": None, "Origin": None, "Content-Type": "text/plain"},
    ]
    for method, path in endpoints():
        if path in OPEN or method == "GET" and not path.startswith("/api/auth"):
            continue
        for change in evil:
            headers = {"Host": webde.host, "Cookie": webde.owner, "Origin": f"https://{webde.host}", "X-WebDE": "1", "Content-Length": "2"} | change
            lines = "".join(f"{k}: {v}\r\n" for k, v in headers.items() if v is not None)
            answer = raw(webde, f"{method} {path} HTTP/1.1\r\n{lines}\r\n{{}}".encode())
            assert status(answer) == 403, (method, path, change, answer[:80])


def test_other_websites_cant_read_the_password_prompts(webde):
    for path in ["/api/auth/wait/0", "/api//auth/wait/0"]:
        reply = webde.get(path, cookie=webde.owner, headers={"Origin": "https://evil.example"})
        assert reply.status in (403, 404), (path, reply)


def test_other_websites_cant_open_a_session(webde, session):
    for path in ["/", f"/s/{session.id}", "/share", "/chat"]:
        for origin in ["https://evil.example", f"https://127.0.0.1:{webde.port + 1}", "null"]:
            answer = raw(webde, (
                f"GET {path} HTTP/1.1\r\nHost: {webde.host}\r\nOrigin: {origin}\r\nCookie: {webde.owner}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n").encode())
            assert status(answer) == 403, (path, origin)


def test_other_websites_cant_show_what_is_here(webde):
    """No answer may be read, framed or drawn by another site."""
    for path in ["/", "/api/me", "/api/icon/none", "/api/ping", "/login?t=x", "/nothing"]:
        headers = webde.get(path, cookie=webde.owner).headers
        assert headers["Access-Control-Allow-Origin"] is None, path
        assert headers["Cross-Origin-Resource-Policy"] == "same-origin", path
        assert headers["X-Frame-Options"] == "DENY" and headers["X-Content-Type-Options"] == "nosniff", path
        assert "unsafe-eval" not in headers["Content-Security-Policy"], path


def test_the_cookie_is_kept_from_scripts_and_other_sites(own_webde):
    link = own_webde.login_link().split("/login")[1]
    cookie = own_webde.get(f"/login{link}").headers["Set-Cookie"]
    assert {"HttpOnly", "Secure", "SameSite=Strict", "Path=/"} <= set(cookie.split("; ")) and "Domain" not in cookie


def test_a_login_link_leads_nowhere_else(own_webde):
    link = own_webde.login_link().split("/login")[1]
    for to in ["https://evil.example", "//evil.example", "/%0d%0aSet-Cookie:a=b"]:
        reply = own_webde.get(f"/login{link}&to={to}")
        assert reply.headers["Location"] in ("/", None), to


# -- someone with a copy of a cookie

def devices(webde, change=None):
    """The logins on disk, changed (with the server stopped)."""
    path = f"{webde.folder}/config/devices.json"
    webde.stop()
    with open(path) as f:
        saved = json.load(f)
    if change:
        for device in saved:
            change(device)
        with open(path, "w") as f:
            json.dump(saved, f)
    webde.start()
    return saved


def renewed(webde, cookie, path="/api/me", **options):
    """The new cookie an answer brings, if it does."""
    reply = webde.get(path, cookie=cookie, **options)
    assert reply.status == 200, reply
    new = reply.headers["Set-Cookie"]
    return new and new.split(";")[0]


def a_day_later(device):
    device["issued"] -= DAY + 1


def test_a_cookie_is_renewed_each_day(own_webde):
    webde, first = own_webde, own_webde.owner
    assert renewed(webde, first) is None, "not one made just now"
    devices(webde, a_day_later)
    # Tabs asking at the same time get the same one.
    with ThreadPoolExecutor(8) as pool:
        given = set(pool.map(lambda _: renewed(webde, first, "/api/sessions"), range(8)))
    assert len(given) == 1 and given != {first, None}, given
    second = given.pop()
    assert second.split("=")[0] == first.split("=")[0]

    # An answer that was lost: the old one goes on working, for the same new one.
    devices(webde)
    assert renewed(webde, first) == second
    assert webde.login_state(second) == "ok"
    assert renewed(webde, second) is None
    # What was on its way when it changed still gets in, and is told again.
    assert renewed(webde, first) == second
    devices(webde)
    assert webde.login_state(second) == "ok", "it's kept through a restart"


def test_an_old_copy_of_a_cookie_ends_the_login(own_webde):
    webde, first = own_webde, own_webde.owner
    devices(webde, a_day_later)
    second = renewed(webde, first)
    assert webde.login_state(second) == "ok"

    def an_hour_later(device):
        device["old_until"] = 1
    devices(webde, an_hour_later)
    assert webde.login_state(second) == "ok"
    assert webde.login_state(first) == "login", "a copy from before is refused"
    # Whoever has the newer one may be the thief: both log in again.
    assert webde.login_state(second) == "login"
    assert "used an old cookie" in webde.output()


def test_a_cookie_from_before_renewals(own_webde):
    """Logins saved by an older WebDE go on, and get a new cookie."""
    def older(device):
        for key in ("issued", "next", "salt", "old", "old_salt", "old_until"):
            device.pop(key, None)
    devices(own_webde, older)
    new = renewed(own_webde, own_webde.owner)
    assert new and own_webde.login_state(new) == "ok"


def test_a_copy_of_a_cookie_is_kept_in_step_by_name(own_webde):
    """Over plain HTTP on the server the cookie has another name; it's
    renewed under the one the browser sent."""
    plain = own_webde.owner.removeprefix("__Host-")
    devices(own_webde, a_day_later)
    reply = own_webde.get("/api/me", cookie=plain)
    assert reply.headers["Set-Cookie"].startswith(f"webde_{own_webde.port}=")
    assert "Secure" not in reply.headers["Set-Cookie"], "or http://localhost wouldn't get it"


# -- another user of the machine

def mode(path):
    return stat.S_IMODE(os.stat(path).st_mode)


def test_other_users_cant_read_what_is_kept(new_webde):
    webde = new_webde()
    # From before, or made by hand with too much allowed.
    webde.set_up()
    webde.stop()
    os.chmod(f"{webde.folder}/run", 0o755)
    webde.start()
    assert webde.request("PATCH", "/api/config", {"stream": {"max_fps": 30}}, cookie=webde.owner).status == 200
    webde.new_session()
    pair(webde, "Phone")
    config = f"{webde.folder}/config"
    for path in [f"{config}/config.toml", f"{config}/devices.json", f"{config}/password.json", f"{config}/auth.json", f"{config}/tls/key.pem"]:
        assert mode(path) == 0o600, path
    for path in [f"{webde.folder}/run", f"{webde.folder}/run/links", f"{webde.folder}/logs"]:
        assert mode(path) == 0o700, path


def test_no_secret_is_written_down(new_webde):
    """Not the cookies, links or password, in the logs or anywhere else, and
    not in the environment of sessions or the apps in them."""
    webde = new_webde(WEBDE_PASSWORD=PASSWORD)
    link = webde.login_link()
    webde.owner = webde.log_in(link)
    webde.post("/api/unlock", {"password": PASSWORD}, cookie=webde.owner)
    phone = pair(webde, "Phone")
    unlock(webde, phone, "wrong-pass-phrase", headers=REMOTE)
    session = webde.new_session()
    page = session.connect()
    secrets = [webde.owner.split("=")[1], phone.split("=")[1], link.split("t=")[1], PASSWORD, "wrong-pass-phrase"]
    for folder, _, files in os.walk(webde.folder):
        for name in files:
            path = os.path.join(folder, name)
            if stat.S_ISREG(os.lstat(path).st_mode):
                with open(path, "rb") as f:
                    kept = f.read()
                assert not [s for s in secrets if s.encode() in kept], path
    for pid in webde.processes():
        if pid == webde.process.pid:  # (what it was started with is the test's)
            continue
        try:
            with open(f"/proc/{pid}/environ", "rb") as f:
                environment = f.read()
        except OSError:  # ended meanwhile
            continue
        assert PASSWORD.encode() not in environment, pid
    page.close()


def test_a_password_hash_isnt_given_to_sessions(own_webde):
    hashed = subprocess.run([own_webde.binary, "--hash-password"], env=own_webde.env, input=PASSWORD + "\n", capture_output=True, text=True, timeout=60).stdout.strip()
    assert hashed.startswith("$argon2id$")
    own_webde.stop()
    own_webde.env["WEBDE_PASSWORD_HASH"] = hashed
    own_webde.start()
    assert unlock(own_webde, own_webde.owner, PASSWORD).status == 200
    session = own_webde.new_session()
    with open(f"/proc/{session.pid()}/environ", "rb") as f:
        settings = next(v for v in f.read().split(b"\0") if v.startswith(b"WEBDE_SESSION_CONFIG="))
    assert b"$argon2id$" not in settings


def test_a_runtime_folder_that_isnt_ours_is_refused(new_webde, tmp_path):
    """Without a runtime folder of the login's it's one in /tmp, which
    someone else could have made first: they could log themselves in."""
    webde = new_webde()
    # (Root's, by itself and by a link of ours.)
    os.symlink("/", tmp_path / "link")
    for folder in ["/", str(tmp_path / "link")]:
        refused = webde.command("--login-link", env={"WEBDE_RUNTIME_DIR": folder})
        assert refused.returncode != 0 and "belongs to another user" in refused.stderr, refused
    # Ours, but open to others: closed.
    mine = tmp_path / "mine"
    mine.mkdir(mode=0o755)
    assert webde.command("--login-link", env={"WEBDE_RUNTIME_DIR": str(mine)}).returncode == 0
    assert mode(mine) == 0o700
