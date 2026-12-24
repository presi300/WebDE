"""The chat (src/server/chat/), with a program that stands in for an agent
(apps/chat_agent.py)."""

import json
import os
import stat
from glob import glob

import pytest

from harness import TEST_APPS
from harness.mcp import Mcp
from harness.wait import Failed, until
from harness.websocket import WebSocket

PROBE = f"env GDK_BACKEND=wayland python3 {TEST_APPS}/probe.py"


class Chat:
    """A page that shows the chat, and what it knows of it."""

    def __init__(self, webde):
        self.webde, self.refs = webde, 0
        self.connect()

    def connect(self):
        self.socket = WebSocket(self.webde.port, "/chat", self.webde.owner, self.webde.tls)
        self.list, self.items, self.replies, self.name = None, {}, {}, None
        self.until(lambda: self.list is not None, "the list")

    def hear(self, timeout):
        msg = self.socket.receive(timeout)
        kind = msg and msg["t"]
        if kind == "ping":
            self.socket.send({"t": "pong"})
        elif kind == "chat":
            self.list, self.name = {c["id"]: c for c in msg["list"]}, msg["name"]
        elif kind == "conversation":
            self.items[msg["id"]] = msg["items"]
        elif kind == "item":
            items = self.items.setdefault(msg["id"], [])
            items[msg["n"]:msg["n"] + 1] = [msg["item"]]
        elif kind == "more":
            self.items[msg["id"]][msg["n"]]["text"] += msg["text"]
        elif kind in ("asked", "failed"):
            self.replies[msg["ref"]] = msg

    def until(self, true, what):
        def check():
            if true():
                return True
            self.hear(0.2)
            return true()
        until(check, 30, what)

    def ask(self, text, id=None, **more):
        """Ask, and wait until it's taken: the conversation's id."""
        self.refs += 1
        self.socket.send({"t": "ask", "ref": self.refs, "id": id, "text": text, **more})
        self.until(lambda: self.refs in self.replies, "an answer to asking")
        reply = self.replies[self.refs]
        if reply["t"] == "failed":
            raise Failed(reply["error"])
        return reply["id"]

    def done(self, id):
        self.until(lambda: id in self.list and not self.list[id]["busy"], "the turn to end")
        return self.items[id]

    def turn(self, text, id=None, **more):
        id = self.ask(text, id, **more)
        return id, self.done(id)

    def question(self, id):
        """(Its number, itself), once there's one."""
        def open():
            return [(n, i) for n, i in enumerate(self.items.get(id, [])) if i["kind"] == "ask" and i["answer"] is None]
        self.until(open, "a question")
        return open()[0]

    def answer(self, id, kind):
        n, question = self.question(id)
        option = next(o["id"] for o in question["options"] if o["kind"] == kind)
        self.socket.send({"t": "answer", "id": id, "n": n, "option": option})
        self.until(lambda: self.items[id][n]["answer"] == kind, "the answer to count")
        return question


def turn_on(webde, *flags, folder=None):
    os.makedirs(f"{webde.folder}/docs", exist_ok=True)
    command = " ".join(["python3", f"{TEST_APPS}/chat_agent.py", f"{webde.folder}/agent", *flags])
    settings = {"enabled": True, "wait_secs": 0, "chat": command, "chat_folder": folder or f"{webde.folder}/docs"}
    reply = webde.request("PATCH", "/api/config", {"assistants": settings}, cookie=webde.owner)
    assert reply.status == 200, reply


def noted(webde):
    return [json.loads(line) for line in open(f"{webde.folder}/agent")]


def texts(items, kind="said"):
    return [i["text"] for i in items if i["kind"] == kind]


@pytest.fixture
def chat(own_webde):
    turn_on(own_webde)
    return Chat(own_webde)


def test_there_is_none_until_its_chosen(own_webde):
    with pytest.raises(Failed, match="404"):
        Chat(own_webde)
    assert own_webde.request("PATCH", "/api/config", {"assistants": {"chat": "x"}}, cookie=own_webde.owner).status == 200
    with pytest.raises(Failed, match="404"):  # assistants are off
        Chat(own_webde)
    turn_on(own_webde)
    chat = Chat(own_webde)
    assert own_webde.request("PATCH", "/api/config", {"assistants": {"chat": None}}, cookie=own_webde.owner).status == 200
    chat.until(lambda: chat.name is None, "word that it's off")
    with pytest.raises(Failed, match="turned off"):
        chat.ask("say hello")


