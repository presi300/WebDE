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
- *Checked by:* `test_a_menu_hidden_and_shown_at_once_stays` in
  `tests/wire/session/test_x11.py`, which fails without the patch.

**2. `src/xwayland/xwm/mod.rs`: X11 knows which window is active.**

- *The bug:* on every focus event Smithay wrote the window it came from into
  `_NET_ACTIVE_WINDOW`, for losing the focus as well as getting it, and for the root window
  too. It also only listened to the root window. So the property mostly said the root window
  was active. Wine takes that as the desktop having been activated, and takes the focus from
  the game: Warframe, which minimizes itself when that happens in full screen, started on a
  black screen (2026-12-11).
- *The fix:*
  - It listens for focus changes on every window (`FOCUS_CHANGE` in `CreateNotify`).
  - `FocusIn` on a window we know writes that window, unless the event is about the pointer
    or a grab.
  - `FocusIn` on the root window saying that nothing has the focus writes "none".
  - `FocusOut` isn't looked at.
- *Where it's from:* Smithay's `f94618d91a03b61d828f8db9e425fd46201d8841`,
  `a6a3fa4192cfb4f7de2b6aab22e425f48c77c03e`, `1fcc4850af5113751807f7d760ac474ca134db4f` and
  `deede709128604a98f5ea8dbc03a628a6a6f2eb3`, and the parts of
  `5b299688e8e653cc8694a7fed964a4a43fe20c5e` about focus (not its new window states).
- *Checked by:* `test_x11_hears_which_window_is_active` in
  `tests/wire/session/test_x11.py`.

**3. `src/xwayland/xwm/surface.rs`: a window can be minimized.**

- *The bug:* `set_mapped` was the only way to write `WM_STATE`: "normal" when mapped,
  "iconic" (minimized) when unmapped. So a window couldn't be minimized and stay mapped, and
  an unmapped one was called minimized instead of withdrawn. WebDE told X11 windows nothing
  when they were minimized, and Wine waits for that: a game that minimized itself ignored the
  keyboard focus from then on and never came back.
- *The fix:* `set_mapped(true)` writes "iconic" for a window marked hidden
  (`set_suspended`), "normal" otherwise; `set_mapped(false)` writes "withdrawn".
  WebDE uses it in `set_minimized` (`src/wayland/xwayland.rs`).
