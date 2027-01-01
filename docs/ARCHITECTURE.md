# How WebDE works

For anyone changing WebDE's code. It explains how the parts fit together and where things
live. Options, the HTTP API and the wire protocol are listed in full in the
[documentation's other pages](README.md); the rules for new code are in [CONVENTIONS.md](CONVENTIONS.md).
Building another shell on the client library: [SHELLS.md](SHELLS.md); apps in WebDE:
[APPS.md](APPS.md).

## The parts

WebDE is one binary (`webde`, from `src/`) and a web client (`web/`, React + TypeScript)
embedded in it at build time (`build.rs`, which also
collects the licences of the libraries it's built from: `build/licences.rs`). The binary runs in one of three roles:

- **The front server** (plain `webde`): serves the web client and its JSON API, logs
  browsers in, starts and ends sessions, and connects browser tabs to them. It's also the
  polkit authentication agent (`src/server/polkit.rs`). It holds no desktop state.
  (`src/server/`)
- **A session** (`webde --session-id <id>`, started by the server): one desktop. It's a
  headless Wayland compositor built on [Smithay](https://github.com/Smithay/smithay), with
  its own Xwayland, private D-Bus bus, sound devices, tray host and portal backend. It
  streams window contents to the browser and does what the browser tells it. (`src/session/mod.rs`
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
(`contrib/webde-session`, which `nix/session.nix` and the `.deb` install) starts the server, then sway running Chromium full screen. Chromium
logs in with a one-time token from `webde --kiosk-token`. To WebDE it's an ordinary
browser on loopback. `src/server/kiosk.rs` turns the `[kiosk]` settings into a sway config
snippet and reloads sway.

Other ways to run it:
- by hand (`webde`, or `cargo run --release`)
- as a service of the user's, next to their desktop (`contrib/webde.service`)
- as a system login session of its own (`contrib/webde@.service`)
- through the NixOS module (`nix/module.nix`), which sets up the user service and the
  login-screen session

## A session's life

1. **Start.** The server writes `<id>.json` in the runtime directory
   (`$XDG_RUNTIME_DIR/webde`), then starts `webde --session-id <id>` and notes its process in
   `<id>.process.json`. The session's
   settings travel as TOML in `WEBDE_SESSION_CONFIG`. The session runs in a process
   session of its own (`setsid`): the server's terminal and its exit don't reach it
   (`src/sessions.rs`).
2. **Set-up** (`run` in `src/session/mod.rs`):
   - the Wayland display and its globals (`src/session/state.rs`, `src/wayland/protocols.rs`)
   - Xwayland (`src/wayland/xwayland.rs`)
   - the private D-Bus bus (`src/services/dbus.rs`)
   - the sound devices (`src/sound/audio.rs`)
   - the tray and notification host (`src/services/tray.rs`)
   - the portal backend (`src/services/portal.rs`)

   It then writes `<id>.run.json` (pid, display names) and listens on `<id>.sock`.
3. **The event loop** (calloop) does all compositor work on one thread. Its sources:
   - Wayland clients
   - messages from browser connections (`web.rs` threads, over a channel)
   - finished encodes
   - audio chunks
   - timers: the frame pump every 16 ms while there is something to do (`pump::TICK`), link statistics, the running-apps report
4. **Tabs attach and detach.** A tab opens `/s/<id>`, and the server (`server/proxy.rs`)
   passes the WebSocket byte for byte to `<id>.sock`. One tab has the desktop: a new
   connection takes over and the old one gets `replaced`. Beside it, a window can have a tab of
   its own (`/s/<id>?window=<n>`), with its own frames, bandwidth estimate, settings and scale
   (`src/session/viewers.rs`). With no viewer, apps keep running
   (their frame callbacks are released), but nothing is composed or sent. The server also
   uses `/.webde-control` on the same socket for requests of its own, such as closing apps.
5. **The server restarts.** Sessions keep running. The server reads the runtime directory
   and finds them again.
6. **End.** The server sends SIGTERM. The session stops its event loop, unloads its sound
   devices, removes its files and exits, and its apps lose their display. A session that
   dies unexpectedly leaves a crash report (`src/logging.rs`).

While it runs, helpers that die are started again (`src/session/restart.rs`: Xwayland, the bus,
the sound devices), a watchdog thread notices a stuck main loop and keeps the
`<id>.alive` heartbeat the server reads for `responding` (`src/session/watchdog.rs`), and the
layout (apps and windows) is saved every 10 s for restoring it after a crash or a
shutdown (`src/session/layout.rs`). A restored session has its old id, and `WEBDE_SESSION_RESTORE`
set: it starts the saved apps again and gives their windows, as they appear, their saved
size and `wm`.

Window state the page decides (position, stacking, maximized…) is sent to the session
(`wm`) and kept there. The next tab gets it back with each window, so a reload or another
device shows the desktop as it was.

## Life of a frame

1. An app commits a buffer. Shared memory is copied at once; a GPU dmabuf is kept, and
   `src/picture/gpu.rs` reads it back only when its window is composed, so frames that are never
   sent cost nothing. Buffers replaced before that go back to the app once per refresh
   (`surfaces::free_spent_paced`): a game without VSync draws a few frames per refresh, not
   thousands. One that's on screen as video stays with us until the next one is. `src/session/state.rs` marks the window dirty.
2. Every `TICK`, `pump::pump_frames` (`src/session/pump.rs`) goes over the dirty windows. If the window isn't
   waiting on unacknowledged frames, `src/picture/frame.rs` flattens its surface tree (root and
   subsurfaces) into one image and finds the changed rectangle. A window that's being
   sent as video isn't read back at all if the GPU also encodes it: `frame::draw_window`
   draws its surfaces into a GPU buffer of ours (`gpu::Targets`), and the encoder takes
   that. The window's image falls behind meanwhile; `compose_window` catches up, with one
   read, when it's needed again: the window settles and is sharpened, it turns
   see-through, or the encoder is behind and no buffer is free.
3. `src/picture/stream.rs` picks a codec for each changed region (`WinStream::plan`): PNG or WebP
   for small or translucent changes, JPEG when bandwidth is short, H.264 or HEVC (`src/picture/video.rs`,
   VAAPI, Vulkan or x264) for windows that keep changing. The job goes to the window's encoder
   thread (`src/picture/encoder.rs`), so the event loop moves on. For a window drawn on the GPU, that thread waits
   for the drawing to finish, and the GPU converts the colours (FFmpeg's `scale_vaapi`, or our shader
   for Vulkan, `vulkan_frames.rs`) and encodes. x264 takes pixels: the GPU copies the drawn window to
   memory (`Gpu::fetch`), and the encoder's thread reads it there (`Fetched`). The same goes for one
   window whose size the GPU doesn't encode, and for a GPU's encoder that takes our buffers neither
   as they are nor in plain rows (linear). Of a window composed by us, the thread gets only what changed
   since the last frame (`Picture::Changed`): it keeps that one, and converts the colours of just those parts
   (`yuv.rs`).
4. The encoder thread writes the frame message (binary kind 7: window, sequence number,
   codec, rectangle) straight to the WebSocket.
5. In the page, `web/packages/client/src/net-worker.js` owns the socket. It decodes the frame
   (`createImageBitmap`, or WebCodecs for video) and draws it into the window's
   OffscreenCanvas, so frames never touch the page's main thread. It acknowledges each frame
   once it's drawn. Video that comes in bunches is drawn one picture per refresh of the
   screen (`pace`); a full-screen game with fewer pixels than the screen is enlarged to it
   (`enlarge`).
6. The session uses the acknowledgements for flow control (frames in flight per window) and
   to estimate bandwidth (`src/picture/net.rs`). It sends the estimate to the page every second (`net`). Lossy
   areas are re-sent losslessly once they stop changing, piece by piece while the rest of
   the window moves on (`src/picture/lossy.rs`). In a window that's video, the page then draws
   the video only where things still move (`video_parts`; drawn aside and copied over,
   because clipping makes Chromium fade the pixels beside them). Apps often say that much more
   changed than did; the GPU compares such a frame with the last one
   (`frame::note_changes`, `Gpu::different_tiles`).

Cursors, sound, clipboard images, window icons and drag icons travel on the same socket as
other binary kinds; [the wire protocol](reference/wire-protocol.md#binary-messages) lists them.

### What slows it down

Each busy window's second is added up (`src/picture/frame_log.rs`: frames drawn and sent, and
what they waited for). `src/session/slow.rs` looks for signs of trouble in it, in how late the
main loop runs, in the bandwidth estimate, and in what the page says of the pictures that
never reached the screen (`shown`, counted in `net-worker.js` against the screen's refreshes).
If there's one, it reads how busy the CPU and GPU are and names one cause. The page gets it with `net`
(`slow`) and shows it in the status menu, the quick settings, the *Stream monitor* widget and
Settings → Streaming (`web/packages/shell/src/components/Slowdown.tsx`); the log has it with
its numbers.

A window that moves again after a rest gets a line of its own in the log (at `debug`): how the
page showed each of its first seconds (`web/packages/client/src/starts.ts`).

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
   `ime_preedit`/`ime_commit`/`text` instead (`src/input/ime.rs`).
4. In the session, `src/web.rs` passes the message to the event loop. `src/session/browser.rs`
   (`In::Key`) feeds it to the Smithay seat's keyboard, with the keymap from the
   `[keyboard]` settings. Smithay sends it to the focused window. For X11 windows,
   `src/wayland/focus.rs` and Xwayland do the rest.

Pointer input follows the same path (`pointer.ts` → `motion`/`button`/`axis`/`pinch`/`pen` →
`In::…` → the seat). Coordinates are window-local, because only the page knows where windows are.
Focus works the same way: the page decides and sends `focus`.

## Logging in

- `src/login/access.rs`: who may use WebDE. One-time login links, device cookies (only their
  hash is stored, in `devices.json`), local logins, locking.
- `src/login/password.rs`: the password that unlocks a locked device.
- `src/login/trust.rs` and `crates/webde-ticket/`: login services (WebDE-auth), their pairing,
  and the signed tickets they issue.
- `src/server/login.rs`: the HTTP side (`/login`, `/handoff`, the login service's calls).
- `src/server/parse.rs`: everything read from a browser before it's trusted (fuzzed).
- `src/server/http.rs` (`respond`): adds the security headers to every answer. A connection carries
  more than one request only while it's beyond doubt where each ends (`Req.clear_end`); otherwise
  it's closed after the answer. An answer from the API is compressed only for the page's own
  requests, so that another site can't learn about its contents from its size.

How it behaves: [Logging in](guide/logging-in.md).

## Where things live

The binary is two programs in one: the **server**, and a **session** (a desktop), each its
own process. `src/` has a folder per job. The top level holds only what picks between them
and what both use. [CONVENTIONS.md](CONVENTIONS.md#where-a-new-file-goes) says where a new
file goes.

| Folder | Runs in | What it's for |
|---|---|---|
| `src/*.rs` | both | the start, and what both use |
| `src/server/` | server | the web server and its API, and what's about the machine, not one session |
| `src/login/` | server | who may use WebDE |
| `src/session/` | session | a desktop: its set-up, state, apps and recovery |
| `src/wayland/` | session | the protocols apps speak |
| `src/input/` | session | input that takes more than handing it to the app |
| `src/picture/` | session | windows on their way to the browser |
| `src/sound/` | session | sound devices, streaming, volumes |
| `src/feed/` | session | video a browser sends for apps: its camera, shared screens |
| `src/services/` | session | what apps get over D-Bus |

### Used by both

In `src/`:

| File | What it does |
|---|---|
| `main.rs` | picks the role; the command-line tools (login links, pairing, passwords) |
| `drivers.rs` | GPU drivers brought along, for `nix run` on systems other than NixOS |
| `config.rs` | the settings and their built-in defaults; command-line options. `config/man.rs`: the manual page, written from those options (`webde --man`), and how `--help` looks |
| `settings.rs` | the settings' layers (built-in, system defaults, config.toml, command line), where each value comes from, saving changes |
| `downloads.rs` | files apps copy or drag, offered by a session and sent by the server |
| `sessions.rs` | starting, finding and ending sessions (runtime-directory files) |
| `web.rs` | the session's socket: accepting browser connections |
| `icons.rs` | app icons (the session's window icons, the server's app list) |
| `logging.rs` | log files, levels, crash reports, bug reports |

### The setup menu

`webde --menuconfig`, in `src/setup/`:

| File | What it does |
|---|---|
| `mod.rs` | opening the menu; saving: the settings, the password, then the commands |
| `menu.rs` | what's in the menu, what the keys do, and what saving would change |
| `draw.rs` | how it looks (with ratatui) |
| `system.rs` | what's on this computer (services, firewall, Tailscale…), and the commands that change it |

### Server

In `src/server/`:

| File | What it does |
|---|---|
| `mod.rs` | start-up, accepting connections, routing, connection limits, locking |
| `http.rs` | connections, with several requests each, request heads and bodies, responses, their headers and compression, and what the browser has already (`ETag`) |
| `link.rs` | how TCP fares on each tab's connection (what's sent again, round trips), for the log |
| `listen.rs` | where it listens: `listen`, and the network interfaces chosen in `networks`, followed as they come and go |
| `tls.rs` | HTTPS: the certificates, chosen by the name the browser asks for, and the TLS relay |
| `vpn.rs` | VPN connections through NetworkManager (`nmcli`): listed, connected, removed, WireGuard files imported |
| `tailscale.rs` | Tailscale, through its `tailscale` command: the machine's tailnet name and a real certificate for it, renewed; who each browser on the tailnet is |
| `shell.rs` | the shell's files: built in (the `embedded-shell` feature) or from `shell_dir` |
| `parse.rs` | parsing requests, queries, cookies, host names and origins (standard library only; fuzzed) |
| `login.rs` | `/login`, `/handoff`, the login service's calls, checking passwords |
| `proxy.rs` | a tab's WebSocket to its session, and the control connection |
| `sharing.rs` | devices that share their microphone, speakers and camera (`/share`), and which session uses each |
| `mcp.rs` | `/mcp`: AI assistants use sessions as tools (the Model Context Protocol); what they do there is `session/assistant.rs` |
| `chat/` | the chat: conversations with an agent program on the server, and the pages' `/chat` (`mod.rs`); that program and the Agent Client Protocol (`agent.rs`); the programs it knows (`known.rs`), and installing them (`install.rs`) |
| `api/` | the JSON API by area: `account.rs`, `assistants.rs`, `session.rs`, `downloads.rs`, `system.rs`, `remote.rs` (Tailscale's setup, VPNs, the networks); `mod.rs` runs the common checks |
| `kiosk.rs` | the kiosk's sway settings, and pictures of its screen |
| `monitor.rs` | the system monitor's numbers, and ending a process from it |
| `cursors.rs` | cursor themes, served to the page as images |
| `fonts.rs` | the fonts installed on the server, to choose apps' font from |
| `wallpapers.rs` | the wallpapers installed on the server, and any picture scaled down for the page, the last ones kept |
| `zip.rs` | several files or a folder as one zip, written as it's sent |
| `shaders.rs` | the user's own animated wallpapers: shaders, with the files and pictures they're made of |
| `hostapps.rs` | single-instance apps running outside WebDE (closing them on the host) |
| `polkit.rs` | the polkit authentication agent (the server registers it; prompts reach the page through `/api/auth`) |

### Login

`src/login/`: `access.rs`, `password.rs`, `trust.rs` (see "Logging in" above), and
`assistants.rs` (AI assistants and their keys, which open only `/mcp`).

### Session

In `src/session/`:

| File | What it does |
|---|---|
| `mod.rs` | the session's set-up and event loop |
| `state.rs` | compositor state, core protocol handlers (surfaces, xdg-shell, seat, output) |
| `browser.rs` | acting on what the page sends: input, window-manager messages, settings |
| `messages.rs` | those messages, as they arrive (`In`) |
| `viewers.rs` | who sees what: the desktop's tab, and windows in tabs of their own |
| `shared.rs` | another device's microphone, speakers and camera, used in this session |
| `camera.rs` | the session's camera: whose it is, and asking for pictures while an app uses it |
| `screens.rs` | screens of the page's device that apps share |
| `assistant.rs` | an AI assistant working here: its queue, waiting for the user, asking them, pictures of windows |
| `pump.rs` | the frame pump: every tick, composing changed windows and handing them to their encoder |
| `launch.rs` | starting apps, and their environment |
| `slow.rs` | what slows the session down: the GPU, the CPU, the encoder, the connection, the browser, the app |
| `notifications.rs` | the notifications kept for the page's list |
| `files.rs` | folders and files for the page's file dialog |
| `procs.rs` | the session's running apps, including ones without windows |
| `app_colors.rs` | the colour scheme in GTK and KDE apps: `webde.css` for GTK, a colour scheme for KDE's; KDE apps' icon theme |
| `terminals.rs` | the colour scheme in terminals: written to each one's pty, as a program in it would |
| `layout.rs` | saving the session's apps and windows, and bringing them back |
| `restart.rs` | starting a session's helpers again when they die (Xwayland, the bus, the sound devices) |
| `watchdog.rs` | noticing a stuck main loop; the heartbeat behind `responding` |

### Protocols

In `src/wayland/`:

| File | What it does |
|---|---|
| `protocols.rs` | smaller protocol handlers: decorations, dmabuf, activation, viewporter, scaling |
| `extras.rs` | idle inhibit/notify, dialogs, shortcut inhibitors, bell |
| `layer.rs` | wlr-layer-shell (bars, launchers, overlays from apps) |
| `timing.rs` | when frames are shown: presentation-time, fifo, commit-timing, content-type |
| `yuv.rs` | how video players' GPU buffers encode colours (color-representation) |
| `foreign.rs` | handles for windows, for other apps' dialogs and the portals (xdg-foreign) |
| `toplevel_icon.rs`, `toplevel_drag.rs` | icons apps give their windows; windows that go with a drag and drop |
| `app_sessions.rs` | apps that remember their windows (xdg-session-management, its code made from `protocol/`'s XML) |
| `clipboard.rs`, `dnd.rs`, `xdnd.rs` | clipboard between Wayland, X11 and the browser; drag and drop; the same from and to X11 apps |
| `upload.rs` | files dropped or pasted in the browser, saved for apps |
| `sandbox.rs` | telling sandboxed apps (Flatpak) apart, and what they don't get |
| `xwayland.rs`, `focus.rs` | X11 apps (and telling them the screen's scale), and keyboard focus for both kinds of window |

### Input

In `src/input/`:

| File | What it does |
|---|---|
| `pointer.rs` | pointer constraints and relative motion (Pointer Lock) |
| `pen.rs` | pens: as a tablet for apps that know them, as a mouse for the others |
| `ime.rs` | text-input-v3 from the browser's input method |
| `keys.rs` | keys by their names, for AI assistants |
| `gamepad.rs` | virtual controllers (uinput) for the browser's gamepads |

### Picture

In `src/picture/`:

| File | What it does |
|---|---|
| `surfaces.rs` | what each surface shows: copying or keeping its buffers, what changed, its size and place |
| `frame.rs` | a window's surfaces drawn together into one picture, by us or on the GPU |
| `still.rs` | a window with its open menus as one picture, for AI assistants |
| `pixels.rs` | images in memory: scaling, blending, finding differences |
| `gpu.rs` | GPU buffers: importing, drawing windows with them, reading them back |
| `stream.rs` | how each window is sent: codec choice, quality, flow control |
| `net.rs` | what the connection can carry: bandwidth, latency, congestion |
| `lossy.rs` | which parts of a window the page has only roughly, to be sent exactly once they hold still |
| `shape.rs` | the see-through parts of windows sent as video, which go as a picture of their own |
| `bitrate.rs` | when a window's video gets another bitrate, which costs the GPU's encoders a keyframe |
| `encoder.rs` | each window's encoder thread: PNG, WebP, JPEG, and the frame message |
| `frame_log.rs` | what a busy window's frames cost and waited for, for the log |
| `video.rs` | H.264 and HEVC through FFmpeg: what all encoders share, and how to add one |
| `yuv.rs` | a composed window's colours converted for video, all of it or only the parts that changed |
| `vaapi.rs` | the GPU's encoder on AMD and Intel, also for frames that are already on the GPU |
| `vulkan.rs` | the GPU's encoder through Vulkan Video, where there's no VAAPI (NVIDIA) |
| `vulkan_frames.rs`, `nv12.wgsl` | frames already on the GPU for it: taken into Vulkan, their colours converted by a shader (compiled by `build.rs`) |
| `x264.rs` | the encoder on the CPU |

### Sound

`src/sound/`: `audio.rs` (the session's sound devices and streaming them),
`opus.rs` (Opus through FFmpeg's libopus: encoding the sound, decoding the microphone), `mixer.rs` (volumes).

### Camera and shared screens

`src/feed/`: `mod.rs` (a feed: pictures in, apps out), `decode.rs` (decompressing and fitting them,
with FFmpeg), `node.rs` (the camera or screen in PipeWire, on a thread of its own). Whose camera it is, and
when it runs: `src/session/camera.rs`; what's shared: `src/session/screens.rs`.

### Services

In `src/services/`:

| File | What it does |
|---|---|
| `dbus.rs` | the private session bus |
| `tray.rs` | StatusNotifierItem host and notifications |
| `media.rs` | MPRIS players, for the page's media controls |
| `portal.rs` | WebDE's xdg-desktop-portal backend: its set-up, settings, notifications, keeping the screen on |
| `portal_files.rs` | its file dialogs (FileChooser) |
| `portal_shortcuts.rs` | its global shortcuts |
| `portal_access.rs` | its questions whether an app may do something (Access), and the answers kept for the camera |
| `portal_screen.rs` | its screen sharing (ScreenCast) |

### Web client

`web/`, npm workspaces: a client library that a shell is built on
(`packages/client`, `@webde/client`), the components the default shell is made of
(`packages/kit`, `@webde/kit`, which knows nothing of WebDE), and that shell (`packages/shell`,
`@webde/shell`, a Vite + React app; its build is what the binary embeds). `pack.sh` makes a
package of each, for other projects. The library talks
to the server and the sessions, draws app windows, sends them input and manages them; it
has no React and never imports the shell, which imports it only as `@webde/client` (and
`@webde/client/react` for the hooks, `@webde/client/base.css` for the styles its elements
need). Any shell built on it can be served instead of the default one (`shell_dir`; see
[SHELLS.md](SHELLS.md)); `web/examples/minimal-shell` is one, with no framework. `packages/site` is
the showcase website, the default shell without a server ([The website](reference/website.md)).

In `packages/client/src/`:

| Path | What it does |
|---|---|
| `index.ts` | the library's entry point: everything a shell may use |
| `api.ts` | the JSON API |
| `build.ts` | which build of WebDE something runs, from its build ID |
| `codecs.ts` | the video codecs as the browser's decoder is set up for them, and whether it decodes HEVC |
| `session/Session.ts` and its layers | one attached session, built in layers (below) |
| `session/manager.ts` | the sessions attached to this tab |
| `session/apps.ts` | launching apps, and apps open in other sessions |
| `session/audio.ts`, `voice.ts` (the microphone as Opus), `camera.ts`, `media.ts`, `gamepads.ts` | sound and microphone, the camera, media keys, controllers |
| `session/screens.ts`, `pictures.ts` | sharing the screen; compressing the camera's and screens' pictures |
| `fullscreen.ts` | the browser's full screen, and what's left of it while this tab is shared |
| `session/streamPrefs.ts` | this browser's streaming choices, as something to watch |
| `session/textEdit.ts` | what an input method changed in the text it was given |
| `session/globalInput.ts`, `keys.ts`, `shortcuts.ts`, `shortcutFile.ts`, `evdev.ts`, `prefs.ts` | page-wide input, keyboard settings, the shortcut registry, its list as a file, key codes, streaming settings |
| `session/policy.ts` | the shell's hooks into the window manager (placing and maximizing windows) |
| `base.css` | the styles the library's elements need (canvas, input area, keysink) |
| `net-worker.js` | the network worker: socket, decoding, drawing |
| `enlarge.js` | enlarges games to the screen's size (FSR 1), for the network worker |
| `look.ts`, `prompts.ts` | what the shell supplies: its look (for apps), its dialogs |
| `protocol.ts` | the protocol version, checked against the server's and each session's |
| `session/ownTab.ts` | a window's own browser tab: its address, going to it |
| `sharing.ts` | sharing this device's microphone, speakers and camera with a session open elsewhere |
| `chat.ts` | the chat with an assistant: its conversations, as the server has them |
| `socket.ts` | opening a WebSocket to the server, for `sharing.ts` and `chat.ts` |
| `downloads.ts` | downloading files apps copy or drag to this device |
| `cursors.ts`, `kiosk.ts` | the cursor theme; whether this is the kiosk |
| `store.ts`, `log.ts`, `tree.ts` | change notifiers and toasts; page errors sent to the server's log; settings as JSON trees |
| `react.ts` | React hooks for the library |

`packages/kit/src/` is the component kit every screen is built from: design tokens (`tokens.css`), the theme's colours (`theme.ts`, with the sums in `colors.ts`), buttons, fields, fields with suggestions and paths, a field for code (`code.tsx`), Markdown as text (`prose.tsx`), lists to put in order, choosers (cards with pictures, colours, levels; `area.tsx`: a part of a picture or the screen), tables, meters, a calendar, lists, menus, popovers, dialogs, setting rows, the sidebar layout, title bars, window cards, tiles, notifications, the bar of pending changes and the card in the middle of the screen (`index.ts`); the shell's `Gallery.tsx` shows them all at `#gallery`. `scheme.ts` has the form of a colour scheme, and `base.css` what plain elements look like.

In `packages/shell/src/`:

| Path | What it does |
|---|---|
| `main.tsx`, `App.tsx` | the shell's entry point (login or lock screen, or the desktop) and layout |
| `shell/` | the shell's saved layout and look (`config.ts`), its colour schemes (`schemes.ts`), its wallpapers (`wallpapers.ts`), logging out (`logout.ts`), what is loaded before it is wanted (`ahead.ts`), its shortcuts' actions and default keys (`shortcuts.ts`), WebDE as an installed app (`installed.ts`), whether this browser has see-through panels (`panels.ts`) |
| `components/` | the shell's React components (below) |
| `../public/` | served as they are, at fixed names: the app manifest, its icons, and the service worker that keeps the shell's files (`sw.js`) |

The components (`web/packages/shell/src/components/`), a folder per part of the screen:
- `bar/`: the bars (`Bar.tsx`) and their modules (`modules.tsx`: the list, with names,
  icons, options and views): the launcher (`AppMenu.tsx`; its categories, search,
  Frequent row and keys in `launcher.ts`), the task manager
  (`TaskManager.tsx`; apps and their windows grouped in `apps.tsx`), the quick settings
  (`QuickSettings.tsx`), the status menu (`Status.tsx`), sound and media (`Sound.tsx`;
  `SoundDevices.tsx`: whose speakers, microphone and camera; `Media.tsx`), sessions, tray and running apps, clock and calendar
- `windows/`: one session's windows (`SessionDesktop.tsx`), their frames and popups
  (`Windows.tsx`), the window switcher (`WindowSwitcher.tsx`), a window's own browser tab and the offer of one
  (`OwnTab.tsx`), virtual desktops
  (`Desks.tsx`), a window's still and icon, as every list of windows shows them
  (`thumb.tsx`), and a session's still for the Sessions list's preview, sent to the server
  while it's shown here (`stills.ts`)
- `overview/`: the overview: every window and virtual desktop at a glance
- `screenshot/`: screenshots: starting one (`state.ts`, in the main script; the rest loads
  with the first), choosing what to capture (`Capture.tsx`), taking the picture (`grab.ts`;
  `paint.ts` draws the shell's own parts of it), and the editor (`Editor.tsx`), its marks
  and undo as data (`marks.ts`) and how they're drawn (`draw.ts`)
- `saver/`: the screensaver and animated wallpapers: when it starts and ends (`state.ts`, in the main
  script; the rest loads when it's needed), what's behind the shell (`Backdrop.tsx`: one canvas for
  the wallpaper, the screensaver and the login screen, so the picture goes on from one to the other;
  `BackdropHost.tsx` loads it), the time on it (`BigTime.tsx`), the shaders and
  their speed test (`shaders.ts`), the user's own (`sources.ts`: their code from the server; `files.ts`: their files put together, and the order of their passes;
  `glsl.ts`: what's wrong with it, and its colours in the editor), how they move and with how many pixels (`motion.ts`), this
  browser's choices, and which shaders it can't draw (`prefs.ts`), and their small pictures (`ShaderPicture.tsx`)
- `dialogs/`: where files dragged in apps are dropped to download them (`DropToDevice.tsx`), and what apps ask for: files (`FileDialog.tsx`), a password (`Auth.tsx`), global
  shortcuts (`AppShortcuts.tsx`, with the field that takes a key, `../KeyField.tsx`; their list is in Settings → Keyboard shortcuts), the camera and
  the like (`AccessRequests.tsx`), the screen (`ScreenRequests.tsx`)
- `Assistant.tsx`: an AI assistant at work in the session: the bar's button with what it did, its mark on
  the windows, its question
- `chat/`: the chat with an assistant: its window (`Chat.tsx`) and widget (`Widget.tsx`), both loaded on first
  use, what they share (`parts.tsx`), and the messages about an answer that isn't on screen (`tell.ts`)
- `share/`: the page that shares this device (`/?share`), without a session in it
- `login/`: devices, the first password and the plain screen of a device that isn't paired
  (`Devices.tsx`); the login screen of one that's locked, also as a preview (`Login.tsx`; whether it's
  shown: `state.ts`), and no answer from the server (`Unreachable.tsx`)
- `settings/`: Settings: every setting as data (`model.ts`: label, description, search
  words, section, advanced, where it's kept, its control), the sections' lists
  (`appearance.tsx` with the colour schemes in `scheme.tsx`, the saved wallpapers in `wallpaper.tsx`, the editor for a shader, a window of its own, in `ShaderEditor.tsx` and the animated ones', the screensaver's and the login screen's in `animation.tsx`, `fonts.tsx`, `desktop.tsx`, `sound.tsx`, `input.tsx`, `shortcuts.tsx` with its
  editors in `shortcutEditor.tsx`, `streaming.tsx`, `apps.tsx`, `system.tsx`, `assistants.tsx`: AI assistants and their keys, `chatPrograms.tsx`: the chat's program, and installing one, `remote.tsx`: Tailscale's setup as steps, VPNs and
  the networks served), the kiosk's
  (`Kiosk.tsx`), the quality levels (`streamChoices.ts`), how heavy an animated wallpaper is, in words (`speed.ts`), controls bound to a setting (`controls.tsx`), the pictures of choices
  (`previews.tsx`), the search, and the window (`Settings.tsx`) with the Save bar for
  system settings (`state.tsx`), and lists from the server as they last were (`kept.ts`)
- `monitor/`: the system monitor (`Monitor.tsx`: its pages; `data.ts`: polling and history, one
  feed for it and the widgets; `Processes.tsx`, `Performance.tsx`, `Sessions.tsx`)
- `widgets/`: widgets, for the desktop and over games alike: every kind of them (`registry.tsx`), adding,
  changing and moving them in the shell's settings (`model.ts`), a board of them with their frames,
  settings and picker (`Board.tsx`; `Add.tsx`: the picker, loaded on first use; `state.ts`: whether it's
  open; `drag.ts`), the kinds themselves (`time.tsx`: clock, calendar, timer; `timers.ts`: a timer's
  end, whatever is on screen; `system.tsx`: system, storage, stream monitor; `media.tsx`; `notes.tsx`;
  `weather.tsx`, its forecasts from Open-Meteo in `forecast.ts`) and pieces they share (`parts.tsx`)
- `games/`: the panel over a full-screen window: whether it's open and over what (`state.ts`), the layer
  with it and its widgets (`Over.tsx`), the panel (`GamePanel.tsx`, loaded on first use), and the
  streaming settings of games' own, for it and for Settings (`rows.tsx`)
- `tour/`: the welcome tour: whether it was asked for and is over (`state.ts`), when it's due
  (`TourHost.tsx`), and its steps (`Tour.tsx`, loaded when it opens)
- on their own: the desktop behind the windows (`Desktop.tsx`: wallpaper, icons, its board of widgets),
  the mobile shell (`Mobile.tsx`), notifications (`Notifications.tsx`), opening Settings
  and the system monitor, and the shell's other windows (`WebApps.tsx`, each loaded on first use), and shared pieces
  (`ui.tsx`: icons, menus, dialogs, toasts)

`Session` is built in layers, one file each, every layer extending the one before:
`connection.ts` → `windows.ts` → `move.ts` → `pointer.ts` → `keyboard.ts` → `Session.ts`.
Types are in `types.ts`; helpers shared by the layers are in `page.ts`. A layer that needs
something from a later one declares it `abstract`, so tsc checks it's provided.

### Elsewhere

- `crates/webde-ticket/`: login tickets and pairing, a crate of their own so WebDE-auth
  uses the same code
- `vendor/smithay/`: Smithay 0.7.0 with a patch of ours, used instead of the release;
  [vendor/README.md](../vendor/README.md) describes the patch
- `nix/`: package, NixOS module (what it takes from Stylix in `stylix.nix`; its tests: two in virtual machines, one evaluated), login-screen session
- `contrib/`: for everyone without Nix: the login screen's session (Nix uses it too), a systemd unit, the controllers' udev rule, the `.deb`
  (`debian/`) and the Docker image (`docker/`, with a Compose file), each with a script that tries it out. Also
  `book-links.py` and `book/` (its look), for the documentation's website (`book.toml`); `docs-pictures.sh`, which takes
  its pictures (`tests/browser/pictures/`); `pages.sh`, for all of GitHub Pages
- `.github/workflows/`: CI; [RELEASING.md](RELEASING.md) says what each does
- `tests/`: every check in one command (`tests/all.sh`; where nobody is logged in, through
  `tests/as-login.sh`), the tests without a browser
  (`tests/wire/`), those in one (`tests/browser/`) and the apps they run
  (`tests/apps/`); see [tests/README.md](../tests/README.md)
- `web/examples/minimal-shell/`: the example shell (see SHELLS.md)
- `fuzz/`: the cargo-fuzz target for `parse.rs`
- `examples/`: encoder benchmarks

## Testing

**`nix develop -c ./tests/all.sh`** runs every check below (and the build and clippy) and
lists what failed. Each test starts a WebDE of its own on a spare port with temporary
folders; none touches a running WebDE or anything user-wide.
[tests/README.md](../tests/README.md) says how to run some of them, and how to write one.

- **`nix develop -c ./tests/wire.sh`**: WebDE without a browser. The test acts as the page,
  over HTTP and the wire protocol, so **it doesn't run the web client**. `tests/wire/` has
  - `server/`: logging in, locking, devices; the security headers, and 1500 mangled requests
    to everything reachable without a login; the settings' layers; serving a shell;
    screenshots (with a made-up sway and grim)
  - `session/`: what a session does for apps, a file per topic: windows, X11, input (pens and
    gestures too), what's drawn and when, windows in their own tabs, the GPU, layer-shell, the clipboard, D-Bus
    (notifications, the tray, media players), sound and the microphone, sandboxes, several
    sessions and reconnecting
  - `recovery/`: Xwayland, the session's bus or its sound devices dying; a session that hangs
    or crashes, and restoring it. Only the test's own processes are ever killed.
- **`cargo test --workspace`**: unit tests: logins and locking, passwords, pairing and
  tickets, request parsing, logging, the kiosk's sway snippet, the settings' layers
  (`src/settings/tests.rs`), restart limits, the watchdog, matching restored windows, the
  logout check.
- **`cd web && npm test`**: the page's unit tests (`*.test.ts`, next to the code): video's pace, key
  combinations and their names, apps' suggested shortcuts, the Mac's Command key, combining
  settings, a screenshot's marks and undo.
- **Fuzz targets** (`fuzz/`, `crates/webde-ticket/fuzz/`): the commands are in
  [Development](reference/development.md#fuzz-targets).
- **`nix develop -c ./tests/browser.sh`**: the web client, in headless Chromium.
  - `tests/browser/default-shell/` uses the default shell as a person does, a file per part:
    the desktop, widgets, the panel over games, the launcher, the quick settings, Settings and its search,
    streaming, the task bar, windows and snapping, the overview and virtual desktops, the
    window switcher, screenshots and their editor, shortcuts (apps' own too), WebDE as an installed app, notifications, the file dialog, the system
    monitor, sessions (a phone's too), login and lock screens, pens, and games that hold the
    mouse. The kiosk's settings and polkit's prompts get made-up answers from the server.
  - `tests/browser/example-shell/` logs in to the example shell, and opens, moves, types into
    and closes a window: the client library as a shell uses it.

  Each test also fails on any error the page reports. What the tests can't see (how it looks
  and feels) is checked by using the changed shell in a browser, against a WebDE on a spare
  port.
