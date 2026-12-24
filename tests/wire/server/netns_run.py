"""Run inside a network namespace of its own (`unshare -rn`, from
test_netns.py): a WebDE with a fake Tailscale, served on a dummy network
`ts0` with Tailscale's addresses, checked from that network. Nothing of
the machine's own network is touched. Asserts; exits non-zero on the
first failure."""

import http.client
import json
import os
import shutil
import socket
import ssl
import stat
import subprocess
import sys
import tempfile
import time
import urllib.parse

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from harness.server import WebDE  # noqa: E402
from harness.websocket import WebSocket  # noqa: E402
from server.test_tailscale import FAKE, NAME  # noqa: E402

SERVER, PHONE, ELSEWHERE = "100.70.0.1", "100.70.0.2", "10.9.9.1"
NOTICED = 20


def sh(*cmd):
    subprocess.run(cmd, check=True)


def get(webde, path, source, host=SERVER, cookie=None, method="GET", body=None):
    """A request from `source` (an address of this namespace) to `host`."""
    tls = ssl.create_default_context()
    tls.check_hostname = False
    tls.verify_mode = ssl.CERT_NONE
    c = http.client.HTTPSConnection(host, webde.port, context=tls, timeout=10, source_address=(source, 0))
    try:
        headers = {"Host": f"{host}:{webde.port}", **({"Cookie": cookie} if cookie else {})}
        if method != "GET":
            headers |= {"X-WebDE": "1", "Origin": f"https://{host}:{webde.port}", "Content-Type": "application/json"}
        c.request(method, path, body=json.dumps(body) if body is not None else None, headers=headers)
        r = c.getresponse()
        return r.status, r.headers, r.read()
    finally:
        c.close()


def soon(check, what):
    end = time.time() + NOTICED
    while not check():
        assert time.time() < end, what
        time.sleep(0.3)


def main(binary):
    sh("ip", "link", "set", "lo", "up")
    for name, addrs in [("ts0", [SERVER, PHONE]), ("other0", [ELSEWHERE])]:
        sh("ip", "link", "add", name, "type", "dummy")
        for a in addrs:
            sh("ip", "addr", "add", f"{a}/32", "dev", name)
        sh("ip", "link", "set", name, "up")

    folder = tempfile.mkdtemp(prefix="webde-test-", dir="/tmp")
    bin_dir = os.path.join(folder, "fake")
    os.makedirs(bin_dir)
    fake = os.path.join(bin_dir, "tailscale")
    with open(fake, "w") as f:
        f.write(FAKE.format(here=bin_dir, name=NAME))
    os.chmod(fake, os.stat(fake).st_mode | stat.S_IEXEC)
    with open(os.path.join(bin_dir, "state.json"), "w") as f:
        # (Root in this namespace: WebDE may manage Tailscale.)
        json.dump({"backend": "Running", "operator": ""}, f)

    webde = WebDE(binary, os.path.join(folder, "w"), WEBDE_TAILSCALE="true", WEBDE_NETWORKS="ts0", PATH=f"{bin_dir}:{os.environ['PATH']}")
    os.makedirs(webde.folder, exist_ok=True)
    try:
        webde.start()
        webde.set_up()

        # Served on the network chosen, and not on the other.
        soon(lambda: get(webde, "/api/ping", PHONE)[0] == 200, "served on ts0")
        try:
            socket.create_connection((ELSEWHERE, webde.port), timeout=3).close()
            raise AssertionError("served on other0, which wasn't chosen")
        except ConnectionRefusedError:
            pass

        # The tailnet reaches it and the certificate's in: links lead with the name.
        def first_link():
            made = webde.command("--login-link", "--device", "Phone")
            return made.stdout.split()[0] if made.returncode == 0 and made.stdout.strip() else ""
        soon(lambda: first_link().startswith(f"https://{NAME}:{webde.port}/login?t="), "the tailnet name first in links")

        # A device logs in from the tailnet: whose it is shows.
        reply = webde.post("/api/devices", {"name": "Phone"}, cookie=webde.owner)
        assert reply.status == 200, reply
        code = urllib.parse.quote(reply.body["code"])
        status, headers, _ = get(webde, f"/login?t={code}", PHONE)
        assert status == 303, f"login from the tailnet: {status}"
        cookie = headers["Set-Cookie"].split(";")[0]
        assert get(webde, "/api/me", PHONE, cookie=cookie)[0] == 200

        def owner():
            devices = webde.get("/api/devices", cookie=webde.owner).body["devices"]
            return next((d["tailnet"] for d in devices if d["name"] == "Phone"), None)
        soon(lambda: owner() is not None, "whose device it is")
        assert owner() == {"user": "tester@github", "device": "phone", "relay": "fra"}, owner()

        # It opens a session: the Sessions list says who has it open, from where.
        session = webde.new_session("Phone's")
        tab = WebSocket(webde.port, f"/s/{session.id}", cookie, webde.tls, host=SERVER, source=PHONE)
        def viewer():
            return next((v for v in session.info().get("viewers", []) if v["name"] == "Phone"), None)
        soon(lambda: viewer() is not None, "the phone in the session's viewers")
        assert viewer()["addr"] == PHONE and viewer()["tailnet"] == owner(), viewer()
        tab.close()
        soon(lambda: viewer() is None, "the phone gone from the viewers")

        # Only some tailnet users: others don't even get the login page.
        def only(users):
            reply = webde.request("PATCH", "/api/config", {"tailnet_users": users}, cookie=webde.owner)
            assert reply.status == 200, reply
        only(["someone@else"])
        status, _, body = get(webde, "/login", PHONE)
        assert status == 403 and "tester@github isn’t one of the tailnet users".encode() in body, (status, body[:300])
        assert get(webde, "/api/me", PHONE, cookie=cookie)[0] == 403
        only(["Tester@GitHub"])
        assert get(webde, "/api/me", PHONE, cookie=cookie)[0] == 200, "case doesn't matter"
        # From the phone itself, a list without it is refused.
        status, _, body = get(webde, "/api/config", PHONE, cookie=cookie, method="PATCH", body={"tailnet_users": ["someone@else"]})
        assert status == 400 and b"shut out this browser" in body, (status, body)
        status, _, body = get(webde, "/api/config", PHONE, cookie=cookie, method="PATCH", body={"tailscale": False})
        assert status == 400 and b"shut out this browser" in body, (status, body)
        assert get(webde, "/api/me", PHONE, cookie=cookie)[0] == 200
    except BaseException:
        print(webde.output()[-3000:], file=sys.stderr)
        raise
    finally:
        webde.stop()
    shutil.rmtree(folder, ignore_errors=True)
    print("ok")


if __name__ == "__main__":
    main(sys.argv[1])
