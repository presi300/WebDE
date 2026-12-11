# Vendored code

## smithay/

WebDE runs on a **patched copy of [Smithay](https://github.com/Smithay/smithay) 0.7.0**,
not the release from crates.io. `[patch.crates-io]` in the root `Cargo.toml` points at it.

- **Copied from:** smithay 0.7.0 as published on crates.io (Smithay commit
  `a166cf4c94b5aedc332a65aa1dd753e8148829c3`), every file of it. License: MIT
  (`smithay/LICENSE.txt`).
- **What we changed:** exactly [smithay.patch](smithay.patch), described below. Nothing
  else in the folder differs from the release.

### The patch

**1. `src/xwayland/xwm/mod.rs`: X11 windows no longer hide and show forever.**

- *The bug:* when an X11 window is hidden (`UnmapNotify`), Smithay's window manager moves
  it back to the root window (`ReparentWindow`). If the app has shown the window again by
  then, the X server hides it, moves it and shows it as part of that request. Smithay takes
  that as the window being hidden again and moves it again, without end: thousands of times
  a second, with Xwayland, Wine and the app busy handling it. Seen with Warframe
  (2026-12-11), which was left on a black screen.
- *The fix*, in the handling of `UnmapNotify`:
  - Override-redirect windows (menus, tooltips, launchers) are never moved: the window
    manager doesn't manage them, so they're already on the root window.
  - Other windows are unmapped right before they're moved, so the move can't show them
    again. The event from that unmap is ignored (`sequences_to_ignore`).
  - An `UnmapNotify` that tells us nothing new is ignored: for override-redirect windows,
    one sent by a client instead of the X server; for other windows, one that comes when the
    window isn't in our frame any more (the second half of ICCCM 4.1.4's withdrawal).
- *Where it's from:* two commits from Smithay after 0.7.0, applied by hand:
  `e592965a1351104b7a99f7dd93b71b9aa5526c52` ("Unmap windows before reparent to prevent
  endless unmap loop") and `3a08ff960e90e5ee472f6195254d02167571f428` ("Handle ICCCM 4.1.4
  withdraw requests"), and the check for override-redirect windows that newer Smithay has
  around the move.
- *Checked by:* `x11_blink` in `tests/session_test.py`, which fails without the patch.

**2. `Cargo.toml`: three compiler warnings are turned off** (`unused_imports`, `deprecated`,
`function_casts_as_integer`). Cargo hides warnings in crates from crates.io, but not in a
copy in the repo, and `tests/all.sh` allows none. This doesn't change what the code does.

### Changing it

Change Smithay only for a bug WebDE can't work around, and prefer a fix Smithay already has.
Then update `smithay.patch` and this page in the same commit. From `vendor/`, with the
unpacked release in `RELEASE`:

    diff -ruN -x .cargo-ok RELEASE smithay > smithay.patch

The copy is meant to be temporary: it should move to a git repository of its own, and go
away once WebDE uses a Smithay with these fixes (both in `future_work.md`, item 30).
