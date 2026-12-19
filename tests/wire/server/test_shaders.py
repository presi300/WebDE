"""The user's own shaders: kept as text files, in their data folder."""

import os
import urllib.parse

from harness.pictures import png

CODE = "void mainImage(out vec4 c, in vec2 p) { c = vec4(1); } // ünï"


def url(file):
    return f"/api/shaders/{urllib.parse.quote(file)}"


def test_added_listed_and_changed(own_webde):
    webde, me = own_webde, {"cookie": own_webde.owner}
    folder = f"{webde.folder}/share/webde/shaders"
    assert webde.get("/api/shaders", **me).body == []

    added = webde.post("/api/shaders", {"name": "My waves", "code": CODE}, **me)
    assert added.status == 200 and added.body == {"file": "My waves.glsl"}, added
    assert webde.post("/api/shaders", {"name": "My waves", "code": "void main() { }"}, **me).body == {"file": "My waves 2.glsl"}, "none is replaced"
    with open(f"{folder}/dropped in.frag", "w") as f:
        f.write("void main() {}")
    with open(f"{folder}/notes.txt", "w") as f:
        f.write("not a shader")
    assert webde.get("/api/shaders", **me).body == [
        {"name": "dropped in", "file": "dropped in.frag"},
        {"name": "My waves", "file": "My waves.glsl"},
        {"name": "My waves 2", "file": "My waves 2.glsl"},
    ]

    assert webde.get(url("My waves.glsl"), **me).body == {"code": CODE, "parts": {}, "pictures": []}
    assert webde.request("PUT", url("My waves.glsl"), {"code": "changed"}, **me).status == 200
    assert webde.get(url("My waves.glsl"), **me).body == {"code": "changed", "parts": {}, "pictures": []}


def test_only_shaders_and_only_with_a_login(own_webde):
    webde, me = own_webde, {"cookie": own_webde.owner}
    webde.post("/api/shaders", {"name": "Mine", "code": CODE}, **me)
    with open(f"{webde.folder}/share/webde/outside.glsl", "w") as f:
        f.write("secret")
    for file in ["../outside.glsl", "../../../config/config.toml", "missing.glsl", ".glsl"]:
        assert webde.get(url(file), **me).status == 404, file
        assert webde.request("PUT", url(file), {"code": "x"}, **me).status == 400, file
    assert not os.path.exists(f"{webde.folder}/share/webde/shaders/missing.glsl")
    assert webde.post("/api/shaders", {"name": "No code"}, **me).status == 400
    assert webde.post("/api/shaders", {"name": "Big", "code": "x" * (300 << 10)}, **me).status == 400

    assert webde.get("/api/shaders").status == 401
    assert webde.get(url("Mine.glsl")).status == 401
    assert webde.post("/api/shaders", {"name": "Theirs", "code": CODE}).status == 401


def test_one_in_several_files(own_webde):
    webde, me = own_webde, {"cookie": own_webde.owner}
    main = '#include "lib/noise.glsl"\n#include "shared.glsl"\nvoid main() {}'
    shared = webde.post("/api/shaders", {"name": "shared", "code": "float s;"}, **me)
    assert shared.body == {"file": "shared.glsl"}

    added = webde.post("/api/shaders", {"name": "Two", "code": main, "parts": {"lib/noise.glsl": "float n;"}}, **me)
    assert added.status == 200 and added.body == {"file": "Two/Two.glsl"}, added
    assert webde.get("/api/shaders", **me).body == [{"name": "Two", "file": "Two/Two.glsl"}], "a part isn't a shader"
    parts = {"Two/lib/noise.glsl": "float n;", "shared.glsl": "float s;"}
    assert webde.get(url("Two/Two.glsl"), **me).body == {"code": main, "parts": parts, "pictures": []}

    changed = {"code": main, "parts": {"Two/lib/noise.glsl": "float other;"}}
    assert webde.request("PUT", url("Two/Two.glsl"), changed, **me).status == 200
    assert webde.get(url("Two/Two.glsl"), **me).body["parts"] == parts | changed["parts"]

    for bad in [{"../../out.glsl": ""}, {"/tmp/out.glsl": ""}, {"notes.txt": ""}, {"a.glsl": 1}, "x"]:
        assert webde.post("/api/shaders", {"name": "Bad", "code": main, "parts": bad}, **me).status == 400, bad
        assert webde.request("PUT", url("Two/Two.glsl"), {"code": main, "parts": bad}, **me).status == 400, bad
    assert not os.path.exists(f"{webde.folder}/share/webde/shaders/Bad")


def test_one_with_a_picture_and_a_pass(own_webde):
    webde, me = own_webde, {"cookie": own_webde.owner}
    main = '#iChannel0 "noise.png"\n#iChannel1 "bufferA.glsl"\nvoid mainImage() {}'
    buffer = '#iChannel0 "self"\nvoid mainImage() {}'
    added = webde.post("/api/shaders", {"name": "Fire", "code": main, "parts": {"bufferA.glsl": buffer}, "pictures": True}, **me)
    assert added.body == {"file": "Fire/Fire.glsl"}, added
    picture = png(16, 9)
    raw = {"Content-Type": "application/octet-stream"}
    assert webde.request("PUT", url("Fire/noise.png"), picture, headers=raw, **me).status == 200
    assert webde.get("/api/shaders", **me).body == [{"name": "Fire", "file": "Fire/Fire.glsl"}], "a pass isn't a wallpaper"
    assert webde.get(url("Fire/Fire.glsl"), **me).body == {"code": main, "parts": {"Fire/bufferA.glsl": buffer}, "pictures": ["Fire/noise.png"]}
    reply = webde.get(url("Fire/noise.png"), **me)
    assert reply.headers["Content-Type"] == "image/png" and reply.raw == picture

    for bad in ["../noise.png", "Nowhere/noise.png", ".noise.png"]:
        assert webde.request("PUT", url(bad), picture, headers=raw, **me).status == 400, bad
    webde.request("PUT", url("Fire/fake.png"), b"#!/bin/sh", headers=raw, **me)
    assert webde.get(url("Fire/fake.png"), **me).status == 404, "only pictures are sent"
