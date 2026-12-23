"""The test acting as the server, asking a session something for an AI
assistant (src/session/assistant.rs)."""

import struct
import zlib

from .wait import Failed
from .websocket import WebSocket


class Asks:
    """An assistant's connection to a session.

        asks = Asks(session)
        answer = asks("click", id=window, x=10, y=20, look=True)
        asks.picture    # the last answer's, a Picture
    """

    def __init__(self, session, id="helper", name="Helper", own=True, wait=0):
        self.session, self.by, self.own, self.wait = session, {"id": id, "name": name}, own, wait
        self.socket = WebSocket.to_session(f"{session.webde.folder}/run/{session.id}.sock", "/.webde-ask")
        self.picture = None

    def send(self, what, **args):
        self.socket.send({"t": what, "by": self.by, "own": self.own, "wait": self.wait, **args})

    def answer(self, timeout=30):
        answer = self.socket.receive(timeout)
        if answer is None:
            raise Failed("the session didn't answer the assistant")
        if "picture" in answer:
            self.picture = Picture(self.socket.receive(10))
        return answer

    def __call__(self, what, timeout=30, **args):
        self.send(what, **args)
        return self.answer(timeout)


class Picture:
    """A PNG as WebDE makes them (RGBA), to look at its pixels."""

    def __init__(self, png):
        assert png.startswith(b"\x89PNG"), "a PNG"
        self.w, self.h = struct.unpack(">II", png[16:24])
        at, data = 8, b""
        while at < len(png):
            length, kind = struct.unpack(">I4s", png[at:at + 8])
            data += png[at + 8:at + 8 + length] if kind == b"IDAT" else b""
            at += length + 12
        raw, stride = zlib.decompress(data), self.w * 4
        self.rows, before = [], bytes(stride)
        for y in range(self.h):
            start = y * (stride + 1)
            kind, row = raw[start], raw[start + 1:start + 1 + stride]
            assert kind in (0, 2), "WebDE's rows are plain, or relative to the one above"
            if kind == 2:
                row = bytes((a + b) & 255 for a, b in zip(row, before))
            self.rows.append(row)
            before = row

    def at(self, x, y):
        return tuple(self.rows[y][x * 4:x * 4 + 3])

    def differs(self, other):
        """How many pixels differ from another picture of the same size."""
        assert (self.w, self.h) == (other.w, other.h)
        return sum(a[i:i + 4] != b[i:i + 4] for a, b in zip(self.rows, other.rows) if a != b for i in range(0, len(a), 4))
