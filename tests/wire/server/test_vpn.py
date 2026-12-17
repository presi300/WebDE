"""VPN connections through NetworkManager, with a fake `nmcli`: never the
machine's own network. The fake keeps its connections in a JSON file and
logs every call."""

import json
import os
import stat

import pytest

UUID_WG = "11111111-2222-3333-4444-555555555555"
UUID_VPN = "66666666-7777-8888-9999-000000000000"
UUID_NEW = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"

FAKE = r"""#!/usr/bin/env python3
import json, os, stat, sys
here = {here!r}
args = sys.argv[1:]
with open(os.path.join(here, "calls"), "a") as f:
    f.write(" ".join(args) + "\n")
path = os.path.join(here, "state.json")
conns = json.load(open(path))
def esc(s):
    return s.replace("\\", "\\\\").replace(":", "\\:")
def find(uuid):
    c = [c for c in conns if c["uuid"] == uuid]
    if not c:
        sys.exit("Error: unknown connection '" + uuid + "'.")
    return c[0]
if args[:3] == ["-t", "-f", "NAME,UUID,TYPE,DEVICE,STATE"]:
    for c in conns:
        print(":".join([esc(c["name"]), c["uuid"], c["type"], c["device"], c["state"]]))
elif args[:2] == ["-g", "connection.interface-name"]:
    print(find(args[-1])["ifname"])
elif args[:2] == ["connection", "up"]:
    c = find(args[3]); c["device"], c["state"] = c["ifname"] or "tun0", "activated"
elif args[:2] == ["connection", "down"]:
    c = find(args[3]); c["device"], c["state"] = "", ""
elif args[:2] == ["connection", "delete"]:
    find(args[3]); conns = [c for c in conns if c["uuid"] != args[3]]
elif args[:2] == ["connection", "import"]:
    file = args[-1]
    mode = stat.S_IMODE(os.stat(file).st_mode)
    with open(os.path.join(here, "imported"), "w") as f:
        f.write(open(file).read() + "\nmode=" + oct(mode))
    name = os.path.basename(file)[:-5]
    conns.append({{"name": name, "uuid": "{new}", "type": "wireguard", "device": name, "state": "activated", "ifname": name}})
    print("Connection '" + name + "' ({new}) successfully added.")
elif args[:2] == ["connection", "modify"]:
    find(args[3])
else:
    sys.exit("fake nmcli: no " + " ".join(args))
json.dump(conns, open(path, "w"))
"""

CONNS = [
    {"name": "Home: wg", "uuid": UUID_WG, "type": "wireguard", "device": "", "state": "", "ifname": "wg-home"},
    {"name": "Work", "uuid": UUID_VPN, "type": "vpn", "device": "tun0", "state": "activated", "ifname": ""},
    {"name": "Wired connection 1", "uuid": "99999999-9999-9999-9999-999999999999", "type": "802-3-ethernet", "device": "enp1s0", "state": "activated", "ifname": ""},
]

CONF = "[Interface]\nPrivateKey = aGVsbG8=\nAddress = 10.7.0.2/32\n\n[Peer]\nPublicKey = d29ybGQ=\nAllowedIPs = 10.7.0.0/24\nEndpoint = example.org:51820\n"


@pytest.fixture
def fake_nmcli(tmp_path):
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    fake = bin_dir / "nmcli"
    fake.write_text(FAKE.format(here=str(tmp_path), new=UUID_NEW))
    fake.chmod(fake.stat().st_mode | stat.S_IEXEC)
    (tmp_path / "state.json").write_text(json.dumps(CONNS))
    return tmp_path


@pytest.fixture
def webde(new_webde, fake_nmcli):
    server = new_webde(WEBDE_NETWORK_MANAGER="true", PATH=f"{fake_nmcli / 'bin'}:{os.environ['PATH']}")
    server.set_up()
    return server


def vpns(webde):
    reply = webde.get("/api/vpns", cookie=webde.owner)
    assert reply.status == 200, reply
    return {v["name"]: v for v in reply.body["vpns"]}


def test_the_vpns_are_listed_connected_and_disconnected(webde, fake_nmcli):
    listed = vpns(webde)
    assert sorted(listed) == ["Home: wg", "Work"], "VPNs only, a : in a name kept"
    assert (listed["Home: wg"]["interface"], listed["Home: wg"]["state"]) == ("wg-home", ""), "WireGuard's interface while not connected"
    assert (listed["Work"]["interface"], listed["Work"]["state"], listed["Work"]["kind"]) == ("tun0", "activated", "vpn")

    assert webde.post(f"/api/vpns/{UUID_WG}/up", cookie=webde.owner).status == 200
    assert vpns(webde)["Home: wg"]["state"] == "activated"
    assert webde.post(f"/api/vpns/{UUID_VPN}/down", cookie=webde.owner).status == 200
    assert vpns(webde)["Work"]["state"] == ""

    reply = webde.request("DELETE", f"/api/vpns/{UUID_VPN}", cookie=webde.owner)
    assert reply.status == 200, reply
    assert "Work" not in vpns(webde)


def test_nmcli_is_never_given_an_option_for_a_connection(webde, fake_nmcli):
    reply = webde.post("/api/vpns/--help/up", cookie=webde.owner)
    assert reply.status == 500, reply
    calls = fake_nmcli / "calls"
    assert not calls.exists() or "--help" not in calls.read_text()


def test_a_wireguard_file_is_imported_not_connected(webde, fake_nmcli):
    reply = webde.post("/api/vpns/import", {"name": "wg-new", "conf": CONF}, cookie=webde.owner)
    assert (reply.status, reply.body.get("uuid")) == (200, UUID_NEW), reply
    imported = (fake_nmcli / "imported").read_text()
    assert "PrivateKey = aGVsbG8=" in imported and imported.endswith("mode=0o600"), "the key readable by WebDE's user only"
    assert not os.listdir(f"{webde.folder}/run/vpn-import"), "and the file gone after"
    calls = (fake_nmcli / "calls").read_text()
    assert f"connection modify uuid {UUID_NEW} connection.autoconnect no" in calls
    assert vpns(webde)["wg-new"]["state"] == "", "not left connected"

    for name, conf in [("a name", CONF), ("wg-x", "not a wireguard file")]:
        reply = webde.post("/api/vpns/import", {"name": name, "conf": conf}, cookie=webde.owner)
        assert reply.status == 400, (name, reply)


def test_off_in_the_tests(own_webde):
    """The other tests' servers never run the real `nmcli`."""
    reply = own_webde.get("/api/vpns", cookie=own_webde.owner)
    assert reply.status == 409, reply
