"""Where WebDE listens: `listen`, and the networks chosen in `networks`,
followed as they change, without a restart. The test chooses loopback (`lo`),
whose ::1 is an address `listen` (127.0.0.1) doesn't cover: no other network
is touched."""

import socket
import time

import pytest

# How long a change may take: the server looks every 3 s.
NOTICED = 8


def status(port, host):
    """The status of a plain request to WebDE at [::1], or None if nothing
    listens there."""
    try:
        with socket.create_connection(("::1", port), timeout=5) as s:
            s.sendall(f"GET / HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n".encode())
            return int(s.recv(64).split()[1])
    except ConnectionRefusedError:
        return None


def soon(check, what):
    end = time.time() + NOTICED
    while not check():
        assert time.time() < end, what
        time.sleep(0.2)


@pytest.fixture
def ipv6():
    try:
        socket.socket(socket.AF_INET6).bind(("::1", 0))
    except OSError:
        pytest.skip("no IPv6 loopback here")


def test_a_network_is_served_once_chosen_and_not_after(own_webde, ipv6):
    port, here = own_webde.port, f"[::1]:{own_webde.port}"
    assert status(port, here) is None, "only `listen` at first"

    reply = own_webde.request("PATCH", "/api/config", {"networks": ["lo"]}, cookie=own_webde.owner)
    assert reply.status == 200, reply
    soon(lambda: status(port, here) == 200, "the network chosen is served, without a restart")
    assert f"listening on [::1]:{port} too" in own_webde.output()
    assert status(port, "attacker.example") == 403, "a loopback address answers only to loopback names"

    reply = own_webde.request("PATCH", "/api/config", {"networks": None}, cookie=own_webde.owner)
    assert reply.status == 200, reply
    soon(lambda: status(port, here) is None, "and no longer once it isn't chosen")
