"""Settings and their layers: built in, the system's defaults, the user's
config.toml, the environment and the command line."""

import os
import tomllib

import pytest


@pytest.fixture
def config(own_webde):
    """The settings of a WebDE, through its API and in its config.toml."""

    class Config:
        def read(self):
            reply = own_webde.get("/api/config", cookie=own_webde.owner)
            assert reply.status == 200, reply
            return reply.body

        def change(self, body):
            return own_webde.request("PATCH", "/api/config", body, cookie=own_webde.owner)

        def stored(self):
            """What's in config.toml ({} without one)."""
            try:
                return read_toml(own_webde.env["WEBDE_CONFIG"])
            except FileNotFoundError:
                return {}

    return Config()


def read_toml(path):
    with open(path, "rb") as f:
        return tomllib.load(f)


def write(path, text):
    with open(path, "w") as f:
        f.write(text)


def test_where_settings_come_from(config):
    info = config.read()
    assert info["sources"]["stream.max_fps"] == "builtin"
    assert info["sources"]["ticket_hours"] == "defaults", "in the system's defaults file"
    assert info["sources"]["listen"] == "env" and "listen" in info["locked"], "set by the environment, so it can't be changed"


def test_changing_and_resetting(config):
    reply = config.change({"stream": {"max_fps": 30}, "ticket_hours": 12})
    assert reply.status == 200, reply
    assert reply.body["effective"]["stream"]["max_fps"] == 30
    assert reply.body["sources"]["stream.max_fps"] == "user"
    assert config.stored() == {"stream": {"max_fps": 30}}, "only what differs from the defaults is kept"

    reply = config.change({"stream": {"max_fps": None}})
    assert reply.status == 200, reply
    assert reply.body["effective"]["stream"]["max_fps"] == 60
    assert reply.body["sources"]["stream.max_fps"] == "builtin"
    assert config.stored() == {}


@pytest.mark.parametrize("change, status", [
    ({"listen": "0.0.0.0:1"}, 409),  # locked by the environment
    ({"nope": 1}, 400),  # no such setting
    ({"shell": {"theme": {"mode": "dark"}}}, 400),  # the shell's have an API of their own
], ids=["locked", "unknown", "shell"])
def test_refused_changes(config, change, status):
    reply = config.change(change)
    assert reply.status == status, reply
    assert config.stored() == {}


def test_shell_defaults(webde):
    """The system can set defaults for each shell, by its name."""
    for path, defaults in (("/api/shell", {"theme": {"mode": "light"}}), ("/api/shell/mine", {"dock": "left"})):
        reply = webde.get(path, cookie=webde.owner)
        assert reply.status == 200 and reply.body["defaults"] == defaults, f"{path}: {reply}"
    assert webde.get("/api/shell/..", cookie=webde.owner).status in (400, 404)
    assert webde.get("/api/shell/Mine", cookie=webde.owner).status == 400, "names are lowercase"


@pytest.fixture
def layers(webde, tmp_path):
    """Environment for `webde --print-config` with a value in each layer."""
    write(tmp_path / "defaults.toml", 'listen = "127.0.0.1:1"\n[keyboard]\nlayout = "de"\n[stream]\nquality = "balanced"\nmax_kbps = 100\n')
    write(tmp_path / "config.toml", 'listen = "127.0.0.1:2"\n[stream]\nquality = "low"\n')
    return {
        "WEBDE_DEFAULTS": str(tmp_path / "defaults.toml"),
        "WEBDE_CONFIG": str(tmp_path / "config.toml"),
        "WEBDE__STREAM__MAX_FPS": "45",
        "WEBDE__STREAM__MAX_KBPS": "200",
    }


def test_layers_in_order(webde, layers):
    printed = webde.command("--print-config", "--max-fps", "50", "--set", "session.xwayland=false", env=layers)
    assert printed.returncode == 0, printed.stderr
    config = tomllib.loads(printed.stdout)
    assert config["keyboard"]["layout"] == "de", "the defaults file over what's built in"
    assert config["stream"]["max_kbps"] == 200, "the system's environment over its defaults file"
    assert config["stream"]["quality"] == "low", "config.toml over the system's defaults"
    assert config["stream"]["max_fps"] == 50 and config["session"]["xwayland"] is False, "the command line over the rest"
    assert config["listen"] == webde.host, "a locked setting isn't changed by config.toml"


@pytest.mark.parametrize("setting, says", [("shell.theme.mode=dark", "shell"), ("nope=1", "no such setting")])
def test_set_refuses(webde, layers, setting, says):
    refused = webde.command("--print-config", "--set", setting, env=layers)
    assert refused.returncode != 0 and says in refused.stderr, refused.stderr


def test_migrating_an_old_config(webde, tmp_path):
    """config.toml once held every setting; only those that differ from the
    defaults stay, and the old file is kept next to it."""
    old = tmp_path / "old.toml"
    write(old, '# WebDE settings (also editable in the settings menu)\n[stream]\nquality = "auto"\nmax_fps = 60\n[keyboard]\nlayout = "fr"\n')
    printed = webde.command("--print-config", env={"WEBDE_CONFIG": str(old)})
    assert printed.returncode == 0, printed.stderr
    assert read_toml(old) == {"keyboard": {"layout": "fr"}}
    assert os.path.exists(f"{old}.bak")


def test_two_pages_change_the_shells_settings(own_webde):
    """Each sends only what it changed, so neither undoes the other."""
    def change(method, what):
        reply = own_webde.request(method, "/api/shell", what, cookie=own_webde.owner)
        assert reply.status == 200, reply
        return reply.body

    first = change("PATCH", {"theme": {"mode": "light", "radius": 4}, "pinned": [1]})
    second = change("PATCH", {"saver": {"minutes": 9}, "theme": {"radius": None}})
    both = {"theme": {"mode": "light"}, "pinned": [1], "saver": {"minutes": 9}}
    assert second["user"] == both, "null goes back to the default"
    assert first["saved"] != second["saved"], "pages can tell that it changed"
    got = own_webde.get("/api/shell", cookie=own_webde.owner).body
    assert (got["user"], got["saved"]) == (both, second["saved"])
    assert own_webde.get("/api/sessions", cookie=own_webde.owner).body["shell_saved"] == second["saved"]
    assert change("PATCH", {"saver": {"minutes": 9}})["saved"] == second["saved"], "nothing new, nothing written"
    assert change("PUT", {"saver": {"minutes": 1}})["user"] == {"saver": {"minutes": 1}}, "PUT replaces all of it"
    assert own_webde.request("PATCH", "/api/shell", b"[1]", cookie=own_webde.owner).status == 400


def test_a_damaged_shell_json_is_kept(own_webde):
    path = f"{own_webde.folder}/config/shell.json"
    with open(path, "w") as f:
        f.write('{"theme": {"mode"')
    assert own_webde.get("/api/shell", cookie=own_webde.owner).body["user"] == {}
    with open(f"{path}.damaged") as f:
        assert f.read() == '{"theme": {"mode"'
    assert "shell.json.damaged" in own_webde.output()
