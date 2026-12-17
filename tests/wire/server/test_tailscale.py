"""Tailscale, through a fake `tailscale` command: never the machine's own
Tailscale. The fake says the machine is on a tailnet with HTTPS certificates
on, and makes a certificate with openssl when asked for one; WebDE should
serve it to browsers that open the tailnet name, and its own self-signed one
to every other name."""

import json
import os
import pwd
import socket
import ssl
import stat
import time

import pytest

NAME = "box.tail1.ts.net"
USER = pwd.getpwuid(os.getuid()).pw_name
# The server looks every 15 s, and once at start.
NOTICED = 20

FAKE = r"""#!/usr/bin/env python3
import json, os, subprocess, sys
here = {here!r}
args = sys.argv[1:]
with open(os.path.join(here, "calls"), "a") as f:
    f.write(" ".join(args) + "\n")
path = os.path.join(here, "state.json")
state = json.load(open(path))
def save():
    json.dump(state, open(path, "w"))
if args[:2] == ["status", "--json"]:
    print(json.dumps({{
        "Version": "1.0.0-fake", "BackendState": state["backend"], "AuthURL": state.get("auth_url", ""),
        "Self": {{"DNSName": "{name}.", "TailscaleIPs": ["100.70.0.1", "fd7a:115c:a1e0::1"]}},
        "CertDomains": ["{name}"],
        "CurrentTailnet": {{"Name": "tester.github", "MagicDNSEnabled": True}},
        "Peer": {{"phone": {{"CurAddr": "", "Relay": "fra", "TailscaleIPs": ["100.70.0.2"]}}}},
    }}))
elif args[:2] == ["debug", "prefs"]:
    print(json.dumps({{"OperatorUser": state.get("operator", "")}}))
elif args[:1] == ["set"] and args[1].startswith("--operator="):
    if os.environ.get("FAKE_PKEXEC") != "1":
        sys.exit("Access denied: prefs write access denied")
    state["operator"] = args[1].split("=", 1)[1]
    save()
elif args[:2] == ["whois", "--json"]:
    print(json.dumps({{"Node": {{"Name": "phone.tail1.ts.net.", "ComputedName": "phone"}}, "UserProfile": {{"LoginName": "tester@github"}}}}))
elif args[:1] == ["login"]:
    state["auth_url"] = "https://login.tailscale.com/a/fake"
    save()
elif args[:1] == ["cert"]:
    cert, key, name = args[2], args[4], args[5]
    subprocess.run(["openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
                    "-nodes", "-days", "90", "-subj", "/CN=" + name, "-addext", "subjectAltName=DNS:" + name,
                    "-keyout", key, "-out", cert], check=True, capture_output=True)
else:
    sys.exit("fake tailscale: no " + " ".join(args))
"""

# As pkexec, once the password is given: runs the command (as root, it
# would be).
FAKE_PKEXEC = r"""#!/bin/sh
echo "$@" >> {here!r}/pkexec-calls
FAKE_PKEXEC=1 exec "$@"
"""


def write(path, text):
    path.write_text(text)
    path.chmod(path.stat().st_mode | stat.S_IEXEC)


@pytest.fixture
def fake_tailscale(tmp_path):
    """A fake `tailscale` (and `pkexec`), and its state: logged in and
    running, WebDE's user its operator, unless a test says otherwise."""
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    write(bin_dir / "tailscale", FAKE.format(here=str(tmp_path), name=NAME))
    write(bin_dir / "pkexec", FAKE_PKEXEC.format(here=str(tmp_path)))
    (tmp_path / "state.json").write_text(json.dumps({"backend": "Running", "operator": USER}))
    return tmp_path


def start(new_webde, fake):
    webde = new_webde(WEBDE_TAILSCALE="true", PATH=f"{fake / 'bin'}:{os.environ['PATH']}")
    webde.set_up()
    return webde


def state_of(webde, until=None):
    """Tailscale's state as the page sees it (once `until` holds of it)."""
    end = time.time() + NOTICED
    while True:
        reply = webde.request("GET", "/api/tailscale", cookie=webde.owner)
        assert reply.status == 200, reply
        if until is None or until(reply.body):
            return reply.body
        assert time.time() < end, f"not yet: {reply.body}"
        time.sleep(0.3)


def served_cert(port, name):
    """The certificate WebDE gives a browser asking for `name`."""
    tls = ssl.create_default_context()
    tls.check_hostname = False
    tls.verify_mode = ssl.CERT_NONE
    with socket.create_connection(("127.0.0.1", port), timeout=5) as s:
        with tls.wrap_socket(s, server_hostname=name) as t:
            return t.getpeercert(binary_form=True)


def test_the_tailnet_name_gets_tailscales_certificate(new_webde, fake_tailscale):
    webde = start(new_webde, fake_tailscale)
    state = state_of(webde, lambda s: s["cert"] == "ok")
    assert (state["state"], state["name"], state["https"], state["operator"]) == ("running", NAME, True, True)
    assert state["served"] == [], "listening on loopback only, the tailnet doesn't reach it"

    made = open(f"{webde.folder}/config/tls/{NAME}.crt").read()
    assert served_cert(webde.port, NAME) == ssl.PEM_cert_to_DER_cert(made), "the tailnet name gets Tailscale's certificate"
    assert served_cert(webde.port, NAME.upper()) == ssl.PEM_cert_to_DER_cert(made), "whatever its case"
    own = open(f"{webde.folder}/config/tls/cert.pem").read()
    assert served_cert(webde.port, "localhost") == ssl.PEM_cert_to_DER_cert(own), "other names the self-signed one"

    calls = (fake_tailscale / "calls").read_text().splitlines()
    assert sum(c.startswith("cert ") for c in calls) == 1, "fetched once, not at every check"
    assert "serving Tailscale's certificate for " + NAME in webde.output()


def test_setting_up_allow_then_log_in(new_webde, fake_tailscale):
    (fake_tailscale / "state.json").write_text(json.dumps({"backend": "NeedsLogin", "operator": ""}))
    webde = start(new_webde, fake_tailscale)
    state = state_of(webde, lambda s: s["state"] == "needslogin")
    assert (state["operator"], state["cert"], state["user"]) == (False, "none", USER)

    reply = webde.post("/api/tailscale/allow", cookie=webde.owner)
    assert reply.status == 200, reply
    assert f"set --operator={USER}" in (fake_tailscale / "pkexec-calls").read_text(), "through pkexec"
    state_of(webde, lambda s: s["operator"])

    reply = webde.post("/api/tailscale/login", cookie=webde.owner)
    assert (reply.status, reply.body.get("url")) == (200, "https://login.tailscale.com/a/fake"), reply

    # Logged in, in the browser: on to the certificate.
    (fake_tailscale / "state.json").write_text(json.dumps({"backend": "Running", "operator": USER}))
    state_of(webde, lambda s: s["state"] == "running" and s["cert"] == "ok")


def test_the_networks_and_which_this_browser_came_by(own_webde):
    reply = own_webde.request("GET", "/api/networks", cookie=own_webde.owner)
    assert reply.status == 200, reply
    names = [n["name"] for n in reply.body["networks"]]
    assert "lo" not in names, "not loopback"
    assert reply.body["here"] is None and reply.body["listen"] is False, "asked at 127.0.0.1"


def test_off_in_the_tests(own_webde):
    """The other tests' servers never run the real `tailscale`."""
    reply = own_webde.request("GET", "/api/tailscale", cookie=own_webde.owner)
    assert reply.status == 200, reply
    assert reply.body["state"] == "off"
