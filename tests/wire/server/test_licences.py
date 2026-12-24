"""The licences of the libraries built into WebDE (build/licences.rs, and the
shell's vite.config.ts)."""


def test_what_is_built_in_and_its_licences(own_webde):
    printed = own_webde.command("--licences").stdout
    assert own_webde.get("/api/licences", cookie=own_webde.owner).body == printed
    # A library, one inside another, one whose text we add, a protocol's, the page's.
    for text in ("\nserde 1.", "Independent JPEG Group", "Copyright (c) Geoffroy Couprie, Pierre Chifflier", "Copyright 2018 Mike Blumenkrantz", "\nreact 19.", "Advanced Micro Devices"):
        assert text in printed, text
    # Not what's only used to build it.
    assert "\nbindgen " not in printed and "\ncriterion " not in printed
