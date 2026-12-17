"""A tiny Wayland client for tests: the wire protocol in plain Python, for
protocols GTK has no way to use. Just enough for a window with shm buffers;
tests/apps/protocols.py builds on it.

Objects are plain ids; requests are sent by opcode (the order in the
protocol's XML). Events go to the handler registered for their object as
handler(opcode, Args).
"""

import array
import mmap
import os
import select
import socket
import struct
import time


class New(int):
    """An argument that creates an object (a new_id)."""


class Args:
    """An event's arguments, read in order."""

    def __init__(self, data, fds):
        self.data, self.at, self.fds = data, 0, fds

    def u(self):
        v, = struct.unpack_from("=I", self.data, self.at)
        self.at += 4
        return v

    def i(self):
        v, = struct.unpack_from("=i", self.data, self.at)
        self.at += 4
        return v

    def f(self):
        return self.i() / 256

    def a(self):
        n = self.u()
        v = self.data[self.at:self.at + n]
        self.at += (n + 3) & ~3
        return v

    def s(self):
        return self.a()[:-1].decode()

    def fd(self):
        return self.fds.pop(0)


class Client:
    def __init__(self, name=None):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        name = name or os.environ.get("WAYLAND_DISPLAY", "wayland-0")
        self.sock.connect(name if name.startswith("/") else os.path.join(os.environ["XDG_RUNTIME_DIR"], name))
        self.next_id = 2
        self.handlers = {1: self._display}
        self.buf, self.fds = b"", []
        self.globals = {}
        self.error = None
        self.registry = self.new(self._registry)
        self.send(1, 1, New(self.registry))
        self.roundtrip()

    def new(self, handler=None):
        i = self.next_id
        self.next_id += 1
        self.handlers[i] = handler or (lambda op, args: None)
        return i

    def send(self, obj, op, *args, fds=()):
        """int (signed or not), float (fixed), str, bytes (array), None (no object)."""
        out = b""
        for a in args:
            if a is None:
                out += struct.pack("=I", 0)
            elif isinstance(a, float):
                out += struct.pack("=i", round(a * 256))
            elif isinstance(a, int):
                out += struct.pack("=I", a & 0xffffffff)
            else:
                b = a.encode() + b"\0" if isinstance(a, str) else a
                out += struct.pack("=I", len(b)) + b + b"\0" * (-len(b) % 4)
        msg = struct.pack("=II", obj, (len(out) + 8) << 16 | op) + out
        anc = [(socket.SOL_SOCKET, socket.SCM_RIGHTS, array.array("i", fds))] if fds else []
        try:
            self.sock.sendmsg([msg], anc)
        except BrokenPipeError:
            # Dropped, most likely for a protocol error: it says which.
            while self.read(1):
                pass
            raise

    def _display(self, op, args):
        if op == 0:
            obj, code, text = args.u(), args.u(), args.s()
            self.error = f"protocol error on {obj}, code {code}: {text}"
            raise RuntimeError(self.error)

    def _registry(self, op, args):
        if op == 0:
            name, iface, version = args.u(), args.s(), args.u()
            self.globals[iface] = (name, version)

    def bind(self, iface, version=1, handler=None):
        name, have = self.globals[iface]
        i = self.new(handler)
        self.send(self.registry, 0, name, iface, min(version, have), New(i))
        return i

    def read(self, timeout):
        """Handle what arrives within `timeout` (returns after the first batch)."""
        if not select.select([self.sock], [], [], max(0, timeout))[0]:
            return False
        data, anc, _, _ = self.sock.recvmsg(65536, socket.CMSG_SPACE(64))
        if not data:
            raise EOFError("the session closed the connection")
        for level, kind, d in anc:
            if level == socket.SOL_SOCKET and kind == socket.SCM_RIGHTS:
                self.fds += array.array("i", d[:len(d) - len(d) % 4])
        self.buf += data
        while len(self.buf) >= 8:
            obj, word = struct.unpack_from("=II", self.buf)
            size = word >> 16
            if len(self.buf) < size:
                break
            body, self.buf = self.buf[8:size], self.buf[size:]
            if obj in self.handlers:
                self.handlers[obj](word & 0xffff, Args(body, self.fds))
        return True

    def run(self, seconds):
        end = time.monotonic() + seconds
        while (left := end - time.monotonic()) > 0:
            self.read(left)

    def wait(self, pred, what, timeout=10):
        end = time.monotonic() + timeout
        while not pred():
            if time.monotonic() >= end:
                raise RuntimeError(f"timed out waiting for {what}")
            self.read(end - time.monotonic())

    def roundtrip(self):
        done = []
        self.send(1, 0, New(self.new(lambda op, args: done.append(1))))
        self.wait(lambda: done, "a round trip")


class Window:
    """A toplevel filled with one colour at a time."""

    def __init__(self, c, title, w=400, h=300, app_id="webde-protocols"):
        self.c, self.w, self.h = c, w, h
        self.compositor = c.bind("wl_compositor", 4)
        self.shm = c.bind("wl_shm")
        self.wm = c.bind("xdg_wm_base", 2, lambda op, a: c.send(self.wm, 3, a.u()))
        self.surface = c.new()
        c.send(self.compositor, 0, New(self.surface))
        self.configured = False
        self.xdg = c.new(self._xdg)
        c.send(self.wm, 2, New(self.xdg), self.surface)
        self.top = c.new(self._top)
        self.states, self.size, self.closed = [], (0, 0), False
        c.send(self.xdg, 1, New(self.top))
        c.send(self.top, 2, title)
        c.send(self.top, 3, app_id)
        self.setup()
        self.commit()
        c.wait(lambda: self.configured, "the first configure")

    def setup(self):
        """For requests that go before the first commit."""

    def _xdg(self, op, a):
        self.c.send(self.xdg, 4, a.u())
        self.configured = True

    def _top(self, op, a):
        if op == 0:
            self.size = (a.i(), a.i())
            self.states = list(struct.unpack(f"={len(b := a.a()) // 4}I", b))
        elif op == 1:
            self.closed = True

    def buffer(self, rgba, w=None, h=None):
        """A buffer of one colour, premultiplied (r, g, b, a)."""
        return self.halves(rgba, rgba, w, h)

    def halves(self, left, right, w=None, h=None):
        """A buffer with a colour on each side."""
        w, h = w or self.w, h or self.h
        return self.columns([left] * (w // 2) + [right] * (w - w // 2), h)

    def columns(self, colours, h):
        """A buffer of columns, a pixel wide, with these colours."""
        w = len(colours)
        fd = os.memfd_create("webde-test")
        os.ftruncate(fd, w * h * 4)
        rows = b"".join(bytes((b, g, r, a)) for r, g, b, a in colours)
        with mmap.mmap(fd, w * h * 4) as m:
            m[:] = rows * h
        pool, buf = self.c.new(), self.c.new()
        self.c.send(self.shm, 0, New(pool), w * h * 4, fds=[fd])
        self.c.send(pool, 0, New(buf), 0, w, h, w * 4, 0)
        self.c.send(pool, 1)
        os.close(fd)
        return buf

    def attach(self, buf, surface=None):
        self.c.send(surface or self.surface, 1, buf, 0, 0)
        self.c.send(surface or self.surface, 9, 0, 0, 1 << 20, 1 << 20)

    def commit(self, surface=None):
        self.c.send(surface or self.surface, 6)
