"""`webde --menuconfig`, in a terminal of its own. The commands it runs are stand-ins that write
down how they were called: nothing of this computer's is asked or changed."""

import fcntl
import os
import pty
import re
import select
import struct
import subprocess
import termios
import time
import tomllib

import pytest

# Each writes itself down first; then some answer.
COMMANDS = {
    "sudo": 'exec "$@"',
    "ufw": "",
    "systemctl": 'case "$*" in *is-enabled*) echo disabled; exit 1;; *is-active*firewalld) echo active;; *is-active*) echo inactive; exit 3;; esac',
    "firewall-cmd": "",
    "tailscale": 'case "$1" in status) echo \'{"BackendState":"NeedsLogin"}\';; debug) echo "{}";; esac',
}
ROWS, COLUMNS = 30, 100
ASKED = ("is-enabled", "is-active", "status", "debug")


class Terminal:
    def __init__(self, args, env):
        self.master, slave = pty.openpty()
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", ROWS, COLUMNS, 0, 0))
        self.process = subprocess.Popen(args, stdin=slave, stdout=slave, stderr=slave, env=env, start_new_session=True)
        os.close(slave)
        self.output = ""

    def screen(self):
        """What the menu shows: it only prints what changed, each at its place."""
        rows, row, column = [[" "] * COLUMNS for _ in range(ROWS)], 0, 0
        for move, final, char in re.findall(r"\x1b\[([\d;?]*)([A-Za-z])|([^\x1b])", self.output):
            if final == "H":
                row, column = (int(n) - 1 for n in (move or "1;1").split(";"))
            elif char == "\n":
                row, column = min(row + 1, ROWS - 1), 0
            elif char >= " " and column < COLUMNS:
                rows[row][column] = char
                column += 1
        return "\n".join("".join(r).rstrip() for r in rows)

    def wait(self, text, seconds=15):
        """Read until `text` is there."""
        end = time.time() + seconds
        while text not in self.screen() and text not in self.output:
            assert time.time() < end, f"no {text!r} in:\n{self.screen()}"
            if select.select([self.master], [], [], 0.2)[0]:
                try:
                    self.output += os.read(self.master, 65536).decode(errors="replace")
                except OSError:  # (it ended)
                    assert text in self.output, self.output[-3000:]

    def press(self, keys, then=None):
        os.write(self.master, keys.encode())
        if then:
            self.wait(then)


@pytest.fixture
def menu(request, tmp_path):
    folder = tmp_path / "bin"
    folder.mkdir()
    log = tmp_path / "commands"
    log.touch()
    for name, does in COMMANDS.items():
        script = folder / name
        script.write_text(f'#!/bin/sh\necho "{name} $*" >> {log}\n{does}\n')
        script.chmod(0o755)
    config = tmp_path / "webde" / "config.toml"
    config.parent.mkdir()
    # (A port nothing answers on; WebDE's usual one may be the developer's own.)
    config.write_text('listen = "127.0.0.1:1"\n')
    env = {"PATH": str(folder), "HOME": str(tmp_path), "TERM": "xterm-256color", "WEBDE_OS_RELEASE": "/dev/null",
           "WEBDE_CONFIG": str(config), "XDG_STATE_HOME": str(tmp_path / "state")}
    terminal = Terminal([request.config.getoption("--binary"), "--menuconfig"], env)
    terminal.config = config
    terminal.commands = lambda: [c for c in log.read_text().splitlines() if not any(a in c for a in ASKED)]
    terminal.wait("Start WebDE")
    yield terminal
    if terminal.process.poll() is None:
        terminal.process.kill()
    terminal.process.wait()
    os.close(terminal.master)


DOWN, ENTER, CLEAR = "\x1b[B", "\r", "\x15"


def test_it_sets_webde_up(menu):
    # How it starts: as a service.
    menu.press(ENTER)
    menu.press(ENTER, "As a service")
    menu.press(DOWN + DOWN + ENTER)
    # A password, typed twice.
    menu.press("\t" + DOWN + ENTER)
    menu.press(ENTER, "New password")
    menu.press("correct horse" + ENTER, "again")
    menu.press("correct horse" + ENTER)
    # The address, and the firewall.
    menu.press("\t" + DOWN + ENTER)
    menu.press(ENTER)
    menu.press(CLEAR + "0.0.0.0:2" + ENTER)
    menu.press(DOWN + DOWN + ENTER)
    assert menu.commands() == [], "nothing happens before it's saved"
    assert "listen = \"127.0.0.1:1\"" in menu.config.read_text()

    menu.press("s", "Save these changes?")
    menu.press(ENTER, "webde --login-link")
    assert menu.process.wait(10) == 0
    settings = tomllib.loads(menu.config.read_text())
    assert settings == {"listen": "0.0.0.0:2"}
    saved = (menu.config.parent / "password.json").read_text()
    assert "argon2id" in saved and "correct horse" not in saved
    ran = [c for c in menu.commands() if not c.startswith("sudo ")]
    user = subprocess.run(["id", "-un"], capture_output=True, text=True, check=True).stdout.strip()
    assert ran == ["firewall-cmd --permanent --add-port=2/tcp", "firewall-cmd --reload", f"systemctl enable --now webde@{user}"]
    assert len(menu.commands()) == 6, "each of them through sudo"


def test_quitting_changes_nothing(menu):
    before = menu.config.read_text()
    menu.press(ENTER)
    menu.press(DOWN * 4 + ENTER)
    menu.press("q", "Quit without saving")
    menu.press("y", "Nothing was changed")
    assert menu.process.wait(10) == 0
    assert menu.config.read_text() == before and menu.commands() == []


def test_it_needs_a_terminal(webde):
    refused = webde.command("--menuconfig")
    assert refused.returncode == 1 and "needs a terminal" in refused.stderr


def test_it_ends_with_its_terminal(menu):
    """It read on from one that was gone, with all of a processor core."""
    os.close(menu.master)
    menu.master = os.open("/dev/null", os.O_RDONLY)  # (closed again after the test)
    assert menu.process.wait(5) != 0
