"""Saving screenshots, and the kiosk's picture of its own screen. There's no
kiosk here: a socket answers as its sway would, and a script is its grim."""

import json
import os
import socket
import struct
import subprocess
import threading
import urllib.parse

import pytest

from harness.server import PASSWORD

PNG = b"\x89PNG\r\n\x1a\n" + bytes(range(256)) * 20_000  # over the 4 MiB a JSON body may have

GET_OUTPUTS = 3


class FakeSway:
    """Answers sway's IPC: one screen, and commands run by a shell."""

    def __init__(self, folder, grim):
        os.makedirs(f"{folder}/bin")
        with open(f"{folder}/bin/grim", "w") as f:
            f.write(f"#!/bin/sh\n{grim}\n")
        os.chmod(f"{folder}/bin/grim", 0o755)
        self.env = {**os.environ, "PATH": f"{folder}/bin:{os.environ['PATH']}"}
        self.commands = []
        self.listener = socket.socket(socket.AF_UNIX)
        self.listener.bind(f"{folder}/run/webde-kiosk.sock")
        self.listener.listen()
        threading.Thread(target=self.serve, daemon=True).start()

    def serve(self):
        while True:
            try:
                connection, _ = self.listener.accept()
            except OSError:
                return
            with connection:
                head = connection.recv(14, socket.MSG_WAITALL)
                size, kind = struct.unpack("=II", head[6:])
                payload = connection.recv(size, socket.MSG_WAITALL).decode() if size else ""
                if kind == GET_OUTPUTS:
                    answer = [{"name": "OFF-1", "active": False, "focused": False}, {"name": "DP-1", "active": True, "focused": True}]
                else:
                    self.commands.append(payload)
                    if payload.startswith("exec "):
                        subprocess.Popen(["sh", "-c", payload.removeprefix("exec ")], env=self.env, stderr=subprocess.DEVNULL)
                    answer = [{"success": True}]
                body = json.dumps(answer).encode()
                connection.sendall(b"i3-ipc" + struct.pack("=II", len(body), kind) + body)


@pytest.fixture
def kiosk(new_webde):
    """A WebDE of a login session with a kiosk, whose grim is `grim`."""
    made = []

    def start(grim):
        webde = new_webde(WEBDE_LOGIN_SESSION="1")
        webde.set_up()
        made.append(FakeSway(webde.folder, grim))
        token = webde.command("--kiosk-token")
        assert token.returncode == 0, token.stderr
        # It's locked until the password, as every login after the first.
        cookie = webde.log_in(f"/login?t={token.stdout.strip()}&to=kiosk")
        if webde.login_state(cookie) == "locked":
            assert webde.post("/api/unlock", {"password": PASSWORD}, cookie=cookie).status == 200
        return webde, cookie, made[-1]

    yield start
    for sway in made:
        sway.listener.close()


def leftovers(webde):
    return [name for name in os.listdir(f"{webde.folder}/run") if name.startswith("webde-shot-")]


def test_saving(own_webde):
    def save(name, body=PNG):
        return own_webde.post("/api/screenshots", body, cookie=own_webde.owner, headers={"X-Name": urllib.parse.quote(name)})

    folder = own_webde.env["WEBDE__SESSION__SCREENSHOT_DIR"]
    assert not os.path.exists(folder), "made when it's needed"
    reply = save("Screenshot 1.png")
    assert reply.status == 200, reply
    assert reply.body["path"] == f"{folder}/Screenshot 1.png"
    with open(reply.body["path"], "rb") as f:
        assert f.read() == PNG
    assert save("Screenshot 1.png").body["path"] == f"{folder}/Screenshot 1 (2).png", "an existing one isn't replaced"
    assert save("../../outside.png").body["path"] == f"{folder}/outside.png", "only a name, not a path"
    assert own_webde.post("/api/screenshots", b"", headers={"X-Name": "x.png"}).status == 401, "needs a login"


def test_the_kiosks_screen(kiosk):
    webde, cookie, sway = kiosk('for a; do last=$a; done; printf "picture of $*" > "$last"')
    reply = webde.post("/api/kiosk/screenshot", cookie=cookie)
    assert reply.status == 200 and reply.headers["Content-Type"] == "image/png", reply
    assert "-o DP-1" in reply.raw.decode(), "of the screen the browser is on"
    assert not leftovers(webde)

    ran = len(sway.commands)
    assert webde.post("/api/kiosk/screenshot", cookie=webde.owner).status == 403, "not for another device"
    assert len(sway.commands) == ran


def test_why_the_kiosk_has_no_picture(kiosk):
    webde, cookie, _ = kiosk('echo "compositor does not support it" >&2; exit 1')
    reply = webde.post("/api/kiosk/screenshot", cookie=cookie)
    assert reply.status == 500 and "compositor does not support it" in reply.body["error"], reply
    assert not leftovers(webde)