- *Where it's from:* Smithay's `7b8ee4cf402716cbe1e6d55bee538ce148ff4bf8` ("handle WM_STATE
  correctly for unmapped and hidden windows"), its `set_mapped`.
- *Checked by:* `test_x11_hears_that_it_is_minimized` in
  `tests/wire/session/test_x11.py`.

**4. `src/xwayland/xwm/mod.rs`: a window can be full screen before it's shown.**

- *The bug:* an X11 app may write `_NET_WM_STATE` on its window before showing it, and Wine
  does that for a game that starts full screen or borderless. Smithay never read it, so the
  game was placed like any other window, down and to the right of the corner (2026-12-11).
- *The fix:* it's read when the app asks to show the window (`MapRequest`). `net_state` in
  `surface.rs` is `pub(super)` for that.
- *Where it's from:* Smithay's `5b299688e8e653cc8694a7fed964a4a43fe20c5e`, that part of it.
- *Checked by:* `test_the_screen_a_game_sees` in
  `tests/wire/session/test_x11.py`.

**5. `src/xwayland/xwm/mod.rs`: the work area. Ours, not from Smithay.**

- *Why:* X11 apps know the screen at its whole size, the room under the shell's bars too.
  `_NET_WORKAREA` tells them which part is free, so they don't put menus and windows under
  the bars. Smithay has nothing for it, and only its X11 window manager can write it.
- *What:* `X11Wm::set_work_area`, the `_NET_WORKAREA` atom, and that atom in
  `_NET_SUPPORTED`. WebDE calls it from `tell_x11_work_area` (`src/wayland/layer.rs`).
- *Checked by:* `test_the_screen_a_game_sees` in
  `tests/wire/session/test_x11.py`.

**6. `src/backend/allocator/dmabuf.rs`, `egl/display.rs`, `renderer/gles`: how a YUV buffer
encodes colours. Ours, not from Smithay.**

- *Why:* video players hand over frames as brightness and colour (YUV). The graphics driver
  turns them into RGB, and without being told it assumes the encoding of old TV (BT.601), so
  HD video came out with wrong colours. Only the code that imports the buffer can tell it.
- *What:* `Dmabuf::set_yuv_encoding` (with `YuvEncoding` and `YuvMatrix`), passed on as EGL
  hints in `create_image_from_dmabuf`. A buffer already imported with another encoding is
  imported again. WebDE sets it in `src/wayland/yuv.rs`.
- *Checked by:* `test_colours_of_a_video_players_buffers` in
  `tests/wire/session/test_gpu.py`.

**7. `src/xwayland/xwm/mod.rs`, `src/wayland/compositor/mod.rs`: X11 at the screen's scale.
Ours, not from Smithay.**

- *Why:* Smithay can have a client count in pixels of its own (`set_client_scale`, made for
  Xwayland), and WebDE uses it so that X11 apps are sharp. A few things around it were
  missing or wrong.
- *What:*
  - A new window's place and size were divided by the scale rounded down to a whole number
    (1.5 as 1); now by the scale itself, as everywhere else.
  - `set_work_area` (5, above) converts the area to X's pixels.
  - `SurfaceAttributes::client_scale` is public: WebDE works out the size of a surface from
    its buffer by itself (`view` in `src/picture/surfaces.rs`), with the scale of that commit.
  - `X11Wm::resources` and `set_resources`: the X resources, where WebDE writes `Xft.dpi`.
    Only its X11 window manager has a connection to X.
- *Checked by:* the tests "on a screen with a scale" in `tests/wire/session/test_x11.py`, and
  "an X11 app is sharp" in `tests/browser/default-shell/windows.spec.ts`.

**8. `Cargo.toml`: three compiler warnings are turned off** (`unused_imports`, `deprecated`,
`function_casts_as_integer`). Cargo hides warnings in crates from crates.io, but not in a
copy in the repo, and `tests/all.sh` allows none. This doesn't change what the code does.

**9. `src/xwayland/xwm/mod.rs`: more than plain text can be pasted from X11 apps.**

- *The bug:* to ask an X11 app for what it copied, Smithay looked the format up in a list it
  had never stored, so only the two formats it knows by heart (plain text) worked. Pictures
  and formatted text copied in an X11 app reached neither Wayland apps nor the browser.
- *The fix*, in `X11Wm::send_selection`: it asks the X server for the format by its name.
- *Where it's from:* Smithay's `018fce5729b16f95bc0ac4a485a9cef19dab0ad9` ("xwm: Don't
  re-check mime-type when property likely disappeared"), that part of it.
- *Checked by:* `test_formatted_text_from_an_app[x11]` in
  `tests/wire/session/test_clipboard.py`.

**10. `src/output.rs`, `src/wayland/output`: Wayland apps are told a screen of round sizes.
Ours, not from Smithay.**

- *Why:* Wine 11 keeps the screen size a game started with (or chose) against the one now as
  a fraction of 16 bits, times the DPI, and ends the game when it doesn't fit
  (`monitor_get_dpi: Assertion`). A page can have any size, so it often didn't: Alt+Tab out
  of Warframe with `PROTON_ENABLE_WAYLAND=1` ended it (2026-12-23). With multiples of 16 it
  always fits. Xwayland needs the exact size, as X takes no input outside its screen, and
  Smithay tells every client the same.
- *What:* `Output::set_mode_step`: the sizes in `wl_output` and `xdg_output` are rounded down to
  multiples of it, except for Xwayland. WebDE sets it to `SCREEN_STEP`
  (`src/session/viewers.rs`).
- *Until:* the Protons in use have Wine's newer code for this (`make_ratio` in
  `dlls/win32u/sysparams.c`), which has no such limit.
- *Checked by:* `test_the_screens_size_is_one_wine_can_count_with` in
  `tests/wire/session/test_windows.py`.

**11. `src/wayland/xwayland_shell.rs`: windows after a restart of Xwayland. Ours, not from
Smithay.**

- *The bug:* Xwayland numbers its surfaces, and Smithay finds a window's surface by that
  number. A new Xwayland counts from 1 again, but Smithay still knew the surfaces of the one
  that crashed: when X11 named a window's surface before the surface's first commit, the
  window got the dead one of that number, and stayed blank.
- *The fix:* `surface_for_serial` leaves out surfaces that are gone. The window then gets its
  surface at that first commit, as usual.
- *Checked by:* `test_xwayland_dies` in `tests/wire/recovery/test_helpers.py`, though only
  about 1 run in 50 failed without it.

**12. `src/input/touch/mod.rs`: a touch can be cancelled. Ours, not from Smithay.**

- *The bug:* `TouchHandle::cancel` left out every finger whose last event had been followed
  by a `frame`, which WebDE (like any compositor) sends each time. So an app never heard that
  the browser had taken a touch back, or that its page was gone, and kept the finger as down.
- *The fix:* it cancels all fingers that are down.
- *Checked by:* `test_touch` and `test_fingers_are_let_go_when_the_page_goes` in
  `tests/wire/session/test_input.py`.

### Changing it

Change Smithay only for a bug WebDE can't work around, and prefer a fix Smithay already has.
Then update `smithay.patch` and this page in the same commit. From `vendor/`, with the
unpacked release in `RELEASE`:

    diff -ruN -x .cargo-ok RELEASE smithay > smithay.patch

The copy is meant to be temporary: it should move to a git repository of its own, and go
away once WebDE uses a Smithay with these fixes (5, 6, 10, 11 and 12 would have to be offered to them; both in `future_work.md`, item 30).