def test_a_conversation(chat, own_webde):
    other = Chat(own_webde)
    id, items = chat.turn("say Hel|lo")
    assert [i["kind"] for i in items] == ["me", "said"] and texts(items) == ["Hello"]
    assert chat.list[id]["title"] == "say Hel|lo"
    chat.turn("say again", id)
    # Every page hears it, and one that comes later gets all of it.
    assert texts(other.done(id)[:2]) == ["Hello"]
    late = Chat(own_webde)
    late.socket.send({"t": "open", "id": id})
    late.until(lambda: id in late.items, "the conversation")
    assert late.items[id] == chat.items[id] and len(late.items[id]) == 4
    # One session of the program's, in the folder chosen.
    made = [n for n in noted(own_webde) if "method" in n]
    assert [(n["method"], n["cwd"]) for n in made] == [("session/new", f"{own_webde.folder}/docs")]
    # Only the user can read it on the disk.
    [file] = glob(f"{own_webde.folder}/share/webde/conversations/*.json")
    assert stat.S_IMODE(os.stat(file).st_mode) == 0o600
    chat.socket.send({"t": "remove", "id": id})
    chat.until(lambda: id not in chat.list, "it to go")
    assert not os.path.exists(file)
    with pytest.raises(Failed, match="deleted"):
        chat.ask("say more", id)


@pytest.mark.parametrize("takes", [True, False])
def test_the_users_instructions(own_webde, takes):
    turn_on(own_webde, *(["--system-prompt"] if takes else []))
    own_webde.request("PATCH", "/api/config", {"assistants": {"instructions": " Be brief.\nUse metres. "}}, cookie=own_webde.owner)
    chat = Chat(own_webde)
    id, items = chat.turn("echo")
    blocks = json.loads(texts(items)[0])
    [made] = [n for n in noted(own_webde) if n.get("method") == "session/new"]
    if takes:
        assert made["systemPrompt"] == {"mode": "append", "content": [{"type": "text", "text": "Be brief.\nUse metres."}]} and blocks == ["echo"]
    else:
        assert made["systemPrompt"] is None and blocks[0].endswith("\nBe brief.\nUse metres.") and blocks[1:] == ["echo"]
    # Once is enough, and it's not shown as the user's message.
    items = chat.turn("echo", id)[1]
    assert json.loads(texts(items)[-1]) == ["echo"] and [i["text"] for i in items if i["kind"] == "me"] == ["echo", "echo"]


def test_it_asks_before_it_runs_something(chat):
    id = chat.ask("run")
    _, question = chat.question(id)
    assert (question["what"], question["about"]) == ("execute", ["rm -r old"])
    assert chat.list[id]["busy"]
    with pytest.raises(Failed, match="still being answered"):
        chat.ask("say hello", id)
    chat.answer(id, "reject_once")
    items = chat.done(id)
    assert texts(items) == ["o-reject_once"]
    assert [i["state"] for i in items if i["kind"] == "did"] == ["failed"]
    id = chat.ask("run", id)
    chat.answer(id, "allow_always")
    assert texts(chat.done(id))[-1] == "o-allow_always"


def test_stopping(chat):
    id = chat.ask("wait")
    chat.until(lambda: texts(chat.items.get(id, [])), "it to work")
    chat.socket.send({"t": "stop", "id": id})
    assert "You stopped the assistant" in texts(chat.done(id), "note")[0]
    # With a question open, that's answered too.
    chat.ask("run", id)
    n, _ = chat.question(id)
    chat.socket.send({"t": "stop", "id": id})
    assert chat.done(id)[n]["answer"] == "cancelled"
    # One that doesn't listen is ended, and comes back for the next.
    chat.ask("hang", id)
    chat.until(lambda: texts(chat.items[id])[-1] == "working", "it to work")
    chat.socket.send({"t": "stop", "id": id})
    chat.done(id)
    assert texts(chat.turn("say fresh")[1]) == ["fresh"]


