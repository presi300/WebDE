"""Apps in a sandbox (security-context), as Flatpak's are."""

from harness.apps import Protocols


def test_what_a_sandboxed_app_cannot_do(page):
    """It opens windows, but can't watch the clipboard nor make sandboxes."""
    app = Protocols(page, "sandbox")
    page.wait_frame(app.id)
    missing = app.wait_log(lambda line: line.startswith("missing"), 5, "what's missing there")
    assert missing.split()[1:] == ["ext_data_control_manager_v1", "wp_security_context_manager_v1", "zwlr_data_control_manager_v1"]

    app.do("close")
    said = app.wait_log(lambda line: line in ("closed", "still there"), 15, "its socket to go with the sandbox")
    assert said == "closed"
