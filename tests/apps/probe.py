#!/usr/bin/env python3
"""A GTK 3 app for tests that does what it's told.

Usage: probe.py DIR [TITLE]

It shows one window (title TITLE, default "probe"; app id `webde-probe`)
with a button, and reads commands, one per line, from the FIFO DIR/ctl (made
if missing). It appends what happens to DIR/log, one line each, so a test can
wait for it. Run it with GDK_BACKEND=x11 to test X11 apps the same way, and
with PROBE_CLASS set for another X11 class than GTK's (Wine's end in ".exe").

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
  xid                (on X11) logs "xid HEX", the window's number
  screen             logs "screen <w> <h> work <w> <h>": the screen, and the
                     part of it free of bars (on X11; on Wayland, all of it)
  monitors           logs "monitors" and each one's "<x>,<y>,<w>,<h>", with a
                     "*" after the primary one's (on X11)
  scale              logs "scale <n> <dpi>": how many times bigger GTK draws,
                     and how big letters are with that (dots per inch)
  pointer            logs "pointer <x> <y> window <x> <y>": where the pointer
                     and the window's corner are on the screen
  capture            (on X11) keeps the mouse inside the window, its cursor
                     hidden, as games do; logs "capture <0 if it worked>",
                     then how far it moves, "moved <dx> <dy>", as it does
  stripes            a second window of black and white lines, each one
                     pixel of the screen wide
  close-stripes      closes it
  big                a second window that's full screen before it's shown
  close-big          closes it
  swap               hides the main window and opens the one `big` does, as
                     games do to go full screen
  maximize, unmaximize, fullscreen, unfullscreen, minimize
  present [TOKEN]    asks to come to the front, with no user input behind it
                     or with an activation token
  notify             a notification with a "default" action; when it's
                     clicked, the app comes to the front with the token it's
                     given (as apps should)
  copy               copies formatted text: "bold word", and as HTML
                     "<b>bold</b> word" (after a click or key in the window)
  files URI…         from now on, dragging in the window drags those files
                     (or links); logs "drag begins", and "drag ends"
                     or "drag fails" (dropped on nothing)
  entry TEXT         a window ("entry") with a text field, TEXT in it and the
                     caret at its end; logs "text <all of it>" when it
                     changes (a "|" where the caret is)
  terminal           a terminal, but for its window: a pty with a program in
                     it; logs what's written to it, "terminal <it, quoted>"
  hang SECONDS       does nothing at all for so long, as a busy app
  title TEXT         changes the window's title
  quit

Log lines: "ready", "state <flags>" (the window's state as GTK sees it:
maximized, fullscreen, focused, iconified), "size W H", "notified <id>",
"dropped <uri>…" (files), "action <name>", "token <token>", "dialog closed", and input reaching the
window: "button <n>" (GTK's numbering: 8 and 9 are back and forward),
"key press|release <keyval name> <modifiers held, comma-separated or ->",
"scroll <dx> <dy>", "scroll stop" (the end of a touchpad scroll), "touch
begin" / "touch end" / "touch cancel".
"""

import fcntl
import os
import subprocess
import sys
import termios
import time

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
if "PROBE_CLASS" in os.environ:
    Gdk.set_program_class(os.environ["PROBE_CLASS"])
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
    elif e.type == Gdk.EventType.TOUCH_CANCEL:
        log("touch cancel")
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


def copy():
    Gtk.selection_owner_set(win, Gdk.SELECTION_CLIPBOARD, Gtk.get_current_event_time())
    # (After taking the clipboard: under Wayland, adding them is what copies.)
    Gtk.selection_clear_targets(win, Gdk.SELECTION_CLIPBOARD)
    for target, kind in (("UTF8_STRING", COPIED_TEXT), ("text/plain;charset=utf-8", COPIED_TEXT), ("text/html", COPIED_HTML)):
        Gtk.selection_add_target(win, Gdk.SELECTION_CLIPBOARD, Gdk.Atom.intern(target, False), kind)


def on_copied(_win, data, info, _time):
    """Whoever pastes wants what "copy" copied."""
    if info == COPIED_HTML:
        data.set(data.get_target(), 8, b"<b>bold</b> word")
    else:
        data.set_text("bold word", -1)


COPIED_TEXT, COPIED_HTML = 0, 1
win.connect("selection-get", on_copied)

# Files can be dropped on it.
win.drag_dest_set(Gtk.DestDefaults.ALL, [], Gdk.DragAction.COPY)
win.drag_dest_add_uri_targets()
win.connect("drag-data-received", lambda _w, _context, _x, _y, data, _info, _time: log("dropped", *data.get_uris()))



def files(uris):
    win.drag_source_set(Gdk.ModifierType.BUTTON1_MASK, [], Gdk.DragAction.COPY)
    win.drag_source_add_uri_targets()
    win.connect("drag-data-get", lambda _w, _context, data, _info, _time: data.set_uris(uris))
    win.connect("drag-begin", lambda *_: log("drag begins"))
    win.connect("drag-end", lambda *_: log("drag ends"))
    # (False: GTK may show the icon going back.)
    win.connect("drag-failed", lambda *_: log("drag fails") or False)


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


def entry(text):
    global field
    w, field = Gtk.Window(title="entry"), Gtk.Entry(text=text)
    w.set_default_size(300, 80)
    w.add(field)

    def tell(*_):
        at = field.get_position()
        log("text", field.get_text()[:at] + "|" + field.get_text()[at:])

    # (Once the caret has moved too.)
    field.connect("changed", lambda *_: GLib.idle_add(tell))
    w.show_all()
    field.grab_focus()
    field.set_position(-1)


