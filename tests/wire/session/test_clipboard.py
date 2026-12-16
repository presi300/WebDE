"""The clipboard, shared by the page and the session's apps."""

from harness.page import message


def test_from_the_page_to_an_app(page):
    page.send({"t": "set_clipboard", "text": "from the page 123"})
    assert page.output_of("wl-paste -n") == "from the page 123"


def test_from_an_app_to_the_page(page):
    page.spawn("wl-copy 'from an app 456'")
    page.expect(message("clipboard", text="from an app 456"), 10, "what an app copied")
