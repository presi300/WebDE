"""Login services (WebDE-auth): pairing with one, the tickets it logs
browsers in with, and which tickets are refused. A stand-in signs them
(crates/webde-ticket's fake_auth example; that crate's own tests have the
expired ones)."""

import json
import subprocess
import time

import pytest

from harness import ROOT
from harness.wait import until
from test_login import REMOTE


class Service:
    """A login service paired (or not yet) with `webde`."""

    def __init__(self, webde, name="auth"):
        self.webde = webde
        self.name = name
        self.instance = None

    def run(self, *args):
        """What the stand-in prints (its key is kept in a file)."""
        program = f"{ROOT}/target/release/examples/fake_auth"
        made = subprocess.run([program, f"{self.webde.folder}/{self.name}.key", *args], capture_output=True, text=True, timeout=30)
        assert made.returncode == 0, made.stderr
        return made.stdout.strip()

    def pair(self):
        reply = self.webde.post("/api/login-services", cookie=self.webde.owner)
        assert reply.status == 200, reply
        code = reply.body["code"]
        asked = self.run("pair", code, self.name, "https://auth.example")
        reply = self.webde.post("/api/pair", asked, headers=REMOTE)
        assert reply.status == 200, reply
        self.instance = self.run("check", code, self.name, "https://auth.example", json.dumps(reply.body))
        return asked

    def ticket(self, device="d1", instance=None):
        return self.run("ticket", instance or self.instance, "anna", device)

    def log_in(self, ticket):
        return self.webde.get(f"/login?ticket={ticket}", headers=REMOTE)

    def cookie(self, ticket):
        reply = self.log_in(ticket)
        assert reply.status == 303, reply
        return reply.headers["Set-Cookie"].split(";")[0]


@pytest.fixture
def service(own_webde):
    paired = Service(own_webde)
    paired.asked = paired.pair()
    # (Tickets from the second the server started in are refused too.)
    time.sleep(1)
    return paired


def refused(reply, why):
    assert reply.status == 403 and why in str(reply.body), reply
    assert reply.headers["Set-Cookie"] is None


def test_a_ticket_logs_in_once(service):
    ticket = service.ticket()
    assert service.webde.login_state(service.cookie(ticket), headers=REMOTE) == "ok"
    refused(service.log_in(ticket), "already been used")


def test_tickets_that_are_refused(service):
    webde = service.webde
    refused(service.log_in(service.ticket(instance="another")), "didn’t accept")
    refused(service.log_in("x.y"), "didn’t accept")
    # Signed by someone else, or changed on the way.
    stranger = Service(webde, "stranger")
    refused(service.log_in(stranger.ticket(instance=service.instance)), "didn’t accept")
    ticket = service.ticket()
    middle = len(ticket) // 3
    changed = ticket[:middle] + ("A" if ticket[middle] != "A" else "B") + ticket[middle + 1:]
    refused(service.log_in(changed), "didn’t accept")
    # A message to log out is no ticket.
    refused(service.log_in(json.loads(service.run("drop", service.instance, "d1"))["token"]), "not a login ticket")


def test_a_ticket_from_before_a_restart_is_refused(service):
    """Which ones were used isn't kept."""
    ticket = service.ticket()
    service.cookie(ticket)
    service.webde.stop()
    service.webde.start()
    refused(service.log_in(ticket), "before WebDE started")


def test_pairing_takes_the_code(service):
    webde = service.webde
    assert webde.post("/api/pair", service.asked, headers=REMOTE).status == 403, "a code works once"
    # Another service with a code it made up.
    made_up = json.loads(service.asked) | {"name": "stranger"}
    assert webde.post("/api/pair", made_up, headers=REMOTE).status == 403
    assert len(webde.get("/api/devices", cookie=webde.owner).body["services"]) == 1


def test_unpairing_logs_its_devices_out(service):
    webde = service.webde
    cookie = service.cookie(service.ticket())
    late = service.ticket("d2")
    page = webde.new_session().connect(cookie=cookie)
    services = webde.get("/api/devices", cookie=webde.owner).body["services"]
    assert webde.request("DELETE", f"/api/login-services/{services[0]['id']}", cookie=webde.owner).status == 200
    assert webde.login_state(cookie, headers=REMOTE) == "login"
    refused(service.log_in(late), "didn’t accept")
    page.close()


def test_the_service_logs_a_device_out(service):
    webde = service.webde
    cookie, other = service.cookie(service.ticket("d1")), service.cookie(service.ticket("d2"))
    # Not one that only says so.
    stranger = Service(webde, "stranger")
    assert webde.post("/api/auth/drop", stranger.run("drop", service.instance, "d1"), headers=REMOTE).status == 403
    assert webde.login_state(cookie, headers=REMOTE) == "ok"
    assert webde.post("/api/auth/drop", service.run("drop", service.instance, "d1"), headers=REMOTE).status == 200
    assert webde.login_state(cookie, headers=REMOTE) == "login"
    assert webde.login_state(other, headers=REMOTE) == "ok"


def test_a_login_that_ended_loses_its_connections(service):
    """It isn't only refused from then on: a page left open is cut off."""
    webde = service.webde
    cookie = service.cookie(service.ticket())
    webde.stop()
    path = f"{webde.folder}/config/devices.json"
    with open(path) as f:
        devices = json.load(f)
    for device in devices:
        if device["kind"] == "ticket":
            device["expires"] = int(time.time()) + 12
    with open(path, "w") as f:
        json.dump(devices, f)
    webde.start()
    session = webde.new_session()
    page = session.connect(cookie=cookie)
    assert len(session.info()["viewers"]) == 1
    until(lambda: session.info()["viewers"] == [], 40, "the page to be cut off")
    assert webde.login_state(cookie, headers=REMOTE) == "login"
    page.close()
