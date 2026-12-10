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
           red and green picture; on "right": its green half
  content-game, content-none
           says it shows a game (or nothing); on "frame": one new frame
"""

import os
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
        w.commit()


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


client = Client()
try:
    if WHAT == "timing":
        timing(client)
    elif WHAT == "drawing":
        drawing(client)
    elif WHAT.startswith("content-"):
        content(client, {"game": 3, "none": 0}[WHAT.removeprefix("content-")])
except Exception as e:  # noqa: BLE001 (the test reads it in the log)
    log(f"error {type(e).__name__} {e} (line {e.__traceback__.tb_next and e.__traceback__.tb_next.tb_lineno})")
