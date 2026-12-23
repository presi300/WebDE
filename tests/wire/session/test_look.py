"""The shell's look, given to apps (src/session/terminals.rs; the Settings
portal is in test_dbus.py)."""

import os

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


def read(path):
    with open(path) as f:
        return f.read()


def test_gtk_and_kde_apps_get_the_scheme_until_its_turned_off(own_webde):
    """Theirs is what the user's gtk.css says besides, and comes back."""
    page = own_webde.new_session("gtk").connect()
    gtk = f"{own_webde.folder}/xdg-config/gtk-4.0"
    os.makedirs(gtk)
    with open(f"{gtk}/gtk.css", "w") as f:
        f.write("window { color: red; }\n")
    page.spawn(f'echo "$XDG_DATA_DIRS" > {page.folder}/dirs')
    page.until(lambda: os.path.exists(f"{page.folder}/dirs") and read(f"{page.folder}/dirs"), 5, "an app's environment")
    schemes = read(f"{page.folder}/dirs").split(":")[0] + "/color-schemes"

    look(page, colors=COLORS, apps=True)
    page.until(lambda: os.path.exists(f"{schemes}/BreezeLight.colors"), 5, "the KDE scheme")
    assert "[Colors:Window]\nBackgroundNormal=0,0,0\n" in read(f"{schemes}/BreezeDark.colors")
    assert "@define-color window_fg_color #050505;" in read(f"{gtk}/webde.css")
    assert "@define-color accent_color #8ca0ff;" in read(f"{gtk}/../gtk-3.0/webde.css")
    first, own = read(f"{gtk}/gtk.css").splitlines()
    assert first.startswith('@import url("webde.css");') and own == "window { color: red; }"

    # A shell that doesn't know about it leaves it be.
    look(page, colors=COLORS)
    look(page, colors=OTHERS, apps=True)
    page.until(lambda: "#000005" in read(f"{gtk}/webde.css"), 5, "another scheme")
    look(page, colors=OTHERS, apps=False)
    page.until(lambda: not os.path.exists(schemes), 5, "their own again")
    assert read(f"{gtk}/gtk.css") == "window { color: red; }\n"
    assert os.listdir(gtk) == ["gtk.css"] and os.listdir(f"{gtk}/../gtk-3.0") == []


def test_a_gtk_css_from_elsewhere_is_left_alone(own_webde):
    page = own_webde.new_session("gtk").connect()
    gtk = f"{own_webde.folder}/xdg-config/gtk-3.0"
    os.makedirs(gtk)
    with open(f"{page.folder}/theirs.css", "w") as f:
        f.write("/* theirs */")
    os.symlink(f"{page.folder}/theirs.css", f"{gtk}/gtk.css")
    look(page, colors=COLORS, apps=True)
    assert page.expect(lambda m: m.get("t") == "app_colors", 5, "whether it's ours")["gtk_managed"] is True
    page.until(lambda: os.path.exists(f"{gtk}/../gtk-4.0/webde.css"), 5, "the other's")
    assert os.listdir(gtk) == ["gtk.css"] and read(f"{gtk}/gtk.css") == "/* theirs */"


def test_icons_and_font_for_apps(page):
    """Through the Settings portal, and for KDE's in the session's kdeglobals."""
    look(page, icon_theme="Papirus-Dark", font="Noto Serif 14")
    out = f"{page.folder}/settings"
    page.spawn(f'echo "${{XDG_CONFIG_DIRS%%:*}}" > {out}; gdbus call --session --dest org.freedesktop.impl.portal.desktop.webde '
               "--object-path /org/freedesktop/portal/desktop --method org.freedesktop.impl.portal.Settings.ReadAll "
               f"\"['org.gnome.desktop.interface']\" >> {out}; echo done >> {out}")
    page.until(lambda: os.path.exists(out) and read(out).endswith("done\n"), 10, "the portal's settings")
    folder, settings = read(out).splitlines()[:2]
    assert "'icon-theme': <'Papirus-Dark'>" in settings and "'font-name': <'Noto Serif 14'>" in settings, settings
    assert "[Icons]\nTheme=Papirus-Dark\n" in read(f"{folder}/kdeglobals")
    look(page)
    page.until(lambda: not os.path.exists(f"{folder}/kdeglobals"), 5, "KDE's own again")
