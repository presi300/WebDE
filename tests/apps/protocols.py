#!/usr/bin/env python3
"""A test app that uses protocols GTK doesn't (through wl.py).

Usage: protocols.py DIR WHAT

It opens a window titled "protocols WHAT", appends "ready" and its results
to DIR/log, and follows commands written to the FIFO DIR/ctl. WHAT:

  timing   on "fifo" / "mailbox": 20 frames queued at once, with and without
           fifo, then "fifo shown=N discarded=N span=MS steps=ok"; on
           "timer": a frame for 500 ms from now, then "timer late=MS"
  drawing  a 200x200 window from one blue pixel; on "fade": at half opacity;
           on "over": opaque again, with a green square at half opacity over
           its corner; on "left": without the square, the red half of a
           red and green picture; on "right": its green half; on "small W H":
           a picture of 320x200 shown at W x H; on "label": the same with a
           square over its corner that has a pixel for each of the screen's
  yuv      a GPU buffer of one YUV colour; logs "supported C/R ...", the colour
           encodings on offer (color-representation); on "C/R": shown as that
  moving, moving-gpu, moving-two
           a window of 640x400 (of one-pixel stripes, red and green or blue
           and yellow; or plain, from GPU buffers) with a square of
           140x80 on it, at 330, 170 (moving-two: and another at 10, 266);
           on "start": all of it changes 30 times a second, for 1.5 s, then
           only the squares do, though the app says
           all of it did; on "stop": it draws on for 3 s, changing nothing
  paced    a window that draws its next frame when it's told to (frame
           callbacks), as most apps do; logs "drew N" for each
  covered  a see-through window of 1280x900 in shared memory, with GPU
           pictures all over it that change 30 times a second, as Wine's
           games on Wayland; on "half": they only cover its left half; on
           "all": all of it again; on "below": they're below the window
  windows  two windows ("protocols windows", "protocols dialog"); on "join" /
           "leave": the second becomes the first's dialog, or not, the way
           other apps' windows do (xdg-foreign); logs that window's handle,
           "handle H"; on "icon" / "noicon": the
           first gets a red icon of its own, or the app's again
  tab      a window that, while a button is held on it, on "pull": starts a
           drag that takes a new window along ("protocols tab", held at
           20, 10; xdg-toplevel-drag); on "carry": one that takes that same
           window along. Each event of the drag's source is logged
  sandbox  makes a sandbox's socket (security-context), opens a window through
           it, and logs which protocols are missing there: "missing a b"; on
           "close": ends the sandbox, then "closed" once nothing answers
  named-launch, named-restore
           a window that its app wants back as it was (xdg-session-
           management), opened anew or after a crash; the id is kept in
           DIR/../app-session. Logs "session created" or "session
           restored", and "window restored|new WxH" (the first size it's
           asked to take)
  input, no-pens
           logs the mouse's, the touchpad gestures' and the pen's events,
           each with its arguments; no-pens asks for no pens. On "drag": it
           starts a drag of a file, file:///dragged, with the pen's last
           touch, and logs what becomes of it: "dropped", "finished" or
           "cancelled"
  game     full screen, and holds on to the mouse (pointer-constraints) like
           a game; logs "locked", "unlocked" and "button <code> <0|1>"
  screen   logs the screen's size whenever it's told one, in pixels and as
           apps count: "screen 2912 1824 logical 1456 912"
  content-game, content-none
           says it shows a game (or nothing); on "frame": one new frame
"""

import ctypes
import glob
import os
import socket
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from wl import New, Client, Window  # noqa: E402

DIR, WHAT = sys.argv[1], sys.argv[2]
os.makedirs(DIR, exist_ok=True)
LOG = open(os.path.join(DIR, "log"), "a", buffering=1)
FIFO = os.path.join(DIR, "ctl")
if not os.path.exists(FIFO):
    os.mkfifo(FIFO)
ctl = os.open(FIFO, os.O_RDWR | os.O_NONBLOCK)
FRAMES = 20


def log(line):
    LOG.write(line + "\n")


def commands(c):
    """The commands as they come, with the window alive meanwhile."""
    buf = b""
    while True:
        c.read(0.05)
        try:
            buf += os.read(ctl, 4096)
        except BlockingIOError:
            pass
        while b"\n" in buf:
            line, buf = buf.split(b"\n", 1)
            yield line.decode()


