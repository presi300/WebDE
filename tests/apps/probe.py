#!/usr/bin/env python3
"""A GTK 3 app for tests that does what it's told.

Usage: probe.py DIR [TITLE]

It shows one window (title TITLE, default "probe"; app id `webde-probe`)
with a button, and reads commands, one per line, from the FIFO DIR/ctl (made
if missing). It appends what happens to DIR/log, one line each, so a test can
wait for it. Run it with GDK_BACKEND=x11 to test X11 apps the same way.

Commands:
  unmenu             closes the menu a right click opened (on Wayland an
                     xdg_popup, on X11 an override-redirect window)
  dialog             a dialog window whose parent is the main window
  close-dialog       closes it
  launcher           a small window that places itself and takes every key
                     (on X11: override-redirect, with a keyboard grab); logs
                     "launcher grabbed", then its keys as "launcher <name>"
  close-launcher     closes it
  blink              hides the launcher and shows it again at once; logs
                     "launcher shown" each time the X server shows it
  active             (on X11) logs "active me", "active none" or "active
                     other": which window X11 says is the active one
  screen             logs "screen <w> <h> work <w> <h>": the screen, and the
                     part of it free of bars (on X11; on Wayland, all of it)
  big                a second window that's full screen before it's shown
  close-big          closes it
  maximize, unmaximize, fullscreen, unfullscreen, minimize
  present            asks to come to the front, with no user input behind it
  notify             a notification with a "default" action; when it's
                     clicked, the app comes to the front with the token it's
                     given (as apps should)
  title TEXT         changes the window's title
  quit

Log lines: "ready", "state <flags>" (the window's state as GTK sees it:
maximized, fullscreen, focused, iconified), "size W H", "notified <id>",
"action <name>", "token <token>", "dialog closed", and input reaching the
window: "button <n>" (GTK's numbering: 8 and 9 are back and forward),
"key press|release <keyval name> <modifiers held, comma-separated or ->",
"scroll <dx> <dy>", "scroll stop" (the end of a touchpad scroll), "touch
begin" / "touch end".
"""

import os
import sys

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
from gi.repository import Gdk, Gio, GLib, Gtk  # noqa: E402

DIR = sys.argv[1]
TITLE = sys.argv[2] if len(sys.argv) > 2 else "probe"
os.makedirs(DIR, exist_ok=True)
LOG = open(os.path.join(DIR, "log"), "a", buffering=1)


def log(*a):
    print(*a, file=LOG)


GLib.set_prgname("webde-probe")
win = Gtk.Window(title=TITLE)
win.set_default_size(400, 300)
button = Gtk.Button(label="Probe")
box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, margin=40)
box.pack_start(button, False, False, 0)
win.add(box)
win.connect("destroy", Gtk.main_quit)

menu = Gtk.Menu()
menu.append(Gtk.MenuItem(label="Menu item"))
menu.show_all()
dialog = None


def on_state(_w, e):
    s = e.new_window_state
    flags = []
    for name, bit in (("maximized", Gdk.WindowState.MAXIMIZED), ("fullscreen", Gdk.WindowState.FULLSCREEN),
                      ("focused", Gdk.WindowState.FOCUSED), ("iconified", Gdk.WindowState.ICONIFIED)):
        if s & bit:
            flags.append(name)
    log("state", ",".join(flags) or "normal")


last_size = [None]


def on_configure(_w, e):
    size = (e.width, e.height)
    if size != last_size[0]:
        last_size[0] = size
        log("size", *size)


def on_button(_w, e):
    if e.type == Gdk.EventType.BUTTON_PRESS:
        log("button", e.button)
        # A right click opens the menu, as in real apps (a menu needs the
        # click that opened it).
        if e.button == 3:
            menu.popup_at_pointer(e)
    return False


def on_scroll(_w, e):
    if e.direction == Gdk.ScrollDirection.SMOOTH:
        if e.is_stop:
            log("scroll stop")
        else:
            _, dx, dy = e.get_scroll_deltas()
            log("scroll", round(dx, 2), round(dy, 2))
    return False


def on_touch(_w, e):
    if e.type == Gdk.EventType.TOUCH_BEGIN:
        log("touch begin")
    elif e.type == Gdk.EventType.TOUCH_END:
        log("touch end")
    return False


def on_key(_w, e):
    mods = [n for n, m in (("ctrl", Gdk.ModifierType.CONTROL_MASK), ("shift", Gdk.ModifierType.SHIFT_MASK),
                            ("alt", Gdk.ModifierType.MOD1_MASK)) if e.state & m]
    log("key", "press" if e.type == Gdk.EventType.KEY_PRESS else "release", Gdk.keyval_name(e.keyval), ",".join(mods) or "-")
    return False


win.add_events(Gdk.EventMask.BUTTON_PRESS_MASK | Gdk.EventMask.SCROLL_MASK | Gdk.EventMask.SMOOTH_SCROLL_MASK
               | Gdk.EventMask.TOUCH_MASK)
win.connect("button-press-event", on_button)
win.connect("scroll-event", on_scroll)
win.connect("key-press-event", on_key)
win.connect("key-release-event", on_key)
win.connect("touch-event", on_touch)
win.connect("window-state-event", on_state)
win.connect("configure-event", on_configure)

# Notifications, straight over D-Bus (no .desktop file needed).
bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
pending_token = [None]


