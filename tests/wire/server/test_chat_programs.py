"""Installing the chat's agent programs (src/server/chat/install.rs), from a
list and with archives of the test's own: tests/apps/curl_stand_in.py."""

import hashlib
import io
import json
import os
import platform
import stat
import tarfile

import pytest

from harness import TEST_APPS
from harness.server import PASSWORD
from harness.wait import until
from test_chat import Chat, texts

PROGRAMS = "/api/assistants/programs"


class Shop:
    """Where the stand-ins get things from."""

    def __init__(self, folder):
        self.files = f"{folder}/shop"
        self.agents = {}
        os.makedirs(f"{folder}/bin")
        os.makedirs(self.files)
        os.makedirs(f"{folder}/home")
        for name in ("curl", "npm"):
            os.symlink(f"{TEST_APPS}/curl_stand_in.py", f"{folder}/bin/{name}")
        os.symlink("/bin/sh", f"{folder}/bin/node")
        self.env = {"STAND_IN_FILES": self.files, "HOME": f"{folder}/home", "PATH": f"{folder}/bin:{os.environ['PATH']}"}
        self.agent = f"#!/bin/sh\n[ \"$1\" = --version ] && exit\nexec python3 {TEST_APPS}/chat_agent.py {folder}/agent --resume\n"
        with open(f"{self.files}/agent", "w") as f:
            f.write(self.agent)

    def has(self, id, version, program, script=None, name="it.tar.gz", sha256=None):
        """The list has this one, as an archive with this script in it."""
        with tarfile.open(f"{self.files}/{name}", "w:gz") as tar:
            data = (script or self.agent).encode()
            info = tarfile.TarInfo(program)
            info.size, info.mode = len(data), 0o755
            tar.addfile(info, io.BytesIO(data))
        with open(f"{self.files}/{name}", "rb") as f:
            sha256 = sha256 or hashlib.sha256(f.read()).hexdigest()
        made = {"archive": f"https://example.com/{name}", "cmd": f"./{program}", "sha256": sha256}
        arch = platform.machine()
        self.write(id, version, {"binary": {f"linux-{arch}{libc}": made for libc in ("", "-musl")}})

    def write(self, id, version, distribution):
        self.agents[id] = {"id": id, "version": version, "authors": ["Somebody"], "license": "MIT", "distribution": distribution}
        with open(f"{self.files}/registry.json", "w") as f:
            json.dump({"agents": list(self.agents.values())}, f)

    def log(self):
        path = f"{self.files}/log"
        return open(path).read().splitlines() if os.path.exists(path) else []


@pytest.fixture
def shop(tmp_path):
    return Shop(tmp_path)


@pytest.fixture
def server(own_webde, shop):
    own_webde.stop()
    own_webde.env.update(shop.env)
    own_webde.start()
    return own_webde


def get(server, path=PROGRAMS):
    return server.get(path, cookie=server.owner)


def install(server, id, version, password=PASSWORD):
    return server.request("POST", PROGRAMS, {"id": id, "version": version, "password": password}, cookie=server.owner)


def ended(server):
    """How the installation went: its error, or None."""
    until(lambda: get(server).body["install"]["ended"], 20, "the installation to end")
    return get(server).body["install"]["error"]


def found(server, name):
    return next((p for p in get(server).body["found"] if p["name"] == name), None)