def make(c, manager, op, *args, handler=None):
    """An object made by a manager's request (new_id first). The manager is
    bound before: ids must be used in order."""
    obj = c.new(handler)
    c.send(manager, op, New(obj), *args)
    return obj


def colour(i):
    return (40 + i * 9 % 200, 30, 200 - i * 7 % 180, 255)


class Feedback:
    """Asks when the frames committed are shown (presentation-time)."""

    def __init__(self, c):
        self.c, self.clock = c, None
        self.obj = c.bind("wp_presentation", 1, self._clock)
        self.shown, self.discarded, self.asked = [], 0, 0

    def _clock(self, op, a):
        self.clock = a.u()

    def ask(self, surface):
        self.asked += 1
        self.c.send(self.obj, 1, surface, New(self.c.new(self._event)))

    def _event(self, op, a):
        if op == 1:
            hi, lo, nsec, refresh, seq_hi, seq_lo = (a.u() for _ in range(6))
            self.shown.append(((hi << 32 | lo) + nsec / 1e9, refresh, seq_hi << 32 | seq_lo))
        elif op == 2:
            self.discarded += 1

    def done(self):
        return len(self.shown) + self.discarded >= self.asked


def timing(c):
    w = Window(c, "protocols timing")
    fifo = make(c, c.bind("wp_fifo_manager_v1"), 1, w.surface)
    timer = make(c, c.bind("wp_commit_timing_manager_v1"), 1, w.surface)
    buffers = [w.buffer(colour(i)) for i in range(FRAMES)]
    w.attach(buffers[-1])
    w.commit()
    c.run(0.5)
    log("ready")
    for cmd in commands(c):
        f = Feedback(c)
        if cmd in ("fifo", "mailbox"):
            for b in buffers:
                if cmd == "fifo":
                    c.send(fifo, 1)
                    c.send(fifo, 0)
                f.ask(w.surface)
                w.attach(b)
                w.commit()
            c.wait(f.done, "the frames to be shown", 30)
            times = [t for t, _, _ in f.shown]
            steps = all(b[2] > a[2] for a, b in zip(f.shown, f.shown[1:]))
            log(f"{cmd} shown={len(f.shown)} discarded={f.discarded} span={(times[-1] - times[0]) * 1000:.0f} steps={'ok' if steps else 'bad'} clock={f.clock}")
        elif cmd == "timer":
            at = time.clock_gettime_ns(time.CLOCK_MONOTONIC) + 500_000_000
            c.send(timer, 0, at // 10**9 >> 32, at // 10**9 & 0xffffffff, at % 10**9)
            f.ask(w.surface)
            w.attach(buffers[0])
            w.commit()
            c.wait(f.done, "the timed frame", 10)
            log(f"timer late={(f.shown[0][0] - at / 1e9) * 1000:.0f}" if f.shown else "timer discarded")


def drawing(c):
    W, H = 200, 200
    half, full = 0x80000000, 0xffffffff
    w = Window(c, "protocols drawing", W, H)
    pixels = c.bind("wp_single_pixel_buffer_manager_v1")
    viewporter, fader = c.bind("wp_viewporter"), c.bind("wp_alpha_modifier_v1")
    subs = c.bind("wl_subcompositor")
    view, fade = make(c, viewporter, 1, w.surface), make(c, fader, 1, w.surface)
    c.send(view, 2, W, H)
    w.attach(make(c, pixels, 1, 0, 0, full, full))
    w.commit()
    c.run(0.5)
    log("ready")
    square = make(c, w.compositor, 0)
    sub = make(c, subs, 1, square, w.surface)
    square_view, square_fade = make(c, viewporter, 1, square), make(c, fader, 1, square)
    for cmd in commands(c):
        if cmd == "fade":
            c.send(fade, 1, half)
        elif cmd == "over":
            c.send(fade, 1, full)
            c.send(square_view, 2, 50, 50)
            c.send(square_fade, 1, half)
            w.attach(make(c, pixels, 1, 0, full, 0, full), square)
            w.commit(square)
        elif cmd == "left":
            c.send(sub, 0)
            c.send(view, 1, 0.0, 0.0, float(W), float(H))
            w.attach(w.halves((255, 0, 0, 255), (0, 255, 0, 255), 2 * W, H))
        elif cmd == "right":
            c.send(view, 1, float(W), 0.0, float(W), float(H))
        elif cmd.startswith("small"):
            c.send(view, 1, -1.0, -1.0, -1.0, -1.0)
            c.send(view, 2, *map(int, cmd.split()[1:]))
            w.attach(w.halves((255, 0, 0, 255), (0, 255, 0, 255), 320, H))
        elif cmd == "label":
            c.send(square_view, 2, 50, 50)
            w.attach(w.halves((0, 0, 255, 255), (0, 0, 255, 255), 50, 50), square)
            w.commit(square)
        w.commit()


class Nv12:
    """A GPU buffer of one colour, as video decoders make them: a plane of
    brightness (`y`; `below` in the lower half, if it's another there), then
    one of colour at half the size."""

    def __init__(self, c, w, h, y, u, v, below=None):
        gbm = ctypes.CDLL("libgbm.so.1")
        for f in ("gbm_create_device", "gbm_bo_create", "gbm_bo_map"):
            getattr(gbm, f).restype = ctypes.c_void_p
        card = os.open(sorted(glob.glob("/dev/dri/renderD*"))[0], os.O_RDWR)
        device = ctypes.c_void_p(gbm.gbm_create_device(card))
        rows = h * 3 // 2
        r8, linear, write = 0x20203852, 1 << 4, 2
        bo = ctypes.c_void_p(gbm.gbm_bo_create(device, w, rows, r8, linear))
        if not bo:
            raise RuntimeError("no GPU buffer")
        stride, handle = ctypes.c_uint32(), ctypes.c_void_p()
        at = gbm.gbm_bo_map(bo, 0, 0, w, rows, write, ctypes.byref(stride), ctypes.byref(handle))
        for row in range(rows):
            data = bytes([y if row < h // 2 or below is None else below]) * w if row < h else bytes([u, v]) * (w // 2)
            ctypes.memmove(at + row * stride.value, data, w)
        gbm.gbm_bo_unmap(bo, handle)
        stride = gbm.gbm_bo_get_stride(bo)
        dmabuf = c.bind("zwp_linux_dmabuf_v1", 3)
        params = make(c, dmabuf, 1)
        for plane, offset in enumerate((0, stride * h)):
            c.send(params, 1, plane, offset, stride, 0, 0, fds=(gbm.gbm_bo_get_fd(bo),))
        self.id = c.new()
        c.send(params, 3, New(self.id), w, h, 0x3231564e, 0)  # NV12


def yuv(c):
    W, H = 200, 160
    w = Window(c, "protocols yuv", W, H)
    supported = []
    manager = c.bind("wp_color_representation_manager_v1", 1, lambda op, a: supported.append((a.u(), a.u())) if op == 1 else None)
    subs = [Nv12(c, W, H, 120, 80, 180) for _ in range(4)]
    surface = make(c, manager, 1, w.surface)
    c.roundtrip()
    log("supported " + " ".join(f"{a}/{b}" for a, b in supported))
    w.attach(subs[0].id)
    w.commit()
    log("ready")
    for n, cmd in enumerate(commands(c)):
        c.send(surface, 2, *map(int, cmd.split("/")))
        # (The same buffer again, described anew, once they've all been used.)
        w.attach(subs[(n + 1) % len(subs)].id)
        w.commit()


def moving(c, gpu, two):
    WHOLE = 45  # frames
    W, H = 640, 400
    w = Window(c, f"protocols {WHAT}", W, H)
    subs = c.bind("wl_subcompositor")
    if gpu:
        pictures = [Nv12(c, W, H, y, 80, 180, below).id for y, below in ((60, 100), (180, 140))]
    else:
        pictures = [w.columns([a, b] * (W // 2), H) for a, b in (((255, 0, 0, 255), (0, 255, 0, 255)), ((0, 0, 255, 255), (255, 255, 0, 255)))]
    squares = [w.buffer(colour(i), 140, 80) for i in range(20)]
    places = []
    for x, y in ((330, 170), (10, 266))[:1 + two]:
        places.append(make(c, w.compositor, 0))
        sub = make(c, subs, 1, places[-1], w.surface)
        c.send(sub, 1, x, y)
        c.send(sub, 5)  # its changes show without the window's
        w.attach(squares[0], places[-1])
        w.commit(places[-1])
    w.attach(pictures[0])
    w.commit()
    c.run(0.5)
    log("ready")
    for cmd in commands(c):
        if cmd != "start":
            continue
        n = 0
        stopped = None
        while not stopped or time.monotonic() < stopped + 3:
            n += not stopped
            # (Two in the same frame: they mustn't count as one area.)
            for square in places:
                w.attach(squares[n % len(squares)], square)
                w.commit(square)
            # The whole of it changes at first, so it's sent as video.
            w.attach(pictures[min(n, WHOLE) % 2])
            w.commit()
            if n == WHOLE:
                log("only the square moves")
            c.run(1 / 30)
            try:
                if b"stop" in os.read(ctl, 4096):
                    stopped = time.monotonic()
            except BlockingIOError:
                pass


def paced(c):
    w = Window(c, f"protocols {WHAT}", 200, 100)
    buffers = [w.buffer(colour(i)) for i in range(4)]
    told = []
    w.attach(buffers[0])
    w.commit()
    log("ready")
    n = 0
    while True:
        n += 1
        make(c, w.surface, 3, handler=lambda op, a: told.append(n))
        w.attach(buffers[n % len(buffers)])
        w.commit()
        log(f"drew {n}")
        while n not in told:
            c.run(0.01)
        told.clear()


def covered(c, below=None):
    W, H = 1280, 900
    w = Window(c, f"protocols {WHAT}", W, H)
    pictures = [Nv12(c, W, H, y, 80, 180, below).id for y in (60, 120, 180)]
    surface = make(c, w.compositor, 0)
    sub = make(c, c.bind("wl_subcompositor"), 1, surface, w.surface)
    c.send(sub, 5)  # its changes show without the window's
    view = make(c, c.bind("wp_viewporter"), 1, surface)
    w.attach(w.buffer((0, 0, 0, 0)))
    w.commit()
    log("ready")
    n = 0
    while True:
        n += 1
        w.attach(pictures[n % len(pictures)], surface)
        w.commit(surface)
        c.run(1 / 30)
        try:
            said = os.read(ctl, 4096)
        except BlockingIOError:
            continue
        c.send(view, 2, W // 2 if b"half" in said else W, H)
        if b"below" in said:
            c.send(sub, 3, w.surface)
            w.commit()


def windows(c):
    w, d = Window(c, "protocols windows"), Window(c, "protocols dialog", 200, 100)
    handle = []
    exporter, importer = c.bind("zxdg_exporter_v2"), c.bind("zxdg_importer_v2")
    icons = c.bind("xdg_toplevel_icon_manager_v1", 1, lambda op, a: op == 0 and sizes.append(a.i()))
    sizes = []
    make(c, exporter, 1, w.surface, handler=lambda op, a: handle.append(a.s()))
    for x in (w, d):
        x.attach(x.buffer(colour(0)))
        x.commit()
    c.wait(lambda: handle and sizes, "the window's handle and the icon sizes")
    log(f"handle {handle[0]}")
    log("ready")
    for cmd in commands(c):
        if cmd == "join":
            imported = make(c, importer, 1, handle[0])
            c.send(imported, 1, d.surface)
        elif cmd == "leave":
            c.send(imported, 0)
        elif cmd == "icon":
            icon = make(c, icons, 1)
            small, big = w.buffer((0, 0, 255, 255), 16, 16), w.buffer((255, 0, 0, 255), sizes[0], sizes[0])
            c.send(icon, 2, big, 1)
            c.send(icon, 2, small, 1)
            c.send(icons, 2, w.top, icon)
            # Electron's order.
            c.send(icon, 0)
            c.send(big, 0)
            c.send(small, 0)
            w.commit()
        elif cmd == "noicon":
            c.send(icons, 2, w.top, None)
            w.commit()


class Tab(Window):
    """A window that goes with a drag from before it's shown."""

    def __init__(self, c, drag):
        self.drag = drag
        super().__init__(c, "protocols tab", 300, 200)

    def setup(self):
        self.c.send(self.drag, 1, self.top, 20, 10)


def tab(c):
    w = Window(c, "protocols main")
    press = []
    seat = c.bind("wl_seat", 1)
    pointer = make(c, seat, 0, handler=lambda op, a: op == 3 and press.append((a.u(), a.u(), a.u(), a.u())))
    assert pointer
    data = c.bind("wl_data_device_manager", 3)
    device, drags = make(c, data, 1, seat), c.bind("xdg_toplevel_drag_manager_v1")
    w.attach(w.buffer(colour(0)))
    w.commit()
    log("ready")
    names = {2: "cancelled", 3: "dropped", 4: "finished"}
    pulled = drag = None
    for cmd in commands(c):
        if drag is not None:
            c.send(drag, 0)
        source = make(c, data, 0, handler=lambda op, a: op in names and log(names[op]))
        c.send(source, 0, "application/x-webde-tab")
        c.send(source, 2, 2)
        drag = make(c, drags, 1, source)
        if cmd == "carry":
            c.send(drag, 1, pulled.top, 20, 10)
        c.wait(lambda: press and press[-1][3] == 1, "a press on the window")
        # (The drag takes the release: the next press has to be a new one.)
        c.send(device, 0, source, w.surface, None, press.pop()[0])
        if cmd == "pull":
            pulled = Tab(c, drag)
            pulled.attach(pulled.buffer(colour(9)))
            pulled.commit()
        log("started")


class Named(Window):
    def __init__(self, c, session):
        self.session, self.restored = session, False
        super().__init__(c, "protocols named")

    def setup(self):
        make(self.c, self.session, 3, self.top, "main", handler=lambda op, a: setattr(self, "restored", True))


def named(c, reason):
    file = os.path.join(DIR, "..", "app-session")
    known = open(file).read() if os.path.exists(file) else None
    told = []
    session = make(c, c.bind("xdg_session_manager_v1"), 1, reason, known, handler=lambda op, a: told.append((op, a.s() if op == 0 else None)))
    c.wait(lambda: told, "the session")
    if told[0][0] == 0:
        with open(file, "w") as f:
            f.write(told[0][1])
    log("session " + {0: "created", 1: "restored"}[told[0][0]])
    w = Named(c, session)
    log(f"window {'restored' if w.restored else 'new'} {w.size[0]}x{w.size[1]}")
    w.attach(w.buffer(colour(3)))
    w.commit()
    log("ready")
    for _ in commands(c):
        pass


def content(c, kind):
    w = Window(c, f"protocols {WHAT}")
    if kind:
        obj = make(c, c.bind("wp_content_type_manager_v1"), 1, w.surface)
        c.send(obj, 1, kind)
    n = 0
    w.attach(w.buffer(colour(0)))
    w.commit()
    c.run(0.5)
    log("ready")
    for cmd in commands(c):
        if cmd == "frame":
            n += 1
            w.attach(w.buffer(colour(n)))
            w.commit()


def input_events(c, pens):
    w = Window(c, f"protocols {WHAT}")
    xy = lambda a: f"{a.f():.1f},{a.f():.1f}"  # noqa: E731

    def pointer(op, a):
        if op == 0:
            log("pointer enter")
        elif op == 1:
            log("pointer leave")
        elif op == 2:
            a.u()
            log(f"pointer motion {xy(a)}")
        elif op == 3:
            a.u(), a.u()
            log(f"pointer button {a.u():#x} {a.u()}")

    def pinch(op, a):
        if op == 0:
            a.u(), a.u(), a.u()
            log(f"pinch begin fingers={a.u()}")
        elif op == 1:
            a.u(), a.f(), a.f()
            log(f"pinch scale={a.f():.1f} turn={a.f():.1f}")
        elif op == 2:
            a.u(), a.u()
            log(f"pinch end cancelled={a.u()}")

    touches = []

    def tool():
        kind = []

        def event(op, a):
            if op == 0:
                kind.append({0x140: "pen", 0x141: "eraser"}[a.u()])
            elif op == 6:
                log(f"in {kind[0]}")
            elif op in (7, 8, 9):
                if op == 8:
                    touches.append(a.u())
                log(("out", "down", "up")[op - 7])
            elif op == 10:
                log(f"at {xy(a)}")
            elif op == 11:
                log(f"pressure {a.u()}")
            elif op == 13:
                log(f"tilt {xy(a)}")
            elif op == 14:
                log(f"turn {a.f():.1f}")
            elif op == 17:
                a.u()
                log(f"button {a.u():#x} {a.u()}")
        return event

    def tablets(op, a):
        if op == 1:
            c.handlers[a.u()] = tool()

    seat = c.bind("wl_seat", 5)
    mouse = make(c, seat, 0, handler=pointer)
    gestures = c.bind("zwp_pointer_gestures_v1")
    make(c, gestures, 1, mouse, handler=pinch)
    if pens:
        make(c, c.bind("zwp_tablet_manager_v2"), 0, seat, handler=tablets)
    w.attach(w.buffer(colour(0)))
    w.commit()
    c.run(0.5)
    log("ready")

    def dragged(op, a):
        if op == 1:
            a.s()
            with os.fdopen(a.fd(), "w") as f:
                f.write("file:///dragged\r\n")
        elif op in (2, 3, 4):
            log(("cancelled", "dropped", "finished")[op - 2])

    data = c.bind("wl_data_device_manager", 3)
    device = make(c, data, 1, seat)
    for cmd in commands(c):
        if cmd == "drag":
            source = make(c, data, 0, handler=dragged)
            c.send(source, 0, "text/uri-list")
            c.send(source, 2, 1)
            c.send(device, 0, source, w.surface, None, touches[-1])


def sandbox(c):
    path = os.path.join(DIR, "socket")
    listen = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    listen.bind(path)
    listen.listen()
    theirs, ours = os.pipe()
    manager = c.bind("wp_security_context_manager_v1")
    context = c.new()
    c.send(manager, 1, New(context), fds=[listen.fileno(), theirs])
    for op, text in ((1, "webde.test"), (2, "webde.test.App"), (3, "1")):
        c.send(context, op, text)
    c.send(context, 4)
    c.roundtrip()
    listen.close()
    os.close(theirs)
    inside = Client(path)
    w = Window(inside, "protocols sandbox")
    w.attach(w.buffer(colour(0)))
    w.commit()
    inside.run(0.5)
    log("ready")
    log("missing " + " ".join(sorted(set(c.globals) - set(inside.globals))))
    for cmd in commands(inside):
        if cmd == "close":
            os.close(ours)
            time.sleep(0.5)
            try:
                Client(path)
                log("still there")
            except OSError:
                log("closed")


def game(c):
    w = Window(c, "protocols game")
    seat = c.bind("wl_seat", 5)

    def pointer(op, a):
        if op == 3:
            a.u(), a.u()
            log(f"button {a.u():#x} {a.u()}")

    mouse = make(c, seat, 0, handler=pointer)
    lock = c.bind("zwp_pointer_constraints_v1")
    make(c, lock, 1, w.surface, mouse, None, 2, handler=lambda op, a: log(("locked", "unlocked")[op]))
    c.send(w.top, 11, None)

    size = None
    log("ready")
    while True:
        if w.size != size:
            size = w.size
            w.attach(w.buffer((20, 90, 60, 255), *(size if size[0] else (None, None))))
            w.commit()
        c.read(0.5)


def screen(c):
    size, logical = [0, 0], [0, 0]

    def output(op, a):
        if op == 1:
            flags, w, h = a.u(), a.i(), a.i()
            if flags & 1:
                size[:] = w, h
        elif op == 2 and logical[0]:
            log("screen {} {} logical {} {}".format(*size, *logical))

    def xdg(op, a):
        if op == 1:
            logical[:] = a.i(), a.i()

    out = c.bind("wl_output", 4, output)
    make(c, c.bind("zxdg_output_manager_v1", 3), 1, out, handler=xdg)
    w = Window(c, "protocols screen")
    w.attach(w.buffer(colour(0)))
    w.commit()
    log("ready")
    for _ in commands(c):
        pass


client = Client()
try:
    if WHAT == "timing":
        timing(client)
    elif WHAT == "drawing":
        drawing(client)
    elif WHAT == "yuv":
        yuv(client)
    elif WHAT == "paced":
        paced(client)
    elif WHAT in ("moving", "moving-gpu", "moving-two"):
        moving(client, gpu=WHAT == "moving-gpu", two=WHAT == "moving-two")
    elif WHAT == "covered":
        covered(client)
    elif WHAT == "covered-halves":
        covered(client, below=235)  # always brighter than above
    elif WHAT == "windows":
        windows(client)
    elif WHAT == "tab":
        tab(client)
    elif WHAT in ("input", "no-pens"):
        input_events(client, WHAT == "input")
    elif WHAT == "game":
        game(client)
    elif WHAT == "screen":
        screen(client)
    elif WHAT == "sandbox":
        sandbox(client)
    elif WHAT.startswith("named-"):
        named(client, {"launch": 1, "restore": 3}[WHAT.removeprefix("named-")])
    elif WHAT.startswith("content-"):
        content(client, {"game": 3, "none": 0}[WHAT.removeprefix("content-")])
except Exception as e:  # noqa: BLE001 (the test reads it in the log)
    log(f"error {type(e).__name__} {e} (line {e.__traceback__.tb_next and e.__traceback__.tb_next.tb_lineno})")
