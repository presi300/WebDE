"""The shell's look, given to apps (src/session/terminals.rs; the Settings
portal is in test_dbus.py)."""

from harness.apps import Probe

COLORS = [f"#{i:02x}{i:02x}{i:02x}" for i in range(16)]
OTHERS = [f"#0000{i:02x}" for i in range(16)]


def is_told(line):
    """What the probe's terminal was sent, in its log."""
    return line.startswith("terminal")


def look(page, **kw):
    page.send({"t": "appearance", "dark": True, "accent": "#8ca0ff"} | kw)


def test_terminals_get_the_scheme_and_their_own_colours_back(page):
    """An open one at once, a new one as it opens, and neither while it's off."""
    first = Probe(page, "first")
    since = first.mark()
    first.do("terminal")
    page.pump(0.5)
    look(page, colors=COLORS, terminals=False)
    page.pump(0.5)
    assert not any(is_told(line) for line in first.lines(since)), "left alone while it's off"

    look(page, colors=COLORS, terminals=True)
    told = first.wait_log(is_told, 5, "the scheme", since)
    assert "]4;0;#000000;1;#080808;2;#0b0b0b" in told and "]10;#050505" in told and "]11;#000000" in told, told

    # Another in the same window (a tab), and one with a window of its own.
    since = first.mark()
    first.do("terminal")
    first.wait_log(is_told, 5, "the scheme in a tab", since)
    second = Probe(page, "second")
    second.do("terminal")
    second.wait_log(is_told, 5, "the scheme in a new terminal")
    page.pump(2)
    assert len([line for line in second.lines() if is_told(line)]) == 1, "told once"

    since = second.mark()
    look(page, colors=OTHERS, terminals=True)
    assert "]11;#000000" in second.wait_log(is_told, 5, "another scheme", since)
    since = second.mark()
    look(page, colors=OTHERS, terminals=False)
    assert "]104;0;1;" in second.wait_log(is_told, 5, "its own colours again", since)
