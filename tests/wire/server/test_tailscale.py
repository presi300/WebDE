"""Tailscale, through a fake `tailscale` command: never the machine's own
Tailscale. The fake says the machine is on a tailnet with HTTPS certificates
on, and makes a certificate with openssl when asked for one; WebDE should
serve it to browsers that open the tailnet name, and its own self-signed one
to every other name."""

import os
import socket
import ssl
import stat
import time

import pytest

NAME = "box.tail1.ts.net"
# The server looks every 15 s, and once at start.
NOTICED = 20

FAKE = r"""#!/usr/bin/env python3
import json, os, subprocess, sys
here = {here!r}
args = sys.argv[1:]
with open(os.path.join(here, "calls"), "a") as f:
    f.write(" ".join(args) + "\n")
if args[:2] == ["status", "--json"]:
    print(json.dumps({{
        "Version": "1.0.0-fake", "BackendState": "Running", "AuthURL": "",
        "Self": {{"DNSName": "{name}.", "TailscaleIPs": ["100.70.0.1", "fd7a:115c:a1e0::1"]}},
        "CertDomains": ["{name}"],
        "CurrentTailnet": {{"Name": "tester.github", "MagicDNSEnabled": True}},
    }}))
elif args[:2] == ["debug", "prefs"]:
    print(json.dumps({{"OperatorUser": {user!r}}}))
elif args[:1] == ["cert"]:
    cert, key, name = args[2], args[4], args[5]
    subprocess.run(["openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
                    "-nodes", "-days", "90", "-subj", "/CN=" + name, "-addext", "subjectAltName=DNS:" + name,
                    "-keyout", key, "-out", cert], check=True, capture_output=True)
else:
    sys.exit("fake tailscale: no " + " ".join(args))
"""


@pytest.fixture
def fake_tailscale(tmp_path):
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    fake = bin_dir / "tailscale"
    user = __import__("pwd").getpwuid(os.getuid()).pw_name
    fake.write_text(FAKE.format(here=str(tmp_path), name=NAME, user=user))
    fake.chmod(fake.stat().st_mode | stat.S_IEXEC)
    return tmp_path


def served_cert(port, name):
    """The certificate WebDE gives a browser asking for `name`."""
    tls = ssl.create_default_context()
    tls.check_hostname = False
    tls.verify_mode = ssl.CERT_NONE
    with socket.create_connection(("127.0.0.1", port), timeout=5) as s:
        with tls.wrap_socket(s, server_hostname=name) as t:
            return t.getpeercert(binary_form=True)


def test_the_tailnet_name_gets_tailscales_certificate(new_webde, fake_tailscale):
    path = f"{fake_tailscale / 'bin'}:{os.environ['PATH']}"
    webde = new_webde(WEBDE_TAILSCALE="true", PATH=path)
    webde.set_up()

    end = time.time() + NOTICED
    while True:
        reply = webde.request("GET", "/api/tailscale", cookie=webde.owner)
        assert reply.status == 200, reply
        state = reply.body
        if state["cert"] == "ok":
            break
        assert time.time() < end, f"no certificate: {state}"
        time.sleep(0.3)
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


def test_off_in_the_tests(own_webde):
    """The other tests' servers never run the real `tailscale`."""
    reply = own_webde.request("GET", "/api/tailscale", cookie=own_webde.owner)
    assert reply.status == 200, reply
    assert reply.body["state"] == "off"
