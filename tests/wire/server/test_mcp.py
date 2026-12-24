"""AI assistants over MCP (src/server/mcp.rs): the protocol, their keys, and
what they may use. What a session does for them: session/test_assistant.py."""

import json
import os
import re

import pytest

from harness import TEST_APPS
from harness.mcp import NEW, OLD, VERSION, Mcp, add
from harness.page import message
from harness.server import PASSWORD, Session
from harness.wait import until
from test_login import REMOTE

PROBE = f"env GDK_BACKEND=wayland python3 {TEST_APPS}/probe.py"


@pytest.fixture
def helper(own_webde):
    return add(own_webde)[1]


# -- the protocol

def test_the_new_protocol(helper):
    status, _, answer = helper.ask("server/discover")
    result = answer["result"]
    assert status == 200 and result["resultType"] == "complete"
    assert NEW in result["supportedVersions"] and "tools" in result["capabilities"]
    assert result["_meta"]["io.modelcontextprotocol/serverInfo"]["name"] == "webde"
    tools = helper.ask("tools/list")[2]["result"]
    assert tools["cacheScope"] == "public" and tools["ttlMs"] > 0
    assert {"launch_app", "look", "click", "type_text"} <= {t["name"] for t in tools["tools"]}

    def refused(code, status, **change):
        got = helper.ask("tools/call", {"name": "list_sessions"}, **change)
        assert (got[0], got[2]["error"]["code"]) == (status, code), got

    refused(-32020, 400, headers={"Mcp-Name": "look"})
    refused(-32020, 400, headers={"Mcp-Method": "tools/list"})
    refused(-32020, 400, headers={"MCP-Protocol-Version": OLD})
    body = {"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {"_meta": {VERSION: "2099-01-01"}}}
    status, _, answer = helper.post(body, {"MCP-Protocol-Version": "2099-01-01", "Mcp-Method": "tools/list"})
    assert (status, answer["error"]["code"]) == (400, -32022)
    assert NEW in answer["error"]["data"]["supported"] and answer["error"]["data"]["requested"] == "2099-01-01"
    assert helper.ask("resources/list")[0] == 404
    status, _, answer = helper.ask("tools/call", {"name": "fly"})
    assert (status, answer["error"]["code"]) == (400, -32602)


def test_the_protocol_before(helper):
    hello = {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "test", "version": "1"}}
    status, headers, answer = helper.post({"jsonrpc": "2.0", "id": "a", "method": "initialize", "params": hello})
    assert status == 200 and answer["id"] == "a" and not headers["Mcp-Session-Id"]
    assert answer["result"]["protocolVersion"] == "2025-06-18" and answer["result"]["serverInfo"]["name"] == "webde"
    hello["protocolVersion"] = "1999-01-01"
    assert helper.post({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": hello})[2]["result"]["protocolVersion"] == OLD
    status, _, nothing = helper.post({"jsonrpc": "2.0", "method": "notifications/initialized"})
    assert (status, nothing) == (202, b"")
    assert helper.ask("ping", new=False)[2]["result"] == {}
    assert "resultType" not in helper.ask("tools/list", new=False)[2]["result"]
    result = helper.ask("tools/call", {"name": "list_sessions", "arguments": {}}, new=False)[2]["result"]
    assert result["isError"] is False and "None" in result["content"][0]["text"]
    assert helper.ask("ping", new=False, headers={"MCP-Protocol-Version": "1999-01-01"})[0] == 400


def test_what_isnt_a_request(helper):
    for method in ["GET", "DELETE"]:
        status, headers, _ = helper.post("", method=method)
        assert (status, headers["Allow"]) == (405, "POST")
    for body in ["", "{", "[]", "3", "null", '{"id": 1}', '{"jsonrpc": "2.0", "id": {}, "method": "ping"}', b"\xff\xfe",
                 '[{"jsonrpc": "2.0", "id": 1, "method": "ping"}]', '{"jsonrpc": "2.0", "id": 1, "method": 5}']:
        status, _, answer = helper.post(body)
        assert status == 400 and answer["error"]["code"] in (-32700, -32600), (body, answer)
    for args in [None, [], "x", {"window": "x"}, {"window": -1, "x": "a"}, {"session": 5}]:
        status, _, answer = helper.ask("tools/call", {"name": "click", "arguments": args})
        assert status == 200 and answer["result"]["isError"], args


# -- keys

def test_only_with_a_key(own_webde, helper):
    stranger = Mcp(own_webde, None)
    status, headers, _ = stranger.ask("tools/list")
    assert (status, headers["WWW-Authenticate"]) == (401, "Bearer")
    for key in ["", "webde_", f"webde_{'0' * 64}", helper.key[:-1], helper.key.removeprefix("webde_"), helper.key + "0"]:
        assert Mcp(own_webde, key).ask("tools/list")[0] == 401, key
    # A browser's login isn't one.
    assert stranger.ask("tools/list", headers={"Cookie": own_webde.owner})[0] == 401


def test_a_key_opens_nothing_else(own_webde, helper):
    bearer = {"Authorization": f"Bearer {helper.key}"}
    secret = helper.key.removeprefix("webde_")
    for headers in [bearer, {"Cookie": f"__Host-webde_{own_webde.port}={secret}"}]:
        assert own_webde.get("/api/sessions", headers=headers).status == 401
        assert own_webde.post("/api/sessions", {}, headers=headers).status == 401


def test_keys_stay_off_the_open_network(helper):
    """A proxy on this machine that was itself asked over plain HTTP."""
    assert helper.ask("tools/list", headers=REMOTE | {"X-Forwarded-Proto": "https"})[0] == 200
    status, _, answer = helper.ask("tools/list", headers=REMOTE | {"X-Forwarded-Proto": "http"})
    assert status == 403 and "only accepts assistant keys over HTTPS" in answer["error"]


def test_websites_are_refused(own_webde, helper):
    assert helper.ask("tools/list", headers={"Origin": "https://evil.example"})[0] == 403
    assert helper.ask("tools/list", headers={"Host": "evil.example"})[0] == 403


def test_adding_and_removing(own_webde):
    def assistants():
        return own_webde.get("/api/assistants", cookie=own_webde.owner).body["assistants"]

    # The password is asked for, and a wrong one counts.
    wrong = own_webde.post("/api/assistants", {"name": "X", "password": "wrong"}, cookie=own_webde.owner)
    assert wrong.status == 403 and wrong.body["left"] and assistants() == []
    assert own_webde.post("/api/assistants", {"name": " ", "password": PASSWORD}, cookie=own_webde.owner).status == 400

    id, helper = add(own_webde, "Claude Code")
    with open(f"{own_webde.folder}/config/assistants.json") as f:
        kept = f.read()
    assert helper.key.removeprefix("webde_") not in kept, "only its hash"
    assert os.stat(f"{own_webde.folder}/config/assistants.json").st_mode & 0o077 == 0
    [listed] = assistants()
    assert listed["name"] == "Claude Code" and not listed["user_sessions"] and not listed["working"] and "hash" not in listed
    helper.do("list_sessions")
    assert assistants()[0]["working"]
    assert own_webde.post(f"/api/assistants/{id}", {"name": "Other"}, cookie=own_webde.owner).status == 200
    assert assistants()[0]["name"] == "Other"

    # Off: nobody gets in. On again: the key still counts.
    for on, status in [(False, 404), (True, 200)]:
        own_webde.request("PATCH", "/api/config", {"assistants": {"enabled": on}}, cookie=own_webde.owner)
        assert helper.ask("tools/list")[0] == status
    assert own_webde.request("DELETE", f"/api/assistants/{id}", cookie=own_webde.owner).status == 200
    assert helper.ask("tools/list")[0] == 401 and assistants() == []
    assert own_webde.request("DELETE", f"/api/assistants/{id}", cookie=own_webde.owner).status == 404


def test_an_unused_key_ends(own_webde, helper):
    helper.do("list_sessions")
    own_webde.stop()
    path = f"{own_webde.folder}/config/assistants.json"
    with open(path) as f:
        kept = json.load(f)
    kept[0]["used"] = kept[0]["created"] = kept[0]["used"] - 10 * 86400
    with open(path, "w") as f:
        json.dump(kept, f)
    own_webde.start()
    own_webde.request("PATCH", "/api/config", {"assistants": {"expire_days": 9}}, cookie=own_webde.owner)
    assert helper.ask("tools/list")[0] == 401
    own_webde.request("PATCH", "/api/config", {"assistants": {"expire_days": 11}}, cookie=own_webde.owner)
    assert helper.ask("tools/list")[0] == 200


# -- the tools

def test_the_users_choice_of_apps(own_webde, helper):
    folder = f"{own_webde.folder}/share/applications"
    os.makedirs(folder, exist_ok=True)
    for id, name in (("test-tunes", "Tunes"), ("test-other", "Music")):
        with open(f"{folder}/{id}.desktop", "w") as f:
            f.write(f"[Desktop Entry]\nType=Application\nName={name}\nGenericName=Testsound\nExec={PROBE} {own_webde.folder}/{id}\n")

    def told():
        return helper.ask("server/discover")[2]["result"]["instructions"]

    def choose(**apps):
        own_webde.request("PATCH", "/api/config", {"assistants": {"apps": apps}}, cookie=own_webde.owner)

    assert "chose" not in told() and "choice" not in helper.do("find_apps", query="testsound")
    choose(music="test-tunes", video="test-gone")
    assert "music player: Tunes (id test-tunes)." in told() and "test-gone" not in told()
    # First in what's found, by the kind's name as well.
    assert helper.do("find_apps", query="testsound").splitlines()[0] == "Tunes (id test-tunes): Testsound [the user's choice: music player]"
    assert helper.do("find_apps", query="music player").startswith("Tunes")
    # Opened by the kind, before an app that's called just that.
    helper.do("launch_app", app="Music")
    assert os.path.exists(f"{own_webde.folder}/test-tunes") and not os.path.exists(f"{own_webde.folder}/test-other")
    assert "No app" in helper.call("launch_app", app="video player")[0]


def test_an_app_that_runs_in_a_terminal(own_webde, helper):
    """In the terminal the user chose, not one that may not be there."""
    folder = own_webde.folder
    os.makedirs(f"{folder}/share/applications", exist_ok=True)
    with open(f"{folder}/terminal", "w") as f:
        f.write(f'#!/bin/sh\necho "$@" > {folder}/ran\n[ "$1" = -- ] && shift\nexec "$@"\n')
    os.chmod(f"{folder}/terminal", 0o755)
    for id, more in (("test-term", f"Exec={folder}/terminal\nX-TerminalArgExec=--"), ("test-inside", f"Exec={PROBE} {folder}/inside\nTerminal=true")):
        with open(f"{folder}/share/applications/{id}.desktop", "w") as f:
            f.write(f"[Desktop Entry]\nType=Application\nName={id}\n{more}\n")
    own_webde.request("PATCH", "/api/config", {"assistants": {"apps": {"terminal": "test-term"}}}, cookie=own_webde.owner)
    helper.do("launch_app", app="test-inside")
    with open(f"{folder}/ran") as f:
        assert f.read().startswith("-- ")
    # The pages are told of it, too.
    for path in ("/api/apps", "/api/assistants/programs"):
        assert own_webde.request("GET", path, cookie=own_webde.owner).body["terminal"] == f"{folder}/terminal --"


def test_the_users_instructions(own_webde, helper):
    own_webde.request("PATCH", "/api/config", {"assistants": {"instructions": "Be brief."}}, cookie=own_webde.owner)
    assert helper.ask("server/discover")[2]["result"]["instructions"].endswith("The user's own instructions:\nBe brief.")


def test_an_app_from_start_to_end(own_webde, helper):
    """As an assistant would use one, in a session of its own."""
    folder = f"{own_webde.folder}/share/applications"
    os.makedirs(folder, exist_ok=True)
    probe = f"{own_webde.folder}/probe"
    with open(f"{folder}/test-probe.desktop", "w") as f:
        f.write(f"[Desktop Entry]\nType=Application\nName=Probe App\nGenericName=Test Subject\nExec={PROBE} {probe}\n")
    assert "Probe App (id test-probe): Test Subject" in helper.do("find_apps", query="subject probe")
    assert "No app" in helper.call("launch_app", app="nonexistent")[0]
    assert "no session" in helper.call("list_windows")[0]

    started = helper.do("launch_app", app="probe app")
    window = int(re.search(r"window (\d+): “probe”", started)[1])
    size = (helper.picture.w, helper.picture.h)
    assert f"{size[0]}×{size[1]} pixels" in started
    helper.do("click", window=window, x=200, y=220, picture=False)
    helper.do("press_keys", window=window, keys="ctrl+s")

    def log():
        with open(f"{probe}/log") as f:
            return f.read().splitlines()

    until(lambda: "button 1" in log() and "key press s ctrl" in log(), 5, "the click and the shortcut")
    helper.do("change_window", window=window, to="size", width=500, height=350)
    assert "500×350, in front" in helper.do("list_windows")
    helper.do("set_clipboard", text="für später")
    assert helper.do("read_clipboard") == "für später"
    helper.do("look", window=window, area=[0, 0, 100, 100])
    assert helper.picture.w == 300
    assert "closed" in helper.do("change_window", window=window, to="closed")
    assert "No windows" in helper.do("list_windows")

    # The user sees whose session it is; it isn't one to come back.
    [session] = own_webde.sessions()
    assert (session["name"], session["assistant_name"]) == ("Helper", "Helper")
    assert "Ended" in helper.do("end_session", session=session["id"])
    until(lambda: own_webde.sessions() == [], 10, "it to end")
    assert own_webde.restorable() == []


def test_assistants_keep_to_themselves(own_webde, helper):
    """Not in the user's sessions, unless they gave it that, and said yes;
    never in another assistant's."""
    users = own_webde.new_session("mine")
    helper.do("start_session", name="its own")
    id, other = add(own_webde, "Other", user_sessions=True)
    [own] = [s["id"] for s in own_webde.sessions() if s["name"] == "its own"]

    assert "mine" not in helper.do("list_sessions")
    for session in [users.id, "x", "../x"]:
        assert "no session" in helper.call("list_windows", session=session)[0]
    assert "no session" in other.call("list_windows", session=own)[0]
    assert "isn't a session of yours" in other.call("end_session", session=own)[0]
    assert "isn't a session of yours" in other.call("end_session", session=users.id)[0]

    listed = other.do("list_sessions")
    assert users.id in listed and own not in listed
    assert "doesn't have this session open" in other.call("list_windows", session=users.id)[0]
    # In the user's it shows as itself, and a page is told so.
    page = Session(own_webde, own).connect()
    helper.do("list_windows")
    told = page.expect(message("assistant", on=True), 5, "who works there")
    assert told["name"] == "Helper" and told["own"]
    page.close()
    # Taken back, at once.
    own_webde.post(f"/api/assistants/{id}", {"user_sessions": False}, cookie=own_webde.owner)
    assert users.id not in other.do("list_sessions")


def test_only_so_many_sessions(own_webde, helper):
    for _ in range(4):
        helper.do("start_session")
    assert {s["name"] for s in own_webde.sessions()} == {"Helper", "Helper 2", "Helper 3", "Helper 4"}
    assert "End one first" in helper.call("start_session")[0]
