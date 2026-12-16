"""Serving another shell from a folder (shell_dir)."""

import subprocess

import pytest


@pytest.fixture
def shell(tmp_path):
    """The smallest shell there is, and next to it a file that isn't its."""
    folder = tmp_path / "shell"
    (folder / "assets").mkdir(parents=True)
    (folder / "index.html").write_text("<!doctype html><title>test shell</title>")
    (folder / "assets/app-1.js").write_text("console.log(1)")
    (tmp_path / "secret.txt").write_text("not served")
    return folder


def test_serves_the_folder(new_webde, shell):
    webde = new_webde(WEBDE_SHELL_DIR=str(shell))
    reply = webde.get("/")
    assert reply.status == 200 and "test shell" in reply.body
    reply = webde.get("/assets/app-1.js")
    assert reply.status == 200 and reply.raw == b"console.log(1)"
    assert "javascript" in reply.headers["Content-Type"]
    assert "immutable" in reply.headers["Cache-Control"], "files in assets/ have their version in their name"
    assert webde.get("/api/ping").status == 200, "the API is still there"
    for outside in ("/../secret.txt", "/assets/../../secret.txt", "/%2e%2e/secret.txt"):
        assert webde.get(outside).status == 404, outside


def test_refuses_a_folder_that_is_not_a_shell(webde, shell):
    # (Its address is taken, but it doesn't get that far.)
    env = {**webde.env, "WEBDE_SHELL_DIR": str(shell / "assets")}
    started = subprocess.run([webde.binary], env=env, capture_output=True, text=True, timeout=30)
    assert started.returncode != 0 and "index.html" in started.stderr, started.stderr