def xid():
    from gi.repository import GdkX11
    return GdkX11.X11Window.get_xid(win.get_window())


def screen():
    m = Gdk.Display.get_default().get_monitor(0)
    g, a = m.get_geometry(), m.get_workarea()
    log("screen", g.width, g.height, "work", a.width, a.height)


def scale():
    times = win.get_scale_factor()
    log("scale", times, Gtk.Settings.get_default().get_property("gtk-xft-dpi") * times // 1024)


def pointer():
    _, x, y = Gdk.Display.get_default().get_default_seat().get_pointer().get_position()
    _, left, top = win.get_window().get_origin()
    log("pointer", x, y, "window", left, top)


def capture():
    """With Xlib: GTK can't keep the pointer in a window."""
    import ctypes as c
    from gi.repository import GdkX11
    x = c.CDLL("libX11.so.6")
    x.XOpenDisplay.restype = c.c_void_p
    for make in (x.XCreateBitmapFromData, x.XCreatePixmapCursor):
        make.restype = c.c_ulong
    d, xid = c.c_void_p(x.XOpenDisplay(None)), c.c_ulong(GdkX11.X11Window.get_xid(win.get_window()))
    blank, black = c.c_ulong(x.XCreateBitmapFromData(d, xid, b"\0", 1, 1)), (c.c_char * 16)()
    cursor = c.c_ulong(x.XCreatePixmapCursor(d, blank, blank, black, black, 0, 0))
    moves = 1 << 6  # PointerMotionMask
    log("capture", x.XGrabPointer(d, xid, 0, moves, 1, 1, xid, cursor, c.c_ulong(0)))
    width, height = win.get_window().get_width() * win.get_scale_factor(), win.get_window().get_height() * win.get_scale_factor()
    middle = (width // 2, height // 2)

    def look():
        # As old games do: look where it is, and put it back in the middle.
        root, child, rx, ry, wx, wy, mask = c.c_ulong(), c.c_ulong(), c.c_int(), c.c_int(), c.c_int(), c.c_int(), c.c_uint()
        x.XQueryPointer(d, xid, *(c.byref(v) for v in (root, child, rx, ry, wx, wy, mask)))
        if (wx.value, wy.value) != middle:
            log("moved", wx.value - middle[0], wy.value - middle[1])
            x.XWarpPointer(d, c.c_ulong(0), xid, 0, 0, 0, 0, *middle)
            x.XFlush(d)
        return True

    x.XWarpPointer(d, c.c_ulong(0), xid, 0, 0, 0, 0, *middle)
    x.XFlush(d)
    GLib.timeout_add(20, look)


stripes = None


def open_stripes():
    global stripes

    def draw(area, cr):
        one = 1 / area.get_scale_factor()
        cr.set_source_rgb(1, 1, 1)
        cr.paint()
        cr.set_source_rgb(0, 0, 0)
        for i in range(area.get_allocated_width() * area.get_scale_factor() // 2):
            cr.rectangle(2 * i * one, 0, one, area.get_allocated_height())
        cr.fill()

    stripes = Gtk.Window(title=f"{TITLE} stripes")
    stripes.set_default_size(301, 201)
    area = Gtk.DrawingArea()
    area.connect("draw", draw)
    stripes.add(area)
    stripes.show_all()


def monitors():
    display = Gdk.Display.get_default()
    found = []
    for i in range(display.get_n_monitors()):
        monitor = display.get_monitor(i)
        g = monitor.get_geometry()
        found.append(f"{g.x},{g.y},{g.width},{g.height}{'*' if monitor.is_primary() else ''}")
    log("monitors", *found)


big = None


def open_big():
    global big
    big = Gtk.Window(title="probe big")
    big.fullscreen()
    big.show_all()


COMMANDS = {
    "screen": screen,
    "scale": scale,
    "pointer": pointer,
    "monitors": monitors,
    "capture": capture,
    "stripes": open_stripes,
    "close-stripes": lambda: stripes.destroy(),
    "big": open_big,
    "close-big": lambda: big.destroy(),
    "swap": lambda: (win.hide(), GLib.timeout_add(300, open_big)),
    "active": active,
    "xid": lambda: log(f"xid {xid():x}"),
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
    "copy": copy,
    "quit": Gtk.main_quit,
}


def terminal():
    ours, theirs = os.openpty()
    # (With the pty as its own terminal, as a shell has it.)
    child = subprocess.Popen(["sleep", "60"], stdin=theirs, stdout=theirs, stderr=theirs, start_new_session=True,
                             preexec_fn=lambda: fcntl.ioctl(0, termios.TIOCSCTTY, 0))
    os.close(theirs)
    win.connect("destroy", lambda _w: child.kill())
    GLib.io_add_watch(ours, GLib.IO_IN, lambda *_: log("terminal", repr(os.read(ours, 4096).decode())) or True)


def run(line):
    cmd, _, arg = line.strip().partition(" ")
    if cmd == "title":
        win.set_title(arg)
    elif cmd == "present" and arg:
        win.set_startup_id(arg)
        win.present()
    elif cmd == "entry":
        entry(line.rstrip("\n").partition(" ")[2])
    elif cmd == "terminal":
        terminal()
    elif cmd == "hang":
        time.sleep(float(arg))
    elif cmd == "files":
        files(arg.split())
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