def on_signal(_conn, _sender, _path, _iface, name, params):
    if name == "ActivationToken":
        _id, token = params.unpack()
        pending_token[0] = token
        log("token", token)
    elif name == "ActionInvoked":
        _id, action = params.unpack()
        log("action", action)
        if pending_token[0]:
            win.set_startup_id(pending_token[0])
        win.present()


bus.signal_subscribe(None, "org.freedesktop.Notifications", None, "/org/freedesktop/Notifications", None,
                     Gio.DBusSignalFlags.NONE, on_signal)


def notify():
    args = GLib.Variant("(susssasa{sv}i)", ("probe", 0, "", "Probe", "a test notification", ["default", "Open"], {}, -1))
    r = bus.call_sync("org.freedesktop.Notifications", "/org/freedesktop/Notifications", "org.freedesktop.Notifications",
                      "Notify", args, GLib.VariantType("(u)"), Gio.DBusCallFlags.NONE, 5000, None)
    log("notified", r.unpack()[0])


def open_dialog():
    global dialog
    dialog = Gtk.Window(title=f"{TITLE} dialog", transient_for=win)
    dialog.set_default_size(200, 120)
    dialog.add(Gtk.Label(label="a dialog"))
    dialog.connect("destroy", lambda *_: log("dialog closed"))
    dialog.show_all()


def close_dialog():
    if dialog:
        dialog.destroy()


launcher = None


def open_launcher():
    global launcher
    launcher = Gtk.Window(type=Gtk.WindowType.POPUP)
    launcher.set_default_size(200, 60)
    launcher.move(300, 200)
    launcher.add(Gtk.Label(label="a launcher"))
    launcher.connect("key-press-event", lambda _w, e: log("launcher", Gdk.keyval_name(e.keyval)))
    launcher.connect("map-event", lambda _w, _e: log("launcher", "shown"))
    launcher.show_all()
    seat = Gdk.Display.get_default().get_default_seat()
    st = seat.grab(launcher.get_window(), Gdk.SeatCapabilities.KEYBOARD, True, None, None, None)
    log("launcher", "grabbed" if st == Gdk.GrabStatus.SUCCESS else st)


def close_launcher():
    Gdk.Display.get_default().get_default_seat().ungrab()
    launcher.destroy()


def blink():
    w = launcher.get_window()
    w.hide()
    w.show()


def active():
    import ctypes
    from gi.repository import GdkX11
    x = ctypes.CDLL("libX11.so.6")
    x.XOpenDisplay.restype = ctypes.c_void_p
    d = ctypes.c_void_p(x.XOpenDisplay(None))
    x.XDefaultRootWindow.restype = x.XInternAtom.restype = ctypes.c_ulong
    root, atom = x.XDefaultRootWindow(d), x.XInternAtom(d, b"_NET_ACTIVE_WINDOW", 0)
    kind, n, left, value = ctypes.c_ulong(), ctypes.c_ulong(), ctypes.c_ulong(), ctypes.POINTER(ctypes.c_ulong)()
    fmt = ctypes.c_int()
    x.XGetWindowProperty(d, ctypes.c_ulong(root), ctypes.c_ulong(atom), ctypes.c_long(0), ctypes.c_long(1), 0, ctypes.c_ulong(0),
                         ctypes.byref(kind), ctypes.byref(fmt), ctypes.byref(n), ctypes.byref(left), ctypes.byref(value))
    w = value[0] if n.value else 0
    x.XCloseDisplay(d)
    log("active", "none" if not w else "me" if w == GdkX11.X11Window.get_xid(win.get_window()) else "other")


def screen():
    m = Gdk.Display.get_default().get_monitor(0)
    g, a = m.get_geometry(), m.get_workarea()
    log("screen", g.width, g.height, "work", a.width, a.height)


big = None


def open_big():
    global big
    big = Gtk.Window(title="probe big")
    big.fullscreen()
    big.show_all()


COMMANDS = {
    "screen": screen,
    "big": open_big,
    "close-big": lambda: big.destroy(),
    "active": active,
    "blink": blink,
    "launcher": open_launcher,
    "close-launcher": close_launcher,
    "unmenu": menu.popdown,
    "dialog": open_dialog,
    "close-dialog": close_dialog,
    "maximize": win.maximize,
    "unmaximize": win.unmaximize,
    "fullscreen": win.fullscreen,
    "unfullscreen": win.unfullscreen,
    "minimize": win.iconify,
    "present": win.present,
    "notify": notify,
    "quit": Gtk.main_quit,
}


def run(line):
    cmd, _, arg = line.strip().partition(" ")
    if cmd == "title":
        win.set_title(arg)
    elif cmd in COMMANDS:
        COMMANDS[cmd]()
    elif cmd:
        log("unknown", cmd)


ctl = os.path.join(DIR, "ctl")
if not os.path.exists(ctl):
    os.mkfifo(ctl)
# Read and write, so the FIFO never reports end-of-file between writers.
fd = os.open(ctl, os.O_RDWR | os.O_NONBLOCK)
buf = [b""]


def on_ctl(_fd, _cond):
    try:
        buf[0] += os.read(fd, 4096)
    except BlockingIOError:
        return True
    *lines, buf[0] = buf[0].split(b"\n")
    for line in lines:
        run(line.decode())
    return True


GLib.io_add_watch(fd, GLib.PRIORITY_DEFAULT, GLib.IO_IN, on_ctl)
win.show_all()
log("ready")
Gtk.main()
