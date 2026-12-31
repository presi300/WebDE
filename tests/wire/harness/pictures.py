"""Pictures made for tests."""

import random
import struct
import zlib


def png(width, height, noise=False):
    """One colour, or `noise`, which no format makes small."""
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    row = b"\0" + b"\x20\x80\xc0" * width
    rows = b"".join(b"\0" + random.Random(y).randbytes(3 * width) for y in range(height)) if noise else row * height
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))
