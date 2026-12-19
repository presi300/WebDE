"""Wallpapers from the server: those installed, and one picture at the size
asked for."""

import os
import struct
import urllib.parse
import zlib

import pytest


def png(width, height):
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    row = b"\0" + b"\x20\x80\xc0" * width
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(row * height)) + chunk(b"IEND", b""))


def jpeg_size(data):
    """Width and height, from its frame header."""
    at = 2
    while data[at + 1] not in (0xC0, 0xC2):
        at += 2 + struct.unpack(">H", data[at + 2 : at + 4])[0]
    height, width = struct.unpack(">HH", data[at + 5 : at + 9])
    return width, height


@pytest.fixture
def with_wallpapers(new_webde, tmp_path):
    """A WebDE with two wallpapers of its own installed."""
    pictures = tmp_path / "backgrounds" / "test"
    pictures.mkdir(parents=True)
    (pictures / "blue-hills.png").write_bytes(png(1600, 900))
    (pictures / "credits.txt").write_text("not a picture")
    kde = tmp_path / "wallpapers" / "Waves" / "contents" / "images"
    kde.mkdir(parents=True)
    for width, height in [(64, 36), (160, 90)]:
        (kde / f"{width}x{height}.png").write_bytes(png(width, height))
    webde = new_webde(XDG_DATA_DIRS=f"{tmp_path}:{os.environ.get('XDG_DATA_DIRS', '/usr/share')}")
    webde.set_up()
    return webde, tmp_path


def wallpaper(path, size=None):
    return f"/api/wallpaper?path={urllib.parse.quote(str(path), safe='')}" + (f"&size={size}" if size else "")


def test_those_installed(with_wallpapers):
    webde, data = with_wallpapers
    reply = webde.get("/api/wallpapers", cookie=webde.owner)
    assert reply.status == 200, reply
    ours = {w["name"]: w["path"] for w in reply.body if w["path"].startswith(str(data))}
    assert ours == {
        "Blue hills": f"{data}/backgrounds/test/blue-hills.png",
        "Waves": f"{data}/wallpapers/Waves/contents/images/160x90.png",
    }


def test_a_picture_at_the_size_asked_for(with_wallpapers):
    webde, data = with_wallpapers
    path = data / "backgrounds/test/blue-hills.png"
    small = webde.get(wallpaper(path, 480), cookie=webde.owner)
    assert small.status == 200 and small.headers["Content-Type"] == "image/jpeg", small
    assert jpeg_size(small.raw) == (480, 270)
    assert "sandbox" in small.headers["Content-Security-Policy"], "an SVG opened by itself can't do anything"
    whole = webde.get(wallpaper(path), cookie=webde.owner)
    assert whole.headers["Content-Type"] == "image/png" and whole.raw == path.read_bytes(), "small enough as it is"


def test_only_pictures_and_only_with_a_login(with_wallpapers):
    webde, data = with_wallpapers
    for path in [data / "backgrounds/test/credits.txt", data, "/dev/zero", "relative.png", data / "missing.png"]:
        reply = webde.get(wallpaper(path), cookie=webde.owner)
        assert reply.status == 404 and reply.body["error"], path
    assert webde.get("/api/wallpaper", cookie=webde.owner).status == 404
    assert webde.get("/api/wallpapers").status == 401
    assert webde.get(wallpaper(data / "backgrounds/test/blue-hills.png")).status == 401
