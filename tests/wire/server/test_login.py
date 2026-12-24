"""Logging in: links, the password, devices, and what's refused without them."""

import time
import urllib.parse

import pytest

from harness.pictures import png
from harness.server import PASSWORD
from harness.wait import until

NEW_PASSWORD = "wire test pass 2"
# As if asked from another computer, through a proxy.
REMOTE = {"X-Forwarded-For": "10.9.8.7"}


def pair(webde, name):
    """Add a device, as "Add a device" in the settings does; its cookie."""
    reply = webde.post("/api/devices", {"name": name}, cookie=webde.owner)
    assert reply.status == 200, f"a link for {name}: {reply}"
    return webde.log_in(reply.body["urls"][0], headers=REMOTE)


def change_password(webde, current, new):
    return webde.post("/api/password", {"current": current, "new": new}, cookie=webde.owner)


def unlock(webde, cookie, password, **options):
    return webde.post("/api/unlock", {"password": password}, cookie=cookie, **options)


def test_a_device_logs_in_with_the_code_typed(webde):
    """The link's code, typed on the login page as people do: lower case,
    with spaces; once."""
    reply = webde.post("/api/devices", {"name": "Typed"}, cookie=webde.owner)
    assert reply.status == 200, reply
    code = reply.body["code"]
    assert len(code) == 14 and code[4] == code[9] == "-", code
    assert code.replace("-", "") in reply.body["urls"][0], "the link and the code are one login"
    typed = urllib.parse.quote(code.lower().replace("-", " "))
    cookie = webde.log_in(f"/login?t={typed}", headers=REMOTE)
    assert webde.login_state(cookie, headers=REMOTE) == "ok"
    again = webde.get(f"/login?t={typed}", headers=REMOTE)
    assert again.status == 403 and "already been used" in again.body, "once"


def test_first_start(fresh_webde):
    webde = fresh_webde
    reply = webde.get("/api/me")
    assert (reply.status, reply.body.get("error")) == (401, "login"), "a browser without a login is told to log in"
    refused = webde.command("--login-link", "--device", "X")
    assert refused.returncode != 0 and "password" in refused.stderr, "links for devices need a password first"

    cookie = webde.log_in(webde.login_link())
    assert webde.login_state(cookie) == "setup", "logged in, but there's no password yet"
    assert webde.get("/api/sessions", cookie=cookie).status == 401, "nothing works before it's set"
    assert webde.post("/api/password", {"new": "short"}, cookie=cookie).status == 400, "a short one is refused"
    assert webde.post("/api/password", {"new": PASSWORD}, cookie=cookie).status == 200
    assert webde.login_state(cookie) == "ok", "setting it unlocks"


def test_no_session_starts_by_itself(fresh_webde):
    """Which one to show, and whether to start one, is chosen in the page."""
    fresh_webde.set_up()
    time.sleep(2)
    assert fresh_webde.sessions() == []


def test_each_start_of_the_server_says_so(own_webde):
    """So a tab can tell the server started again since it chose its
    sessions."""
    first = own_webde.get("/api/sessions", cookie=own_webde.owner).body["server_start"]
    assert own_webde.get("/api/sessions", cookie=own_webde.owner).body["server_start"] == first
    own_webde.stop()
    own_webde.start()
    assert own_webde.get("/api/sessions", cookie=own_webde.owner).body["server_start"] not in ("", first)


def test_changing_the_password_locks_other_devices(own_webde):
    webde = own_webde
    phone = pair(webde, "Phone")
    assert webde.login_state(phone, headers=REMOTE) == "ok", "a device just added is unlocked"

    reply = change_password(webde, "wrong", NEW_PASSWORD)
    assert (reply.status, reply.body.get("left")) == (403, 4), "changing it needs the current one"
    assert change_password(webde, PASSWORD, NEW_PASSWORD).status == 200
    assert webde.login_state(webde.owner) == "ok", "the one that changed it stays unlocked"
    assert webde.login_state(phone, headers=REMOTE) == "locked"
    assert unlock(webde, phone, NEW_PASSWORD, headers=REMOTE).status == 200
    assert webde.login_state(phone, headers=REMOTE) == "ok"


def test_wrong_passwords_unpair_a_device(own_webde):
    tablet = pair(own_webde, "Tablet")
    change_password(own_webde, PASSWORD, NEW_PASSWORD)  # which locks it
    for _ in range(5):
        reply = unlock(own_webde, tablet, "wrong", headers=REMOTE)
    assert reply.body.get("unpaired"), f"the fifth wrong one: {reply}"
    assert own_webde.login_state(tablet, headers=REMOTE) == "login"


def test_kiosk_starts_locked_and_waits_after_wrong_passwords(own_webde):
    token = own_webde.command("--kiosk-token").stdout.strip()
    kiosk = own_webde.log_in(f"/login?t={token}&to=kiosk")
    assert own_webde.login_state(kiosk) == "locked"
    for _ in range(3):
        unlock(own_webde, kiosk, "wrong")
    reply = unlock(own_webde, kiosk, PASSWORD)
    assert reply.status == 429 and reply.body.get("retry_at"), f"even the right one has to wait: {reply}"


def test_a_locked_device_loses_its_connection(own_webde):
    phone = pair(own_webde, "Phone")
    page = own_webde.new_session().connect(cookie=phone)
    assert change_password(own_webde, PASSWORD, NEW_PASSWORD).status == 200
    with pytest.raises(EOFError):
        page.pump(5)


