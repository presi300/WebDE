"""The user's own shaders: kept as text files, in their data folder."""

import os
import urllib.parse

CODE = "void mainImage(out vec4 c, in vec2 p) { c = vec4(1); } // ünï"


def url(file):
    return f"/api/shaders/{urllib.parse.quote(file, safe='')}"


def test_added_listed_and_changed(own_webde):
    webde, me = own_webde, {"cookie": own_webde.owner}
    folder = f"{webde.folder}/share/webde/shaders"
    assert webde.get("/api/shaders", **me).body == []

    added = webde.post("/api/shaders", {"name": "My waves", "code": CODE}, **me)
    assert added.status == 200 and added.body == {"file": "My waves.glsl"}, added
    assert webde.post("/api/shaders", {"name": "My waves", "code": "other"}, **me).body == {"file": "My waves 2.glsl"}, "none is replaced"
    with open(f"{folder}/dropped in.frag", "w") as f:
        f.write("by hand")
    with open(f"{folder}/notes.txt", "w") as f:
        f.write("not a shader")
    assert webde.get("/api/shaders", **me).body == [
        {"name": "dropped in", "file": "dropped in.frag"},
        {"name": "My waves", "file": "My waves.glsl"},
        {"name": "My waves 2", "file": "My waves 2.glsl"},
    ]

    assert webde.get(url("My waves.glsl"), **me).body == {"code": CODE}
    assert webde.request("PUT", url("My waves.glsl"), {"code": "changed"}, **me).status == 200
    assert webde.get(url("My waves.glsl"), **me).body == {"code": "changed"}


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
