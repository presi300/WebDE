"""A minimal WebSocket client: enough for WebDE's session socket."""

import base64
import json
import os
import socket
import ssl
import struct
import time

from .wait import Failed

TEXT, BINARY, CLOSE = 1, 2, 8
# A window's frame on the wire, and the flag that more of it follows
# (see docs/reference/wire-protocol.md).
FRAME, MORE_TO_COME = 7, 2


class WebSocket:
    """A connection to wss://127.0.0.1:port/path, made with a login cookie.

    It acknowledges frames like a browser does: without that the session
    thinks the connection is congested and sends less.
    """

    def __init__(self, port, path, cookie, tls, host="127.0.0.1", source=None):
        """`host` and `source`: to and from which address (the network
        namespace test connects from another of its own)."""
        connection = socket.create_connection((host, port), timeout=10, source_address=(source, 0) if source else None)
        self.socket = tls.wrap_socket(connection, server_hostname=host)
        self.closed = False
        self.answers = True  # acknowledge each frame, as a page that keeps up
        self._unread = b""
        self._handshake(port, path, cookie, host)

    @classmethod
    def to_session(cls, path, asks):
        """A connection straight to a session's own socket (`path`), as the
        server makes it, for what the server `asks`."""
        self = cls.__new__(cls)
        self.socket = socket.socket(socket.AF_UNIX)
        self.socket.settimeout(10)
        self.socket.connect(path)
        self.closed, self.answers, self._unread = False, False, b""
        self._handshake("", asks, "", "localhost", origin=False)
        return self

    def _handshake(self, port, path, cookie, host, origin=True):
        key = base64.b64encode(os.urandom(16)).decode()
        self.socket.sendall((
            f"GET {path} HTTP/1.1\r\n"
            f"Host: {host}:{port}\r\n"
            + (f"Origin: https://{host}:{port}\r\n" if origin else "") +
            f"Cookie: {cookie}\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            "Sec-WebSocket-Version: 13\r\n\r\n"
        ).encode())
        head = b""
        while b"\r\n\r\n" not in head:
            byte = self.socket.recv(1)
            if not byte:
                raise Failed(f"the connection to {path} closed during the handshake")
            head += byte
        status = head.split(b" ")[1].decode()
        if status != "101":
            raise Failed(f"no WebSocket at {path}: status {status}")

    def send(self, message):
        """Send a dict as JSON text, or bytes as a binary message."""
        if isinstance(message, bytes):
            opcode, data = BINARY, message
        else:
            opcode, data = TEXT, json.dumps(message).encode()
        # A client masks what it sends (the high bit of the length).
        if len(data) < 126:
            length = struct.pack(">B", 0x80 | len(data))
        elif len(data) < 65536:
            length = struct.pack(">BH", 0x80 | 126, len(data))
        else:
            length = struct.pack(">BQ", 0x80 | 127, len(data))
        mask = os.urandom(4)
        masked = bytes(byte ^ mask[i % 4] for i, byte in enumerate(data))
        self.socket.sendall(bytes([0x80 | opcode]) + length + mask + masked)

    def receive(self, timeout):
        """The next message: a dict (JSON) or bytes. None if none came in time.

        Raises EOFError once the connection is closed.
        """
        deadline = time.time() + timeout
        while True:
            try:
                opcode, data = self._message(deadline)
            except (TimeoutError, ssl.SSLError):
                return None
            if opcode == CLOSE:
                self.closed = True
                raise EOFError("the session closed the connection")
            if opcode == TEXT:
                message = json.loads(data)
                if message.get("t") == "ping":
                    self.send({"t": "pong", "n": message.get("n")})
                    continue
                return message
            if opcode == BINARY:
                self._acknowledge(data)
                return data
            # A ping or pong: not for the test.
            deadline = max(deadline, time.time() + 0.1)

    def close(self):
        self.socket.close()

    def _message(self, deadline):
        first, second = self._read(2, deadline)
        # Once a message has begun the rest is on its way.
        deadline += 10
        length = second & 0x7F
        if length == 126:
            length = struct.unpack(">H", self._read(2, deadline))[0]
        elif length == 127:
            length = struct.unpack(">Q", self._read(8, deadline))[0]
        return first & 0x0F, self._read(length, deadline)

    def _read(self, count, deadline):
        while len(self._unread) < count:
            self.socket.settimeout(max(0.05, deadline - time.time()))
            chunk = self.socket.recv(65536)
            if not chunk:
                self.closed = True
                raise EOFError("the session closed the connection")
            self._unread += chunk
        data, self._unread = self._unread[:count], self._unread[count:]
        return data

    def _acknowledge(self, data):
        if self.answers and data[0] == FRAME and len(data) >= 20 and not data[18] & MORE_TO_COME:
            window, sequence = struct.unpack("<II", data[1:9])
            self.send({"t": "ack", "id": window, "seq": sequence})
