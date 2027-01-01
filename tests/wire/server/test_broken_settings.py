"""Settings that can't be read (a typing mistake in config.toml, a password
file that's gone) change nothing about who may come in and what's served."""

import os

import pytest

from harness.server import PASSWORD
from harness.wait import until

BROKEN = "networks = [\n"


@pytest.fixture
def config(own_webde):
    """Writes the test's config.toml."""
    def write(text):
        with open(f"{own_webde.folder}/config/config.toml", "w") as f:
            f.write(text)
    return write


def kiosk(webde):
    """A kiosk, which starts locked; its cookie."""
    token = webde.command("--kiosk-token").stdout.strip()
    return webde.log_in(f"/login?t={token}&to=kiosk")


def unlock(webde, cookie, password):
    return webde.post("/api/unlock", {"password": password}, cookie=cookie)


def test_a_password_in_the_config_stays_one(own_webde, config):
    with open(f"{own_webde.folder}/secret", "w") as f:
        f.write("from the config\n")
    config(f'password_file = "{own_webde.folder}/secret"\n')
    assert own_webde.login_state(own_webde.owner) == "locked", "another password: unlock again"
    assert unlock(own_webde, own_webde.owner, "from the config").status == 200
    locked = kiosk(own_webde)

    config(BROKEN)
    assert own_webde.login_state(own_webde.owner) == "ok", "nothing changed"
    assert own_webde.login_state(locked) == "locked"
    assert unlock(own_webde, locked, PASSWORD).status == 403, "the password from before doesn't count again"
    assert unlock(own_webde, locked, "from the config").status == 200
    assert "the settings can't be read" in own_webde.output()


def test_a_password_file_that_is_gone_is_no_first_start(own_webde, config):
    secret = f"{own_webde.folder}/secret"
    with open(secret, "w") as f:
        f.write("from the config\n")
    config(f'password_file = "{secret}"\n')
    assert unlock(own_webde, own_webde.owner, "from the config").status == 200
    locked = kiosk(own_webde)

    os.rename(secret, f"{secret}.away")
    assert own_webde.login_state(locked) == "locked", "not asked for a first password"
    assert own_webde.post("/api/password", {"new": "chosen by anyone"}, cookie=locked).status in (401, 409)
    for _ in range(6):
        reply = unlock(own_webde, locked, PASSWORD)
        assert reply.status == 503 and "can’t read its password" in reply.body["error"], reply
    os.rename(f"{secret}.away", secret)
    assert own_webde.login_state(own_webde.owner) == "ok", "the same password again isn't a change"
    assert unlock(own_webde, locked, "from the config").status == 200, "and trying meanwhile cost nothing"


def test_logging_in_meanwhile_locks_nobody(own_webde, config):
    """A login link used while config.toml can't be read."""
    link = own_webde.login_link()
    with open(f"{own_webde.folder}/secret", "w") as f:
        f.write("from the config\n")
    config(f'password_file = "{own_webde.folder}/secret"\n')
    assert unlock(own_webde, own_webde.owner, "from the config").status == 200
    config(BROKEN)
    other = own_webde.log_in(link)
    assert own_webde.login_state(other) == "ok"
    assert own_webde.login_state(own_webde.owner) == "ok"


def test_a_damaged_password_json_locks_nobody_new(own_webde):
    """After a restart too, when the server can't know what was in it."""
    link = own_webde.login_link()
    other = own_webde.log_in(link)
    path = f"{own_webde.folder}/config/password.json"
    # Changed from one device: the other one locks.
    assert own_webde.post("/api/password", {"current": PASSWORD, "new": "another password"}, cookie=own_webde.owner).status == 200
    with open(path) as f:
        whole = f.read()
    with open(path, "w") as f:
        f.write(whole[:20])
    own_webde.stop()
    own_webde.start()
    assert own_webde.login_state(own_webde.owner) == "ok", "open before, and still"
    assert own_webde.login_state(other) == "locked", "locked before, and still"
    assert unlock(own_webde, other, "another password").status == 503
    with open(path, "w") as f:
        f.write(whole)
    assert own_webde.login_state(own_webde.owner) == "ok"
    assert unlock(own_webde, other, "another password").status == 200


def test_the_networks_stay_served(own_webde, config):
    config('networks = ["lo"]\n')
    until(lambda: f"listening on [::1]:{own_webde.port} too" in own_webde.output(), 8, "the network to be served")
    config(BROKEN)
    until(lambda: "the settings can't be read" in own_webde.output(), 8, "the mistake to be noticed")
    with pytest.raises(AssertionError):
        until(lambda: "no longer listening" in own_webde.output(), 4, "(it mustn't)")