def test_installing_updating_and_removing(server, shop):
    shop.has("goose", "1.0", "goose")
    assert get(server).body["install"] is None and not shop.log(), "nothing is asked before the user does"
    [offer] = get(server, f"{PROGRAMS}/offers").body["offers"]
    assert (offer["name"], offer["version"], offer["by"], offer["license"], offer["problem"], offer["installed"]) == ("Goose", "1.0", "Somebody", "MIT", None, None)
    assert offer["size"] == os.path.getsize(f"{shop.files}/it.tar.gz")
    # The password, and what the user was shown.
    assert install(server, "goose", "1.0", "wrong").status == 403
    assert install(server, "goose", "0.9").status == 409 and install(server, "nothing", "1.0").status == 409
    assert not found(server, "Goose")

    assert install(server, "goose", "1.0").status == 200 and ended(server) is None
    goose = found(server, "Goose")
    assert goose["installed"] == {"id": "goose", "version": "1.0"} and goose["login"].endswith("/agents/goose/files/goose' configure")
    folder = f"{server.folder}/share/webde/agents"
    assert stat.S_IMODE(os.stat(folder).st_mode) == 0o700 and os.listdir(folder) == ["goose"]
    assert all("--proto =https" in line for line in shop.log())

    # The chat can use it, by its usual command.
    server.request("PATCH", "/api/config", {"assistants": {"enabled": True, "chat": goose["command"]}}, cookie=server.owner)
    chat = Chat(server)
    id, items = chat.turn("say hello")
    assert texts(items) == ["hello"]

    # A newer one takes its place when it's done with its work.
    server.stop()
    shop.has("goose", "2.0", "goose")
    server.start()
    chat.connect()
    chat.ask("wait", id)
    chat.until(lambda: "working" in str(chat.items.get(id)), "it to be at work")
    assert get(server, f"{PROGRAMS}/offers").body["offers"][0]["installed"] == "1.0"
    install(server, "goose", "2.0")
    until(lambda: get(server).body["install"]["step"] == "wait", 20, "the new one to be there")
    chat.socket.send({"t": "stop", "id": id})
    assert ended(server) is None and os.listdir(folder) == ["goose"]
    assert found(server, "Goose")["installed"]["version"] == "2.0"
    chat.done(id)
    assert texts(chat.turn("say again", id)[1])[-1] == "again"

    assert server.request("DELETE", f"{PROGRAMS}/goose", cookie=server.owner).status == 200
    assert not os.listdir(folder) and not found(server, "Goose")
    assert server.request("DELETE", f"{PROGRAMS}/goose", cookie=server.owner).status == 404


def test_from_npm(server, shop):
    shop.write("codex-acp", "3.1", {"npx": {"package": "@agents/codex-acp@3.1"}})
    [offer] = get(server, f"{PROGRAMS}/offers").body["offers"]
    assert offer["npm"] and offer["size"] is None
    assert install(server, "codex-acp", "3.1").status == 200 and ended(server) is None
    assert found(server, "Codex")["installed"]["version"] == "3.1"
    [npm] = [line for line in shop.log() if line.startswith("npm")]
    assert "--ignore-scripts" in npm and npm.endswith("-- @agents/codex-acp@3.1")


@pytest.mark.parametrize("how, said", [("sum", "checksum"), ("broken", "doesn’t start"), ("gone", "404")])
def test_what_goes_wrong_leaves_nothing(server, shop, how, said):
    shop.has("goose", "1.0", "goose", script="#!/bin/sh\necho no such library >&2; exit 1\n" if how == "broken" else None, sha256="0" * 64 if how == "sum" else None)
    if how == "gone":
        os.remove(f"{shop.files}/it.tar.gz")
    assert install(server, "goose", "1.0").status == 200
    assert said in ended(server)
    assert not os.listdir(f"{server.folder}/share/webde/agents") and not found(server, "Goose")


def test_cancelling(server, shop):
    shop.has("goose", "1.0", "goose", name="slow.tar.gz")
    install(server, "goose", "1.0")
    until(lambda: get(server).body["install"]["done"] == 100, 10, "it to be loading")
    assert "Another" in install(server, "goose", "1.0").body["error"]
    assert server.request("DELETE", f"{PROGRAMS}/goose", cookie=server.owner).status == 200
    until(lambda: get(server).body["install"] is None, 10, "it to stop")
    assert not os.listdir(f"{server.folder}/share/webde/agents")


def test_without_a_list(server):
    reply = get(server, f"{PROGRAMS}/offers")
    assert reply.status == 502 and "404" in reply.body["error"]
