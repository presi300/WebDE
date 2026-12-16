# How WebDE works

For anyone changing WebDE's code. It explains how the parts fit together and where things
live. Options, the HTTP API and the wire protocol are listed in full in the
[reference](REFERENCE.md); the rules for new code are in [CONVENTIONS.md](CONVENTIONS.md).
Building another shell on the client library: [SHELLS.md](SHELLS.md); apps in WebDE:
[APPS.md](APPS.md).

## The parts

WebDE is one binary (`webde`, from `src/`) and a web client (`web/`, React + TypeScript)
embedded in it at build time (`build.rs`). The binary runs in one of three roles:

- **The front server** (plain `webde`): serves the web client and its JSON API, logs
  browsers in, starts and ends sessions, and connects browser tabs to them. It's also the
  polkit authentication agent (`src/polkit.rs`). It holds no desktop state.
  (`src/server/`)
- **A session** (`webde --session-id <id>`, started by the server): one desktop. It's a
  headless Wayland compositor built on [Smithay](https://github.com/Smithay/smithay), with
  its own Xwayland, private D-Bus bus, sound devices, tray host and portal backend. It
  streams window contents to the browser and does what the browser tells it. (`src/main.rs`
  sets it up; most of `src/` is its parts.)
- **A command-line tool** (`--login-link`, `--pair`, `--set-password`, `--report`, …):
  runs once and exits, mostly by reading and writing files the server also reads.

The **browser is the window manager and the shell**: window positions, stacking, focus,
decorations, maximize/minimize, bars, widgets and settings are all in the page. The
compositor never decides layout.

```text
browser tab (web/)            front server          session (one per desktop)
┌──────────────────────┐      ┌──────────────┐      ┌──────────────────────────┐
│ React shell, Session │─────▶│ src/server/  │      │ compositor (Smithay),    │
│ (HTTP, JSON API)     │◀─────│ http, login, │      │ Xwayland, D-Bus, sound,  │
│                      │      │ api, proxy   │      │ tray, portals            │
│ net-worker.js:       │ WS   │              │ unix │                          │
│ socket, decoding,    │═════▶│ proxy.rs ════│═════▶│ web.rs ↔ browser.rs      │
│ canvases             │/s/id │              │ sock │                          │
└──────────────────────┘      └──────────────┘      └────────────┬─────────────┘
                                                                 │ Wayland / X11
                                                          apps (foot, …)
```

**The kiosk** is WebDE on the machine's own screen. A login-screen session
(`nix/session.nix`) starts the server, then sway running Chromium full screen. Chromium
logs in with a one-time token from `webde --kiosk-token`. To WebDE it's an ordinary
browser on loopback. `src/kiosk.rs` turns the `[kiosk]` settings into a sway config
snippet and reloads sway.

Other ways to run it:
- by hand (`webde`, or `cargo run --release`)
- as a system login session of its own (`contrib/webde@.service`)
- through the NixOS module (`nix/module.nix`), which sets up the user service and the
  login-screen session

## A session's life

1. **Start.** The server writes `<id>.json` in the runtime directory
   (`$XDG_RUNTIME_DIR/webde`), then starts `webde --session-id <id>`. The session's
   settings travel as TOML in `WEBDE_SESSION_CONFIG`. The session runs in a process
   session of its own (`setsid`): the server's terminal and its exit don't reach it
   (`src/sessions.rs`).
2. **Set-up** (`run_session` in `src/main.rs`):
   - the Wayland display and its globals (`src/state.rs`, `src/protocols.rs`)
   - Xwayland (`src/xwayland.rs`)
   - the private D-Bus bus (`src/dbus.rs`)
   - the sound devices (`src/audio.rs`)
   - the tray and notification host (`src/tray.rs`)
   - the portal backend (`src/portal.rs`)

   It then writes `<id>.run.json` (pid, display names) and listens on `<id>.sock`.
3. **The event loop** (calloop) does all compositor work on one thread. Its sources:
   - Wayland clients
   - messages from browser connections (`web.rs` threads, over a channel)
   - finished encodes
   - audio chunks
   - timers: the frame pump every 16 ms (`TICK`), link statistics, the running-apps report
4. **Tabs attach and detach.** A tab opens `/s/<id>`, and the server (`server/proxy.rs`)
   passes the WebSocket byte for byte to `<id>.sock`. A session has one viewer: a new
   connection takes over and the old one gets `replaced`. With no viewer, apps keep running
   (their frame callbacks are released), but nothing is composed or sent. The server also
   uses `/.webde-control` on the same socket for requests of its own, such as closing apps.
5. **The server restarts.** Sessions keep running. The server reads the runtime directory
   and finds them again.
6. **End.** The server sends SIGTERM. The session stops its event loop, unloads its sound
   devices, removes its files and exits, and its apps lose their display. A session that
   dies unexpectedly leaves a crash report (`src/logging.rs`).

While it runs, helpers that die are started again (`src/restart.rs`: Xwayland, the bus,
the sound devices), a watchdog thread notices a stuck main loop and keeps the
`<id>.alive` heartbeat the server reads for `responding` (`src/watchdog.rs`), and the
layout (apps and windows) is saved every 10 s for restoring it after a crash or a
shutdown (`src/layout.rs`). A restored session has its old id, and `WEBDE_SESSION_RESTORE`
set: it starts the saved apps again and gives their windows, as they appear, their saved
size and `wm`.

Window state the page decides (position, stacking, maximized…) is sent to the session
(`wm`) and kept there. The next tab gets it back with each window, so a reload or another
device shows the desktop as it was.

## Life of a frame

1. An app commits a buffer. Shared memory is copied at once; a GPU dmabuf is kept, and
   `src/gpu.rs` reads it back only when its window is composed, so frames that are never
   sent cost nothing. Buffers replaced before that go back to the app once per refresh
   (`frame::free_spent_paced`): a game without VSync draws a few frames per refresh, not
   thousands. One that's on screen as video stays with us until the next one is. `src/state.rs` marks the window dirty.
2. Every `TICK`, `browser::pump_frames` goes over the dirty windows. If the window isn't
   waiting on unacknowledged frames, `src/frame.rs` flattens its surface tree (root and
   subsurfaces) into one image and finds the changed rectangle. A window that's being
   sent as video isn't read back at all if the GPU also encodes it: `frame::draw_window`
   draws its surfaces into a GPU buffer of ours (`gpu::Targets`), and the encoder takes
   that. The window's image falls behind meanwhile; `compose_window` catches up, with one
   read, when it's needed again: the window settles and is sharpened, it turns
   see-through, or the encoder is behind and no buffer is free.
3. `src/stream.rs` picks a codec for each changed region (`WinStream::plan`): PNG or WebP
   for small or translucent changes, JPEG when bandwidth is short, H.264 (`src/video.rs`,
   VAAPI or x264) for windows that keep changing. The job goes to the window's encoder
   thread, so the event loop moves on. For a window drawn on the GPU, that thread waits
   for the drawing to finish, and the GPU converts the colours (FFmpeg's `scale_vaapi`)
   and encodes. If the encoder can't take our buffers, plain ones (linear) are tried, then
   windows are read back for it as before.
4. The encoder thread writes the frame message (binary kind 7: window, sequence number,
   codec, rectangle) straight to the WebSocket.
5. In the page, `web/packages/client/src/net-worker.js` owns the socket. It decodes the frame
   (`createImageBitmap`, or WebCodecs for H.264) and draws it into the window's
   OffscreenCanvas, so frames never touch the page's main thread. It acknowledges each frame
   once it's drawn.
6. The session uses the acknowledgements for flow control (frames in flight per window) and
   to estimate bandwidth. It sends the estimate to the page every second (`net`). Lossy
   areas are re-sent losslessly once they stop changing.

Cursors, sound, clipboard images, window icons and drag icons travel on the same socket as
other binary kinds; REFERENCE.md lists them.

## Life of a key press

1. The page keeps keyboard focus on a hidden textarea, the keysink
   (`web/packages/client/src/session/page.ts`).
2. Shortcuts first (`web/packages/client/src/session/shortcuts.ts`): keys bound to a shell
   action run it and stop there; the app is sent key-ups for keys it already had (Alt).
   While the window switcher is open, it has every key (`shortcuts.grab`). Then apps'
   global shortcuts (`Session.appShortcuts`, from the GlobalShortcuts portal): a match
   goes to the session as `app_shortcut` press and release instead of to the focused app.
   A shortcut that sends keys to an app sends `send_keys` (the app's front window and the
   keys): the session lends that window the keyboard, presses and releases them, and gives
   it back (`browser.rs`, `send_keys`).
3. `web/packages/client/src/session/keyboard.ts` maps the key's `code` to a Linux evdev code
   (`web/packages/client/src/session/evdev.ts`), applies the shortcut settings (`keys.ts`) and sends
   `{t:'key', code, pressed}`. Text from input methods and phone keyboards goes as
   `ime_preedit`/`ime_commit`/`text` instead (`src/ime.rs`).
4. In the session, `src/web.rs` passes the message to the event loop. `src/browser.rs`
   (`In::Key`) feeds it to the Smithay seat's keyboard, with the keymap from the
   `[keyboard]` settings. Smithay sends it to the focused window. For X11 windows,
   `src/focus.rs` and Xwayland do the rest.

Pointer input follows the same path (`pointer.ts` → `motion`/`button`/`axis`/`pinch`/`pen` →
`In::…` → the seat). Coordinates are window-local, because only the page knows where windows are.
Focus works the same way: the page decides and sends `focus`.

## Logging in

- `src/access.rs`: who may use WebDE. One-time login links, device cookies (only their
  hash is stored, in `devices.json`), local logins, locking.
- `src/password.rs`: the password that unlocks a locked device.
- `src/trust.rs` and `crates/webde-ticket/`: login services (WebDE-auth), their pairing,
  and the signed tickets they issue.
- `src/server/login.rs`: the HTTP side (`/login`, `/handoff`, the login service's calls).
- `src/server/parse.rs`: everything read from a browser before it's trusted (fuzzed).
- `src/server/http.rs` (`respond`): adds the security headers to every answer.

REFERENCE.md's "Logging in" and "Protections" sections describe the behaviour.

## Where things live

**Server** (`src/server/`):

| File | What it does |
|---|---|
| `mod.rs` | start-up, accepting connections, routing, connection limits, locking |
| `http.rs` | connections, request heads and bodies, responses and their headers |
| `shell.rs` | the shell's files: built in (the `embedded-shell` feature) or from `shell_dir` |
| `parse.rs` | parsing requests, queries, cookies, host names and origins (standard library only; fuzzed) |
| `login.rs` | `/login`, `/handoff`, the login service's calls, checking passwords |
| `proxy.rs` | a tab's WebSocket to its session, and the control connection |
| `api/` | the JSON API by area: `account.rs`, `session.rs`, `system.rs`; `mod.rs` runs the common checks |

**Session** (`src/`):

| File | What it does |
|---|---|
| `main.rs` | picks the role; the session's set-up and event loop |
| `state.rs` | compositor state, core protocol handlers (surfaces, xdg-shell, seat, output) |
| `protocols.rs` | smaller protocol handlers: decorations, dmabuf, activation, viewporter, scaling |
| `extras.rs` | idle inhibit/notify, dialogs, shortcut inhibitors, bell |
| `yuv.rs` | how video players' GPU buffers encode colours (color-representation) |
| `toplevel_icon.rs`, `toplevel_drag.rs` | icons apps give their windows; windows that go with a drag and drop |
| `app_sessions.rs` | apps that remember their windows (xdg-session-management, its code made from `protocol/`'s XML) |
| `layer.rs` | wlr-layer-shell (bars, launchers, overlays from apps) |
| `xwayland.rs`, `focus.rs` | X11 apps, and keyboard focus for both kinds of window |
| `web.rs` | the session's socket: accepting browser connections |
| `browser.rs` | everything that crosses the socket: input, window-manager messages, the frame pump |
| `frame.rs` | copying buffers, flattening surface trees, diffing, still-image encoding |
| `gpu.rs` | importing and reading back GPU buffers |
| `stream.rs` | codec choice, encoder threads, flow control, bandwidth estimate |
| `video.rs` | H.264 through FFmpeg |
| `pointer.rs` | pointer constraints and relative motion (Pointer Lock) |
| `sandbox.rs` | telling sandboxed apps (Flatpak) apart, and what they don't get |
| `pen.rs` | pens: as a tablet for apps that know them, as a mouse for the others |
| `ime.rs` | text-input-v3 from the browser's input method |
| `clipboard.rs`, `dnd.rs` | clipboard between Wayland, X11 and the browser; drag and drop |
| `audio.rs`, `opus.rs`, `mixer.rs` | the session's sound devices and streaming (Opus encoding through FFmpeg's libopus); volumes |
| `dbus.rs` | the private session bus |
| `tray.rs` | StatusNotifierItem host and notifications |
| `media.rs` | MPRIS players, for the page's media controls |
| `portal.rs` | WebDE's xdg-desktop-portal backend (file chooser, settings, global shortcuts, …) |
| `gamepad.rs` | virtual controllers (uinput) for the browser's gamepads |
| `procs.rs` | the session's running apps, including ones without windows |
| `restart.rs` | starting a session's helpers again when they die (Xwayland, the bus, the sound devices) |
| `watchdog.rs` | noticing a stuck main loop; the heartbeat behind `responding` |
| `layout.rs` | saving the session's apps and windows, and bringing them back |

**Used by the server, or by both** (`src/`):

| File | What it does |
|---|---|
| `config.rs` | the settings and their built-in defaults; command-line options |
| `settings.rs` | the settings' layers (built-in, system defaults, config.toml, command line), where each value comes from, saving changes |
| `sessions.rs` | starting, finding and ending sessions (runtime-directory files) |
| `access.rs`, `password.rs`, `trust.rs` | logging in (see above) |
| `tls.rs` | HTTPS: the certificate, and the TLS relay |
| `kiosk.rs` | the kiosk's sway settings |
| `monitor.rs` | the system monitor's numbers, and ending a process from it |
| `icons.rs` | app icons (the session's window icons, the server's app list) |
| `cursors.rs` | cursor themes, served to the page as images |
| `hostapps.rs` | single-instance apps running outside WebDE (closing them on the host) |
| `polkit.rs` | the polkit authentication agent (the server registers it; prompts reach the page through `/api/auth`) |
| `logging.rs` | log files, levels, crash reports, bug reports |

**Web client** (`web/`, npm workspaces): a client library that a shell is built on
(`packages/client`, `@webde/client`), and the default shell around it (`packages/shell`,
`@webde/shell`, a Vite + React app; its build is what the binary embeds). The library talks
to the server and the sessions, draws app windows, sends them input and manages them; it
has no React and never imports the shell, which imports it only as `@webde/client` (and
`@webde/client/react` for the hooks, `@webde/client/base.css` for the styles its elements
need). Any shell built on it can be served instead of the default one (`shell_dir`; see
[SHELLS.md](SHELLS.md)); `examples/minimal-shell` is one, with no framework.

In `packages/client/src/`:

| Path | What it does |
|---|---|
| `index.ts` | the library's entry point: everything a shell may use |
| `api.ts` | the JSON API |
| `session/Session.ts` and its layers | one attached session, built in layers (below) |
| `session/manager.ts` | the sessions attached to this tab |
| `session/apps.ts` | launching apps, and apps open in other sessions |
| `session/audio.ts`, `media.ts`, `gamepads.ts` | sound and microphone, media keys, controllers |
| `session/globalInput.ts`, `keys.ts`, `shortcuts.ts`, `evdev.ts`, `prefs.ts` | page-wide input, keyboard settings, the shortcut registry, key codes, streaming settings |
| `session/policy.ts` | the shell's hooks into the window manager (placing and maximizing windows) |
| `base.css` | the styles the library's elements need (canvas, input area, keysink) |
| `net-worker.js` | the network worker: socket, decoding, drawing |
| `look.ts`, `prompts.ts` | what the shell supplies: its look (for apps), its dialogs |
| `protocol.ts` | the protocol version, checked against the server's and each session's |
| `cursors.ts`, `kiosk.ts` | the cursor theme; whether this is the kiosk |
| `store.ts`, `log.ts`, `tree.ts` | change notifiers and toasts; page errors sent to the server's log; settings as JSON trees |
| `react.ts` | React hooks for the library |

In `packages/shell/src/`:

| Path | What it does |
|---|---|
| `main.tsx`, `App.tsx` | the shell's entry point (login or lock screen, or the desktop) and layout |
| `shell/` | the shell's saved layout and look (`config.ts`), logging out (`logout.ts`), its shortcuts' actions and default keys (`shortcuts.ts`) |
| `kit/` | the component kit every screen is built from: design tokens (`tokens.css`), the theme's colours (`theme.ts`), buttons, fields, fields with suggestions and paths, lists to put in order, choosers (cards with pictures, colours, levels), tables, meters, a calendar, lists, menus, popovers, dialogs, setting rows, the sidebar layout, title bars, window cards, tiles, notifications, the bar of pending changes and the card in the middle of the screen (`index.ts`); `Gallery.tsx` shows them all at `#gallery` |
| `components/` | the shell's React components (below) |

The components (`web/packages/shell/src/components/`):
- `bar/`: the bars (`Bar.tsx`) and their modules (`modules.tsx`: the list, with names,
  icons, options and views): the launcher (`AppMenu.tsx`; its categories, search,
  Frequent row and keys in `launcher.ts`), the task manager
  (`TaskManager.tsx`; apps and their windows grouped in `apps.tsx`), the status menu
  (`Status.tsx`), sessions, tray and running apps, clock and calendar
- `thumb.tsx`: a window's still and icon (task manager previews, the window switcher, the
  mobile app switcher)
- `WindowSwitcher.tsx`: the window switcher (Alt+Tab)
- `AppShortcuts.tsx`: the dialog when an app asks for global shortcuts (their list is in
  Settings → Keyboard shortcuts, `settings/shortcuts.tsx`, with the editors in
  `settings/shortcutEditor.tsx`)
- `Desktop.tsx`: wallpaper, icons, desktop widgets
- `SessionDesktop.tsx`: one session's windows
- `Windows.tsx`: window frames and popups
- `Mobile.tsx`: the mobile shell
- `WebApps.tsx`: opens Settings and the system monitor (each loaded on first use)
- `settings/`: Settings: every setting as data (`model.ts`: label, description, search words, section, advanced, where it's kept, its control), the sections' lists (`appearance.tsx`, `desktop.tsx`, `sound.tsx`, `input.tsx`, `shortcuts.tsx`, `streaming.tsx`, `apps.tsx`, `system.tsx`), the pictures of choices (`previews.tsx`), the search, and the window (`Settings.tsx`) with the Save bar for system settings (`state.tsx`)
- `Devices.tsx`: devices, and the login and lock screens
- `Kiosk.tsx`: the kiosk's settings (in Displays & input; its shortcuts in Keyboard shortcuts)
- `Sound.tsx`, `Media.tsx`: sound and media
- `monitor/`: the system monitor (`Monitor.tsx`: its pages; `data.ts`: polling and history; `Processes.tsx`, `Performance.tsx`, `Sessions.tsx`)
- `FileDialog.tsx`: apps' file dialogs
- `Auth.tsx`: password prompts
- `ui.tsx`: shared pieces (icons, popovers, menus, dialogs, toasts)

`Session` is built in layers, one file each, every layer extending the one before:
`connection.ts` → `windows.ts` → `move.ts` → `pointer.ts` → `keyboard.ts` → `Session.ts`.
Types are in `types.ts`; helpers shared by the layers are in `page.ts`. A layer that needs
something from a later one declares it `abstract`, so tsc checks it's provided.

**Elsewhere:**
- `crates/webde-ticket/`: login tickets and pairing, a crate of their own so WebDE-auth
  uses the same code
- `vendor/smithay/`: Smithay 0.7.0 with a patch of ours, used instead of the release;
  [vendor/README.md](../vendor/README.md) describes the patch
- `nix/`: package, NixOS module, login-screen session
- `contrib/`: a systemd unit
- `tests/`: every check in one command (`tests/all.sh`), the smoke test, HTTP fuzzer,
  session test (`tests/session.sh`, `tests/session_test.py`) and its apps (`tests/apps/`),
  the recovery test (`tests/recovery.sh`, `tests/recovery_test.py`) and the shell test
  (`tests/shell.sh`, `tests/shell_test.py`)
- `web/examples/minimal-shell/`: the example shell (see SHELLS.md)
- `fuzz/`: the cargo-fuzz target for `parse.rs`
- `examples/`: encoder benchmarks

## Testing

**`nix develop -c ./tests/all.sh`** runs every check below (and the build and clippy) and
lists what failed. Each test starts a WebDE of its own on a spare port with temporary
folders; none touches a running WebDE or anything user-wide.

- **`nix develop -c ./tests/smoke.sh`** builds everything and starts a WebDE of its own,
  on a spare port with temporary folders. It checks:
  - logins and the security headers
  - the settings' layers: system defaults, your changes and Reset, locked deployment
    settings, the command line, migrating an old config.toml
  - a session, with an app that draws and takes keyboard and mouse input
  - sound
  - reconnecting and locking
  - 1500 mangled requests to everything reachable without a login (`tests/fuzz_http.py`)

  It talks the wire protocol itself, so **it doesn't run the web client**.
- **`nix develop -c ./tests/session.sh`**: what a session does for apps, over the wire
  protocol (no browser), with the test apps in `tests/apps/` (`tests/apps/probe.py`, a GTK app driven
  through a FIFO that logs what it gets; `tests/apps/layer.py`, a layer-shell bar or launcher;
  `tests/apps/tray_item.py`; `tests/apps/media_player.py`). It checks:
  - windows: resize, maximize and fullscreen requests, dialogs, menus, closing; the same
    for an X11 app through Xwayland
  - layer-shell: the work area, a launcher taking the keyboard
  - the clipboard both ways
  - D-Bus: the private bus, notifications and their actions, the tray and its menu, media
    players
  - activation: apps don't come to the front on their own
  - the mixer (read-only: WirePlumber would remember a volume change user-wide)
  - the microphone: the browser's reaches an app recording in the session
  - input: side buttons, touchpad scrolling and its end, touch
  - a second session, independent of the first, ending

  `--only windows,x11` runs some checks; `--keep` keeps the logs.
- **`nix develop -c ./tests/recovery.sh`**: a session getting over failures, caused on
  purpose to the test's own processes only. It checks:
  - Xwayland killed: started again on the same display, a new X11 app works
  - the session's bus killed: started again, a new tray icon shows
  - the session's own speaker removed (as a sound server restart does): set up again, an
    app playing shows in the mixer
  - the session frozen (SIGSTOP): "not responding", then responding again
  - a session killed: offered for restoring, restored with its windows' places and sizes;
    ended, not offered; with `session.restore = "always"`, back by itself, but not in a loop

  `--only`, `--keep` as above.
- **`cargo test --workspace`**: unit tests: logins and locking, passwords, pairing and
  tickets, request parsing, logging, the kiosk's sway snippet, the settings' layers
  (`src/settings/tests.rs`), restart limits, the watchdog, matching restored windows, the
  logout check.
- **Fuzz targets** (`fuzz/`, `crates/webde-ticket/fuzz/`): see REFERENCE.md's Development
  section for the commands.
- **`nix develop -c ./tests/shell.sh`** builds the example shell and WebDE, serves the
  shell with `shell_dir` and drives it in headless Chromium: logging in, an app window
  (placed by the shell's window policy, started with the shell's own settings) that draws,
  moves, takes keys and closes, saving the shell's settings, and no page errors. It tests
  the client library as a shell uses it.
- **`nix develop -c ./tests/ui.sh`** builds WebDE and drives the default shell in headless
  Chromium (`tests/ui_test.py`): the app menu opens with its search focused and filters,
  and works by keyboard (Alt+F1 and Super, through the shortcut registry, categories, Enter, the Frequent row, WebDE's
  own entries, the empty state);
  the status menu shows the connection and opens Settings, which has every section; its
  search finds
  settings across sections (choices and advanced ones too), marks the words, shows an empty
  state, clears with Escape and shows the first result with Enter; Advanced unfolds; a
  system setting changed in the results is saved to config.toml with the Save bar and
  reset; a shell setting applies at once; the desktop's "Change wallpaper…" opens at that
  setting; the kiosk's settings (with its answers faked in the page) show and send changes; the
  Streaming section shows live numbers, keeps a quality picked on its cards, and its
  resolution slider makes an app draw at a quarter of the pixels and back;
  the task manager starts a pinned app, marks its windows, opens another on a middle-click,
  shows the windows with stills on hover (without taking the keyboard) and lists them on a
  click, closes one from its preview, and switches to a button per window; window buttons
  sit on the left and leave the keyboard with the app; the title bar's menu works by
  keyboard; a rename dialog takes Enter and Escape; an app's file dialog lists, selects by
  keyboard, finds a folder below by searching, opens it, goes up and returns the file; an
  app's notification shows its actions and can be dismissed; desktop widgets are added and
  removed from their menus; the launcher opens the system monitor, which finds a process by its command
  line and ends it with Delete, ends an app from its menu, shows a resource in detail and
  marks this tab's session; an authentication prompt
  (faked in the page) takes the password with Enter; the session picker opens a session; a
  mobile session shows its home screen and quick settings; a password change elsewhere locks
  the browser, whose lock screen refuses a wrong password and takes the right one; without
  its cookie the browser shows the login screen; no page errors. Other changes to the default shell are also checked by running it in a
  browser against a WebDE on a spare port.