def test_handing_the_login_to_another_address(webde):
    """The login screen at one address of the server can take over the login
    from another one."""
    here, there = webde.host, f"localhost:{webde.port}"
    reply = webde.get("/api/me", host=there)
    assert f"https://{here}" in reply.body.get("origins", []), f"the login screen offers the other address: {reply}"

    evil = webde.get("/handoff?to=https%3A%2F%2Fevil.example", cookie=webde.owner)
    assert evil.status == 400, "only to an address of the same server"

    form = {"Content-Type": "application/x-www-form-urlencoded"}
    to = urllib.parse.quote(f"https://{there}", safe="")
    reply = webde.post("/handoff", f"to={to}", cookie=webde.owner, headers=form)
    link = reply.headers["Location"]
    assert reply.status == 303 and link.startswith(f"https://{there}/login?t="), f"a link to the other address: {link}"
    cookie = webde.log_in(link, host=there)
    assert webde.login_state(cookie, host=there) == "ok"


def test_a_locked_device_gets_the_login_screens_look_and_no_more(own_webde, tmp_path):
    webde = own_webde
    svg = "<svg xmlns='http://www.w3.org/2000/svg' width='16' height='9'/>"
    mine, other = tmp_path / "my picture.svg", tmp_path / "other.svg"
    mine.write_text(svg)
    other.write_text(svg)

    def url(path):
        return f"/api/wallpaper?path={urllib.parse.quote(str(path), safe='')}"

    def save(settings):
        assert webde.request("PUT", "/api/shell", settings, cookie=webde.owner).status == 200

    settings = {
        "theme": {"wallpaper": url(mine), "wallpapers": [{"name": "Private", "value": url(other)}], "accent": "#ff6b9a"},
        "pinned": [{"id": "p", "name": "Private", "cmd": "private", "icon": ""}],
        "login": {"greeting": "Hello"},
    }
    save(settings)
    phone = pair(webde, "Phone")
    change_password(webde, PASSWORD, NEW_PASSWORD)  # which locks it
    asked = {"cookie": phone, "headers": REMOTE}

    look = webde.get("/api/login-screen", **asked)
    assert look.status == 200, look
    # (The light mode is the system's, from the harness's defaults file.)
    assert look.body == {"theme": {"mode": "light", "wallpaper": url(mine), "accent": "#ff6b9a"}, "login": {"greeting": "Hello"}}
    assert webde.get(url(mine) + "&size=1920", **asked).status == 200, "its picture"
    for refused in [url(other), "/api/wallpaper", "/api/wallpapers", "/api/shell"]:
        reply = webde.get(refused, **asked)
        assert (reply.status, reply.body.get("error")) == (401, "locked"), refused

    # A wallpaper of its own: the desktop's isn't told any more.
    save(settings | {"login": {"wallpaper": url(other)}})
    assert webde.get("/api/login-screen", **asked).body == {"theme": {"mode": "light", "accent": "#ff6b9a"}, "login": {"wallpaper": url(other)}}
    assert webde.get(url(other), **asked).status == 200
    assert webde.get(url(mine), **asked).status == 401

    # An animated one's speed, without its name.
    tides = {"value": "shader:tides", "speed": 0.5}
    save({"theme": {"wallpaper": "shader:tides", "wallpapers": [{"name": "Private"} | tides, {"name": "Other", "value": "dusk", "speed": 2}]}})
    assert webde.get("/api/login-screen", **asked).body["theme"]["wallpapers"] == [{"name": ""} | tides]
    save(settings | {"login": {"wallpaper": url(other)}})

    for path in ["/api/login-screen", url(other)]:
        reply = webde.get(path, headers=REMOTE)
        assert (reply.status, reply.body["error"]) == (401, "login"), "a device that isn't paired gets none of it"


def test_a_locked_device_gets_only_the_login_screens_shader(own_webde):
    webde = own_webde
    raw = {"Content-Type": "application/octet-stream"}
    for name in ["Mine", "Other"]:
        assert webde.post("/api/shaders", {"name": name, "code": name}, cookie=webde.owner).status == 200
    code = '#iChannel0 "mine.png"'
    assert webde.post("/api/shaders", {"name": "Drawn", "code": code, "pictures": True}, cookie=webde.owner).status == 200
    for picture in ["mine.png", "other.png"]:
        assert webde.request("PUT", f"/api/shaders/Drawn/{picture}", png(8, 8), cookie=webde.owner, headers=raw).status == 200
    webde.request("PUT", "/api/shell", {"theme": {"wallpaper": "shader:file/Mine.glsl"}}, cookie=webde.owner)
    phone = pair(webde, "Phone")
    change_password(webde, PASSWORD, NEW_PASSWORD)  # which locks it
    asked = {"cookie": phone, "headers": REMOTE}
    assert webde.get("/api/shaders/Mine.glsl", **asked).body == {"code": "Mine", "parts": {}, "pictures": []}
    for method, path in [("GET", "/api/shaders/Other.glsl"), ("GET", "/api/shaders"), ("PUT", "/api/shaders/Mine.glsl")]:
        reply = webde.request(method, path, {"code": "x"} if method == "PUT" else None, **asked)
        assert (reply.status, reply.body.get("error")) == (401, "locked"), (method, path)

    webde.request("PUT", "/api/shell", {"theme": {"wallpaper": "shader:file/Drawn/Drawn.glsl"}}, cookie=webde.owner)
    assert webde.get("/api/shaders/Drawn/mine.png", **asked).status == 200, "a picture it draws with"
    assert webde.get("/api/shaders/Drawn/other.png", **asked).status == 401
