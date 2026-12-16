"""What protects the page and its login from other sites and strangers."""

import os

from harness import fuzz_http


def test_cookie_name(webde):
    """`__Host-` ties the cookie to this address; cookies from before it had
    that name still work."""
    name = webde.owner.split("=")[0]
    assert name == f"__Host-webde_{webde.port}"
    assert webde.login_state(webde.owner.removeprefix("__Host-")) == "ok"


def test_headers_of_the_page(webde):
    headers = webde.get("/").headers
    policy = headers["Content-Security-Policy"]
    assert "frame-ancestors 'none'" in policy and "default-src 'self'" in policy
    assert headers["X-Content-Type-Options"] == "nosniff"
    assert headers["Referrer-Policy"] == "same-origin"
    assert headers["Strict-Transport-Security"] is None, "not with a self-signed certificate: it couldn't be taken back"


def test_mangled_requests(own_webde):
    """Nothing a browser can send without a login crashes WebDE or gets past
    the login. (WEBDE_FUZZ_SEED=2 sends other requests.)"""
    seed = int(os.environ.get("WEBDE_FUZZ_SEED", "1"))
    problems = fuzz_http.run(own_webde.port, 1500, seed, own_webde.log_files())
    assert not problems, "; ".join(problems[:3])