def test_it_uses_apps(chat, own_webde):
    launch = "tool launch_app " + json.dumps({"command": f"{PROBE} {own_webde.folder}/probe", "picture": False})
    # A command is asked about each time.
    id = chat.ask(launch)
    asked = chat.answer(id, "allow_once")
    assert (asked["what"], asked["text"]) == ("execute", "") and asked["about"][0].startswith(PROBE)
    items = chat.done(id)
    assert "Started in session" in texts(items)[0]
    [did] = [i for i in items if i["kind"] == "did"]
    assert "Opened" in did["text"] or "Started" in did["text"]
    # Its other tools once, for all of them.
    chat.ask("tool list_windows", id)
    assert chat.answer(id, "allow_always")["what"] == "webde"
    chat.done(id)
    items = chat.turn("tool list_windows", id)[1]
    assert len([i for i in items if i["kind"] == "ask"]) == 2 and texts(items)[-1].startswith("o-allow_once: window")
    assert texts(items, "did")[-1] == "Looked at which windows are open"
    # The session is called after it, and the conversation says which it is.
    [session] = [s for s in own_webde.get("/api/sessions", cookie=own_webde.owner).body["sessions"] if s["assistant_name"]]
    assert session["assistant_name"] == "Assistant" and chat.list[id]["at"] == session["id"]
    # A command is still asked about, also one that comes with an app's name.
    chat.ask("tool launch_app " + json.dumps({"app": "x", "command": "true"}), id)
    assert chat.answer(id, "reject_once")["about"] == ["true"]
    chat.done(id)


def test_the_users_session(chat, own_webde):
    session = own_webde.new_session()
    page = session.connect()
    id, items = chat.turn("echo", works_in=session.id)
    [about, word] = json.loads(texts(items)[0])
    assert word == "echo" and session.id in about and "their own session" in about
    assert json.loads(texts(chat.turn("echo", id, works_in=session.id)[1])[-1]) == ["echo"], "said once"
    chat.ask("tool list_windows " + json.dumps({"session": session.id}), id, works_in=session.id)
    chat.answer(id, "allow_once")
    # It's still the session that asks.
    asks = page.expect(lambda m: m["t"] == "assistant" and m.get("asks"), 20, "the question in the session")["asks"]
    page.send({"t": "assistant_may", "n": asks["n"], "allow": False})
    assert "didn’t allow" in texts(chat.done(id))[-1]
    # Not chosen: it doesn't know of it.
    chat.ask("tool list_windows " + json.dumps({"session": session.id}), id)
    chat.answer(id, "allow_once")
    assert "no session" in texts(chat.done(id))[-1]


def test_what_goes_wrong_is_said(own_webde):
    turn_on(own_webde)
    chat = Chat(own_webde)
    id, items = chat.turn("die")
    [note] = [i for i in items if i["kind"] == "note"]
    assert note["bad"] and "out of luck" in note["text"]
    turn_on(own_webde, "--logged-out")
    assert "isn’t logged in" in texts(chat.turn("say x")[1], "note")[0]
    turn_on(own_webde, "--no-tools")
    items = chat.turn("say x")[1]
    assert "can’t use apps" in texts(items, "note")[0] and texts(items) == ["x"]
    # Another program's conversations can only be read.
    assert chat.list[id]["over"]
    with pytest.raises(Failed, match="read-only"):
        chat.ask("say x", id)
    turn_on(own_webde, folder="/nowhere/at/all")
    assert "/nowhere/at/all" in texts(chat.turn("say x")[1], "note")[0]


@pytest.mark.parametrize("how", ["--resume", "--load", None])
def test_after_a_restart(own_webde, how):
    turn_on(own_webde, *filter(None, [how]))
    chat = Chat(own_webde)
    id, _ = chat.turn("say before")
    own_webde.stop()
    own_webde.start()
    chat.connect()
    assert chat.list[id]["title"] == "say before"
    chat.socket.send({"t": "open", "id": id})
    chat.until(lambda: id in chat.items, "the conversation")
    items = chat.turn("say after", id)[1]
    if how:
        assert texts(items) == ["before", "after"], "nothing twice"
        assert noted(own_webde)[-1]["method"] == {"--resume": "session/resume", "--load": "session/load"}[how]
    else:
        assert "can’t go on" in texts(items, "note")[0] and chat.list[id]["over"]


def test_its_key_ends_with_the_program(chat, own_webde):
    """What the program was given opens /mcp while it runs, and nothing else."""
    id, _ = chat.turn("say x")
    running = [p for p in own_webde.processes() if b"chat_agent.py" in open(f"/proc/{p}/cmdline", "rb").read()]
    assert running
    assert Mcp(own_webde, "chat_" + "0" * 64).ask("tools/list")[0] == 401
    own_webde.request("PATCH", "/api/config", {"assistants": {"chat": None}}, cookie=own_webde.owner)
    until(lambda: not any(os.path.exists(f"/proc/{p}") for p in running), 10, "the program to end")


def test_the_programs_there_are(own_webde):
    reply = own_webde.get("/api/assistants/programs", cookie=own_webde.owner)
    assert reply.status == 200 and set(reply.body) == {"found", "missing", "install", "terminal"}
