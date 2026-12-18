# WebDE reference

Everything about WebDE in detail: how it works, every option, the protocols and APIs, and
the known limitations. For an introduction and getting started, see the
[README](../README.md); for how the code is organised, [ARCHITECTURE.md](ARCHITECTURE.md).

WebDE is a proof-of-concept Wayland desktop where the **window manager runs in the browser**.

- **Sessions (`src/`)**: each session is a headless Wayland compositor built on
  [Smithay](https://github.com/Smithay/smithay), running as its own process. It handles the
  protocol, reads back each window's buffers, flattens the surface tree (root + subsurfaces)
  and streams what changed to the browser, compressed to fit the link. It never decides
  layout. It only does what the browser tells it.
- **Server (`src/server/`)**: serves the web client and a small JSON API, starts and ends
  sessions, and connects browser tabs to them.
- **Browser (`web/`, React + TypeScript)**: the window manager and shell: positions,
  stacking, focus, decorations, move/resize, maximize/minimize, bars, widgets, desktop
  icons, settings. Native windows are `<canvas>` elements, mixed freely with ordinary web UI.

## Supported protocols

`wl_compositor`, `wl_subcompositor`, `wl_shm`, `wl_seat`, `wl_output` + `xdg-output`,
`wl_data_device` (clipboard), `primary-selection` (middle-click paste between host apps),
`ext-data-control` and `wlr-data-control` (clipboard tools like `wl-copy`/`wl-paste`),
`xdg-shell`, `xdg-decoration` and `org_kde_kwin_server_decoration`, `linux-dmabuf` (v4,
with feedback), `single-pixel-buffer`, `viewporter`, `alpha-modifier`, `color-representation` (with a GPU), `fractional-scale`, `cursor-shape`, `xdg-activation`,
`xwayland-shell` (X11 apps through Xwayland), `text-input-v3` (browser IME),
`pointer-constraints` + `relative-pointer` (browser Pointer Lock), `idle-inhibit` (Screen
Wake Lock) and `ext-idle-notify`, `keyboard-shortcuts-inhibit`, `xdg-dialog`,
`xdg-system-bell`, `wlr-layer-shell` (see below); `presentation-time`, `fifo`,
`commit-timing` and `content-type` (see Frame timing); `xdg-foreign` (v2), `xdg-toplevel-icon`
and `xdg-toplevel-drag` (see Window extras); `xdg-session-management` (see Windows apps
remember); `pointer-gestures`, `tablet-v2` and `xwayland-keyboard-grab` (see Touchpad
pinch, Pens and X11 apps); `security-context` (see Sandboxed apps); `wl_touch` and drag and drop on
`wl_data_device`.

**Frame timing** (`src/wayland/timing.rs`): a window's frame counts as shown when it's composed and
handed to the encoder, at most `stream.max_fps` times a second on a steady grid; that rate
is the refresh apps are told. Apps get that time for each frame (`wp_presentation`, on the
monotonic clock), and frames they queue go out one per refresh (`fifo`, which Mesa's Vulkan
uses) or at the time they ask for (`commit-timing`). In a window nobody sees, frames are
discarded and queued ones move on about once a second; with no page connected, at
`max_fps`. Redrawing the same picture counts as a frame; a commit that changes nothing
doesn't. A window that says it shows a game or a video (`content-type`) goes to video at its
first big change, and one that says it shows a photo stays with stills unless it keeps moving.

**Windows apps remember** (`xdg-session-management`, `src/wayland/app_sessions.rs`): an app names its
windows, and one it opens again by the same name comes back with its place and size, snapped
or maximized. Opened anew it's on the desktop shown, in front; recovered or restored, it's on
its own desktop, stacked as it was. Kept in `app-windows/` next to the logs (the 200 most
recently used sets). When a whole session is restored, the names also say which saved window
is which, instead of app ids and titles.

**Activation** (`xdg-activation`): an app may bring its window to the front only when the
user asked for it: its token comes from a click or key press in the window that has the
keyboard, or it asks within 5 s of a click on one of its notifications or tray items.
Requests an app makes on its own (a chat app on a new message) are ignored, so minimized
windows stay minimized; they're logged at `debug`.

**Layer shell** (`zwlr_layer_shell_v1`), for apps that use it (launchers like fuzzel,
bars like waybar, overlays such as Discord's): surfaces are laid out on the desktop area
by their anchors, margins and exclusive zones, and shown without a frame, background and
bottom layers under the windows, top and overlay above them. Exclusive zones shrink the
area maximized windows fill. A surface asking for the keyboard exclusively (on the top
or overlay layer) gets it when it appears; one asking on demand gets it when clicked, and
a click on a window gives it back. WebDE's own shell doesn't use layer surfaces. Not done:
several outputs (there's one, the browser's desktop area); in phone sessions they're
placed the same way, over the full-screen apps.

**Sandboxed apps** (`security-context`, `src/wayland/sandbox.rs`): Flatpak apps reach the session
through a socket of their own, so WebDE knows them. They get everything other apps do except
the clipboard tools' protocols (`ext-data-control`, `wlr-data-control`), with which an app can
read the clipboard whenever it changes; ordinary copy and paste works. X11 apps aren't told
apart.

Explicit sync: `linux-drm-syncobj-v1` (when the kernel supports syncobj eventfds): a commit
waits for the client's acquire point, and the release point is signalled once its pixels
are copied. NVIDIA's driver relies on it; tested with Mesa (RADV `vkcube`), not on NVIDIA.

Over D-Bus (on each session's private bus): the system tray (`StatusNotifierItem` with
`dbusmenu` menus), notifications (`org.freedesktop.Notifications`), media players (MPRIS,
as a client), desktop portals (WebDE's backend, see Portals) and, from the server, polkit
(an authentication agent).

Not offered on purpose: screen capture, output management, session lock and other
protocols for desktop shells (the browser is the shell).

- **Decorations**: clients that accept server-side decorations get the web title bar;
  clients that draw their own (GTK headerbars, weston-terminal) get no web frame at all,
  and their shadows are drawn unclipped. Input follows each surface's input region, so
  invisible shadows don't block clicks to windows below. Alt+drag moves any window.
- **GPU clients**: dmabufs are imported on the host's render node (first `/dev/dri/renderD*`,
  or `--render-node`), drawn into an offscreen RGBA texture and read back when their
  window is about to be sent; windows sent as hardware-encoded video stay on the GPU (see
  [Streaming](#streaming)). An app that never waits for the screen (a game without VSync)
  gets its replaced buffers back once per refresh, so with three or four of them it draws at
  most that many frames per refresh (180–240 a second at 60 fps), also while hidden.
  `--gpu=false` disables this; without a GPU, clients fall back to `wl_shm`.
- **HiDPI**: the output scale follows the browser's `devicePixelRatio` (including zoom);
  from 1 up it's rounded to 1/120, the steps fractional-scale tells it in (1.53 becomes
  1.5333), so frames are copied pixel for pixel rather than scaled. The page shows them
  at the window's size.
- **Cursors**: named cursors map to CSS cursors; client-drawn cursor surfaces are sent
  as images.
- **Clipboard** is bridged to the browser in both directions (text and PNG images):
  - *App → browser*: when an app copies, the host reads the data and the page writes it to
    the system clipboard. If the browser refuses (no recent user gesture), it retries on the
    next click or key press.
  - *Browser → app*: while an app window is focused, keyboard focus sits on a hidden
    textarea, so paste shortcuts (Ctrl+V, Ctrl+Shift+V, Shift+Insert) produce a real browser
    `paste` event. Its contents are sent to the host first, then the key is forwarded, so the
    app pastes the browser's clipboard.
  - Pastes the browser can't see (an app's "Paste" menu item) use whatever the host
    clipboard holds. **Paste to apps** in the quick settings (or **Send the clipboard to apps** in the status menu) pulls the browser
    clipboard in on demand;
    once clipboard permission is granted it also syncs whenever the tab regains focus.
  - Text both sides already agree on isn't sent back, so copy-paste within one app keeps
    its rich formats.
- **Damage tracking**: only the changed parts of a window are read back, recomposited,
  compressed and sent. The damage clients report is refined by comparing pixels in tiles
  (Xwayland reports the whole window every frame), so a spinner in one corner and a hover
  effect in another are sent as two small rectangles, not one big one.
  `--check-damage` checks each partial update against a full copy and logs mismatches (slow,
  for debugging).
- **Streaming**: see [Streaming](#streaming) below.
- **Audio** (needs PulseAudio or PipeWire with pipewire-pulse, and `pactl`/`parec`/`pacat`,
  all in the devshell): each instance creates a virtual sink "WebDE (<socket>)" and a
  virtual microphone. Apps launched from WebDE play into the sink (`PULSE_SINK`,
  `PIPEWIRE_NODE`); its output is streamed to the page in 10 ms chunks of 48 kHz stereo
  (silence is not sent) and played with a jitter buffer: 40 ms ahead, more (up to 500 ms)
  each time the connection holds sound up until it runs out, as a lost packet on a lossy
  link does, and 10 ms less after each 10 s without that. It's sent as Opus (encoded
  with FFmpeg's libopus, decoded by the browser with WebCodecs) at the bitrate of the
  browser's **Sound quality** setting (Settings → Streaming: high 160 kbit/s, the default;
  standard 96; low 48), or uncompressed (about 1.5 Mbit/s while something plays) when that
  setting says so or the browser can't decode Opus (WebCodecs needs a secure page). A
  browser whose decoder keeps failing switches itself to uncompressed. The browser's microphone feeds the
  virtual source (`PULSE_SOURCE`). The devices start unmuted (the sound server would
  otherwise bring back a mute from another session), they don't become the server's
  default speaker or microphone, and WebDE's own streams stay on them (its capture never
  records the server's speakers). The devices are removed when WebDE exits. Apps that
  pick a device themselves (the sound server's default: cpal, some players and games)
  skip those variables; their new streams are moved to the session's devices as they
  appear (a move by hand later on stays).
- **Sound widget and mixer** (the speaker in the taskbar, Settings → Sound, and the
  quick settings): whether this browser plays the sound (browsers need a click
  first), the session's volume, a volume and mute for **every app playing**, and the same
  for the microphone: share it, its level, and each app recording. Scroll on the speaker to
  change the volume, middle-click to mute; a red dot shows the microphone is shared.
  Volumes are the session's (every device connected hears the same mix); which speakers
  and microphone of the device, and the microphone's echo cancellation, noise suppression
  and automatic level, are per browser. A thread follows `pactl subscribe` and lists the
  streams on the session's sink and source (`{t:"mixer"}`); the page's changes
  (`{t:"volume", target, id?, volume?, mute?}`) are applied with `pactl`.
- **Keyboard layout**: keys are sent as physical key codes and translated by the host's
  keymap, so set the layout of the browser's machine (Settings → Displays & input → Keyboard layout for apps, or
  `--xkb-layout de`, `--xkb-variant`, `--xkb-options`). Xwayland uses the same keymap.
- **IME** (text-input-v3): when the focused app takes text input, the browser's input
  method (CJK, emoji pickers, phone keyboards) composes in the hidden textarea, which is
  moved to the app's caret so candidate windows appear in the right place; preedit and
  committed text go to the app. GTK and Qt use it by default; Chromium needs
  `--enable-wayland-ime --wayland-text-input-version=3`. X11 apps only get keys.
- **Touch**: touches on a window are sent as `wl_touch` (multi-touch), not emulated mouse.
- **Drag and drop**:
  - Between Wayland apps, with the drag icon shown next to the pointer.
  - From the browser's machine: files from its file manager (and text or links from other
    pages) can be dropped onto a Wayland app. On drop the files are uploaded and saved on
    the host in the drop folder (`--drop-dir`, default `~/Downloads/WebDE`, never overwriting), and the
    app gets their paths as `text/uri-list`, like a drop from a local file manager.
    Folders can't be dropped.
- **Mouse buttons**: left, middle, right and the two side buttons (back and forward, sent
  as `BTN_SIDE`/`BTN_EXTRA`, X buttons 8 and 9), also pressed together (holding one while
  clicking another). The side buttons go to the apps; the browser doesn't go back or
  forward a page.
- **Touchpad pinch**: two fingers pinching over a window reach its app as a pinch
  (`pointer-gestures`), so it zooms; Safari also says how far they turn. Browsers don't
  report other gestures (swipes with three fingers, resting fingers).
- **Pens** (`tablet-v2`, `src/input/pen.rs`): an app that knows pens gets the pen's pressure, tilt,
  turn, side buttons and eraser, and every movement the browser saw between frames. Any
  other app gets a mouse: the tip is the left button, the side button the right. Not done:
  a drag and drop can't be started with a pen in an app that knows pens (smithay only takes
  one from a mouse or a finger), and the buttons and dials on a drawing tablet itself
  (browsers don't report them).
- **Pointer lock**: when an app (typically a game) locks the pointer, the page requests the
  browser's Pointer Lock and sends raw movement as relative-pointer events (unaccelerated
  where the browser supports it). Browsers only grant this right after a click, always
  release it on Esc, and may show a banner. Only the window in front can hold the mouse:
  it's let go when another window comes forward or the shell opens something (all windows,
  the launcher, a dialog). When refused or released, the lock is paused until the next click
  in the window. Confinement isn't enforced (the browser can't
  confine the real cursor).
- **Window extras**: taskbar/title-bar icons from the apps' `.desktop` files, or the one an
  app gives a window (`xdg-toplevel-icon`, by name or 128 px pixels); dialogs are
  centred on their parent, stay above it and are hidden from the taskbar, and a modal
  dialog blocks its parent; an app's window can be another app's dialog (`xdg-foreign`: a
  portal's prompt, for the window that asked); a browser tab or dock pulled out of its
  window becomes a window under the pointer, which snaps where it's let go
  (`xdg-toplevel-drag`); the system bell shakes the window; apps inhibiting idle (video players) keep the
  browser's screen awake (Screen Wake Lock); keyboard shortcut inhibitors are honoured
  (the browser only hands over its own shortcuts in fullscreen).
- **Popups** are slid/flipped by the client's positioner rules to stay in the viewport
  (the browser reports window positions to the host for this).
- **X11 apps** run through Xwayland, started with the compositor (`DISPLAY` is set for
  apps launched from WebDE; the display number is printed at startup). The host is the
  X window manager and mirrors the browser's window manager into X: positions,
  stacking, focus, sizes, maximize/fullscreen/minimize, move/resize requests from
  client-drawn title bars, and Motif decoration hints. Menus and tooltips
  (override-redirect windows) are placed where the app puts them. The clipboard and
  primary selection are shared between X11 apps, Wayland apps and the browser. Closing
  an X11 window asks the app to close (`WM_DELETE_WINDOW`); an app that ignores this and
  is still running with no windows 3 s later is terminated, as other X window managers do.

### X11 apps and the screen's scale

X11 has no notion of a screen's scale: it only knows pixels. So that X11 apps are as sharp
as Wayland ones, X's pixels are the screen's (the browser's scale times the share in
Settings → Streaming → Resolution, and never fewer than at 1×), and apps are told the scale
in the ways they look for:

- **GTK, Chromium, Electron**: through XSETTINGS (`Gdk/WindowScalingFactor`,
  `Gdk/UnscaledDPI`, `Xft/DPI`). They follow a change while open. GTK itself scales only by
  whole numbers, so at 1.5× its letters have the right size but its buttons and new windows
  are smaller than at 1×.
- **Qt and others**: through the X resource `Xft.dpi` (the user's own resources stay), mostly
  as they start. An app open while the scale changes may need to be opened again. New apps
  also get `QT_SCALE_FACTOR_ROUNDING_POLICY=PassThrough`, without which Qt 5 makes 1.5× 2×.
- **Wine, xterm** and other apps that go by neither come out small. For Wine, set the DPI
  in `winecfg` (Graphics): 96 times the scale. WebDE doesn't change Wine's settings.
- **Games** in full screen see the screen's real size, and are offered the smaller ones too.
  They keep the size they started with: while an X11 window is full screen, or any Wine or
  Proton app is open, X doesn't follow a new scale, and pictures are scaled to fit instead.
  (Proton's games never hear of a new screen size, and would go on in a corner of it.) To
  play at a new resolution, start the game again. WebDE's resolution only reaches them down
  to 1×: on a 1× screen they always see all of it, and run no faster for a lower one (lower
  the game's own). Proton enlarges a game set below the screen's resolution itself, before
  WebDE gets it, so that takes as much to send as a full one.
  (`WINE_DISABLE_FULLSCREEN_HACK=1` doesn't help: Proton then enlarges it another, slower
  way.)
- Mouse pointers that an app loads at the size for 1×, as most do, are shown at that size.

On a screen at 1×, apps are told nothing. `session.sharp_x11 = false` (Settings → Apps →
Sharp X11 apps) brings back drawing at 1× and enlarging, for new sessions.

## Install with Nix

The flake builds WebDE (`packages.webde`, also the default package) and has a NixOS module
(`nixosModules.default`) and an overlay (`overlays.default`, adding `pkgs.webde`).

```sh
nix run github:you/webde             # try it (or `nix run .` in a checkout)
nix build .#webde                    # ./result/bin/webde
nix build .#webde-server             # without the shell built in (serves one from shell_dir)
nix build .#webde-shell              # the default shell's files on their own
```

(A flake in a git checkout only sees files git knows about: `git add` new files before
building, or build with `nix build path:.#webde`.)

On NixOS, add the flake as an input and enable WebDE:

```nix
{
  inputs.webde.url = "github:you/webde";

  outputs = { nixpkgs, webde, ... }: {
    nixosConfigurations.desk = nixpkgs.lib.nixosSystem {
      system = "x86_64-linux";
      modules = [
        ./configuration.nix
        webde.nixosModules.default
        {
          services.webde = {
            enable = true;
            listen = "0.0.0.0:8080";   # default: 127.0.0.1:8080
            openFirewall = true;
          };
        }
      ];
    };
  };
}
```

By default (`mode = "login"`) that adds **WebDE to the login screen** (SDDM, GDM, ly or any
display manager). Logging in runs WebDE as that user, in that login (so polkit prompts and
game controllers work without more setup), and shows it full-screen on the server's screen in a
browser kiosk (Chromium, full screen on `sway`). Other devices connect at the same time as usual.
"Log out" (app menu, or the quick settings) ends the login. If a WebDE server
already answers on the port (from `mode = "session"`, say), the login shows that one.
With `headless = true` the login runs WebDE without showing it, for other devices only
(suits a text login screen such as ly).

The browser runs with `--app`, so it has no tabs or address bar to fall back to. In the local kiosk, the page goes full screen at the first click or key, so it can keep
the keyboard (browser shortcuts like Ctrl+W go to apps), and controllers aren't forwarded
(games see the machine's own).

**Settings → Displays & input → Kiosk** (shown when the kiosk runs) configures it, live: the mouse and
touchpad (acceleration on or off, speed, scrolling, tap to click), the keyboard (layout for
the shell, key repeat), each screen (resolution and refresh rate, scale, variable refresh
rate, on/off). Shortcuts the machine's keyboard handles before WebDE (log out, screen
off/on, run a command; Ctrl+Alt+BackSpace logs out by default) are under **Settings →
Keyboard shortcuts → Kiosk**, under the list of WebDE's own. They're kept in the config
file's `[kiosk]` section. The login's WebDE (`WEBDE_LOGIN_SESSION`) writes them as a sway
snippet, `$XDG_RUNTIME_DIR/webde-kiosk.conf`, which the kiosk's sway includes, and reloads
sway over `$XDG_RUNTIME_DIR/webde-kiosk.sock`. Screenshots of the kiosk's screen go the same
way: sway runs `grim`, which the session package includes (elsewhere, install it; without
it, only windows can be captured there).

To run WebDE at boot instead, without anyone logging in, use `mode = "session"` (a system
service in a login session of its own) or `mode = "user"` (a systemd user service), both
with `user`.

| Option | Default | |
|---|---|---|
| `enable` | `false` | |
| `mode` | `"login"` | `login`: on the login screen, as whoever logs in (above). `session`: a system service for `user` in a login session of its own (PAM `login`), started at boot: independent of any desktop on the machine, and polkit's prompts come to WebDE. `user`: a systemd user service for `user`, next to their desktop (whose polkit agent then gets the prompts); with `loginctl enable-linger` it runs without anyone logged in |
| `user` | `null` | for `session` and `user`: whose desktop it is |
| `headless` | `false` | `login`: don't show WebDE on the server's screen |
| `kiosk.browser` | `pkgs.chromium` | `login`: the browser showing it (Chromium-based) |
| `kiosk.extraArgs` | `[ ]` | `login`: extra browser options (e.g. `--force-device-scale-factor=1.5`) |
| `listen` | `"127.0.0.1:8080"` | Browsers need a one-time login link, but a logged-in one controls the desktop (and can run programs as you). Listen on a network you trust (LAN, Tailscale, WireGuard), never straight on the internet |
| `networks` | `null` | network interfaces also served, at `listen`'s port (`[ "tailscale0" ]`, `[ "*" ]` for every network); `null` leaves it to Settings, set here it's locked there |
| `tailscale.enable` | `false` | set Tailscale up for WebDE: `services.tailscale`, `tailscale.operator` as tailscaled's operator, and `networks` = `[ "tailscale0" ]` as a system default. HTTPS certificates are still turned on in the tailnet's admin console, and the server logged in once (Settings → Remote access) |
| `tailscale.operator` | `user` | who WebDE runs as, to manage Tailscale (needed in mode `login`) |
| `openFirewall` | `false` | open the port |
| `tls` | `true` | HTTPS on the same port (a self-signed certificate unless `settings` has `tls_cert`/`tls_key`); the local kiosk uses plain HTTP on loopback, which browsers trust |
| `controllers.enable` | `true` | `hardware.uinput`, access for whoever is logged in at the machine, and the `uinput` group for `user` |
| `portals.enable` | `true` | xdg-desktop-portal with the GTK backend (WebDE's own backend comes first in its sessions) |
| `settings` | `{ }` | system defaults for any setting, as in config.toml, plus `shell` (see Options): e.g. `{ keyboard.layout = "de"; stream.quality = "balanced"; }`. Users change them in Settings; deployment settings set here are fixed |
| `environment` | `{ }` | extra environment (`WEBDE__STREAM__QUALITY`, … see Options) |
| `extraArgs` | `[ ]` | extra command-line options |
| `shell` | `null` | a shell to serve instead of the package's own: a folder or package with a shell's build output (sets `shell_dir`; see [SHELLS.md](SHELLS.md)). Required with `webde-server` |
| `package` | the flake's | |

Without NixOS, `webde-session` (in the flake's `nix/session.nix`) is the same login-screen
session: install its `share/wayland-sessions/webde.desktop` where your display manager looks.

The package wraps `webde` with what it runs itself (Xwayland, dbus-daemon, the PulseAudio
tools) after your own `PATH`, and finds the GPU drivers in `/run/opengl-driver`. Apps are
started with your login environment (the service runs `webde` from a login shell).
Settings changed in the web UI are saved to `~/.config/webde`, on top of `settings`;
`listen` and `tls` are always set by the module, so they're fixed there.

## Run from source

```sh
nix develop                          # Rust, Node.js (for the web client), ffmpeg, test apps
cargo run --release -- foot          # optional: apps to launch (a session starts for them)
# open http://127.0.0.1:8080
```

The build compiles the web client (`web/`: the client library and the default shell, with
npm) and embeds the shell in the binary. Launch
apps from the app menu, the run box, desktop icons, or from any shell with
`WAYLAND_DISPLAY` set to a session's socket (printed at startup, and shown in
Settings → About).

## Options

Settings come in layers; each one wins over those before it:

1. **Built in**: the defaults in the table below.
2. **System defaults**: a defaults file (`--defaults FILE` or `WEBDE_DEFAULTS`; on NixOS,
   `services.webde.settings`), then environment variables.
3. **Your choices**: `$XDG_CONFIG_HOME/webde/config.toml` (`--config FILE`), which holds only
   what you changed. Settings writes it: the settings marked *system* there, saved together
   with the Save bar (Reset takes a setting out of it). It can also be edited by hand.
4. **The command line**, for that run only.

The defaults file and config.toml use the same names (the "Setting" column, `.` being a
TOML table: `stream.max_fps` is `max_fps` under `[stream]`). Besides the named variables
and options in the table, any setting can be given by its name: `WEBDE__STREAM__MAX_FPS=30`
(`__` between the parts; parts in capitals are lowercased) or `--set stream.max_fps=30`
(repeatable). Their values are TOML (`30`, `true`, `["foot", "kitty"]`), else text. Unknown
names are warned about and ignored (`--set` refuses them).

**Deployment settings** (`listen`, `tls`, `tls_cert`, `tls_key`, `password_file`,
`password_hash`, `shell_dir`) set by the system (defaults file or environment) can't be changed in
config.toml or Settings: the login session and services rely on them. Settings marks
them, and settings the command line sets, and disables them.

The shell's settings (theme, bars, desktop: what `shell.json` holds, see Shell) take
system defaults the same way, under `[shell]` in the defaults file or as
`WEBDE__SHELL__…` variables (`WEBDE__SHELL__THEME__mode=light`: a part with small
letters keeps its case, as the shell's names are camelCase), but not from the command
line. Other shells (see [SHELLS.md](SHELLS.md)) have a table each, by their id:
`[shells.<id>]`, or `WEBDE__SHELLS__<ID>__…`. `[browser]` holds defaults for what each browser keeps for itself (sound, the
microphone's processing, the Mac Command key); `stream.resolution` too.

An older config.toml that held every setting is converted once on start: it keeps only
what differs from the built-in defaults, and the original is kept as `config.toml.bak`
(`shell.json`'s as `shell.json.bak`). `webde --print-config` prints the settings in effect;
`webde --help` lists every option.

| Launch option | Environment | Setting | Default |
|---|---|---|---|
| `--listen ADDR:PORT` | `WEBDE_LISTEN` (or `WEBDE_ADDR`) | `listen` | `127.0.0.1:8080` |
| `--networks NAMES` | `WEBDE_NETWORKS` (comma-separated, `none` for none) | `networks` | none (network interfaces served too, at `listen`'s port, by name: `tailscale0`, `wg0`, or `*` for every network. Followed as they come and go: a VPN that starts later, or restarts, is served within 3 s, and a change applies without a restart. Each address gets a socket of its own, so a network not chosen can't reach WebDE. Set by the system, it can't be changed in Settings) |
| `--config FILE` | `WEBDE_CONFIG` | | `$XDG_CONFIG_HOME/webde/config.toml` |
| `--defaults FILE` | `WEBDE_DEFAULTS` | | none (the system defaults file) |
| `--set NAME=VALUE` | `WEBDE__NAME__PARTS` | any | |
| `--tls[=BOOL]` | `WEBDE_TLS` | `tls` | `true` (HTTPS on the same port, see below) |
| `--tls-cert FILE`, `--tls-key FILE` | `WEBDE_TLS_CERT`, `WEBDE_TLS_KEY` | `tls_cert`, `tls_key` | a self-signed certificate |
| `--network-manager[=BOOL]` | `WEBDE_NETWORK_MANAGER` | `network_manager` | `true` (Settings → Remote access lists and changes the server's VPN connections through NetworkManager. `false`: WebDE never runs `nmcli`) |
| `--tailnet-users LOGINS` | `WEBDE_TAILNET_USERS` (comma-separated, `none` for anyone) | `tailnet_users` | anyone (browsers coming over Tailscale get in only as one of these tailnet users, `name@github`: see "Tailscale" below) |
| `--tailscale[=BOOL]` | `WEBDE_TAILSCALE` | `tailscale` | `true` (use Tailscale where it's installed: see "Tailscale" below. `false`: WebDE never runs `tailscale`) |
| `APP...` (positional) | | `apps = [...]` | none; apps started in each new session |
| `--gpu[=BOOL]` | `WEBDE_GPU` (`WEBDE_NO_GPU=1` = false) | `session.gpu` | `true` |
| `--render-node PATH` | `WEBDE_RENDER_NODE` | `session.render_node` | first `/dev/dri/renderD*` |
| `--xwayland[=BOOL]` | `WEBDE_XWAYLAND` | `session.xwayland` | `true` |
| | | `session.sharp_x11` | `true` (X11 apps draw at the screen's scale; off: at 1×, enlarged, in new sessions. See [X11 apps and the screen's scale](#x11-apps-and-the-screens-scale)) |
| `--audio[=BOOL]` | `WEBDE_AUDIO` | `session.audio` | `true` |
| `--dbus[=BOOL]` | `WEBDE_DBUS` | `session.dbus` | `true` (a private D-Bus bus per session) |
| | | `session.dbus_forward` | the keyring: `org.freedesktop.secrets`, `org.freedesktop.impl.portal.Secret`, `org.kde.kwalletd5`, `org.kde.kwalletd6` |
| | | `session.restore` | `ask` (a session that crashed, or was stopped by a shutdown, can be started again with its apps and windows: `ask` offers it, `always` does it by itself, `never` saves nothing; see Sessions) |
| `--drop-dir DIR` | `WEBDE_DROP_DIR` | `session.drop_dir` | `~/Downloads/WebDE` |
| | | `session.screenshot_dir` | `Screenshots` in your Pictures folder (as `~/.config/user-dirs.dirs` has it, else `~/Pictures`); made with the first one saved |
| `--single-instance-apps NAMES` | `WEBDE_SINGLE_INSTANCE_APPS` (comma-separated, `none` for none) | `session.single_instance_apps` | browsers, Electron apps and Steam (`webde --print-config` lists them): apps the page offers to close on the server's desktop first, as their windows would open there (NixOS: `services.webde.singleInstanceApps`) |
| `--xkb-layout`, `--xkb-variant`, `--xkb-options` | `WEBDE_XKB_LAYOUT`, `_VARIANT`, `_OPTIONS` | `keyboard.*` | libxkbcommon's (`XKB_DEFAULT_*`) |
| `--quality auto\|best\|high\|balanced\|low` | `WEBDE_QUALITY` | `stream.quality` | `auto` (see Streaming; the old `lossless` reads as `best`) |
| `--games-quality same\|auto\|best\|high\|balanced\|low` | `WEBDE_GAMES_QUALITY` | `stream.games_quality` | `same` (the quality of games, videos and full-screen windows) |
| `--video auto\|vaapi\|x264\|off` | `WEBDE_VIDEO` | `stream.video` | `auto` |
| `--codec auto\|h264\|hevc` | `WEBDE_CODEC` | `stream.codec` | `auto` (HEVC for games, videos and full-screen windows, H.264 for the rest; `hevc`: HEVC for every window. HEVC only where the GPU encodes it and the browser decodes it, else H.264; see Streaming) |
| `--max-fps N` | `WEBDE_MAX_FPS` | `stream.max_fps` | `60` |
| `--max-kbps N` (0 = none) | `WEBDE_MAX_KBPS` | `stream.max_kbps` | `0` |
| `--resize auto\|live\|pause\|release` | `WEBDE_RESIZE` | `stream.resize` | `auto` (when a window being resized is told its new size; see Streaming) |
| `--sound high\|standard\|low\|uncompressed` | `WEBDE_SOUND` | `stream.sound` | `high` (how the session's sound is sent: Opus at 160, 96 or 48 kbit/s, or uncompressed PCM; see Audio) |
| | | `stream.resolution` | `1.0` (the share of the screen's pixels windows are sent at, 0.25–1; the old words `device` and `standard` still read as 1 and 0.5) |
| | | `stream.sharp_upscaling` | `true` (full-screen games and videos with fewer pixels than the screen are enlarged with FSR 1; see Streaming) |
| | | `browser.command_key` | `auto` (what a Mac's Command key sends: `ctrl`, `super`, or `auto`: Ctrl on a Mac) |
| | | `browser.sound` | `true` (play the session's sound) |
| | | `browser.echo_cancellation`, `browser.noise_suppression`, `browser.auto_gain` | `true` (the browser's processing of the microphone) |
| `--runtime-dir DIR` | `WEBDE_RUNTIME_DIR` | | `$XDG_RUNTIME_DIR/webde` |
| `--check-damage` | `WEBDE_CHECK_DAMAGE` | `session.check_damage` | off |
| `--log-level error\|warn\|info\|debug\|trace` | `WEBDE_LOG` (`RUST_LOG` overrides it with a full filter) | `log_level` | `info` |
| | `WEBDE_LOG_DIR` | | `$XDG_STATE_HOME/webde/logs` |
| `--report` | | | prints a bug report (see Logs) and exits |
| `--login-link [--device NAME]` | | | prints a one-time login link (see Logging in) and exits; with `--device`, a pairing code too |
| `--pair` | | | prints a code to pair a login service with (see Logging in) and exits |
| `--password-file FILE` | `WEBDE_PASSWORD_FILE` | `password_file` | none (the WebDE password, see Logging in; `WEBDE_PASSWORD` also works) |
| `--password-hash HASH` | `WEBDE_PASSWORD_HASH` | `password_hash` | none (an Argon2id hash: `webde --hash-password`) |
| `--shell-dir DIR` | `WEBDE_SHELL_DIR` | `shell_dir` | the built-in shell (serve a shell's build output from this folder instead; read at start; see [SHELLS.md](SHELLS.md)) |
| | | `lock_after_days` | `14` (a paired device unused this long locks; each device can have its own) |
| | | `kiosk_lock_minutes` | `10` (the kiosk locks after this long without input) |
| `--set-password` | | | sets the WebDE password (asks for it) and exits |
| `--hash-password` | | | prints a hash for `password_hash` (asks for the password) and exits |
| `--device-links[=BOOL]` | `WEBDE_DEVICE_LINKS` | `device_links` | `true` (one-time links for other devices; off: they log in through a login service) |
| | | `ticket_hours` | `12` (how long a login through a login service lasts, 1–720) |

Settings apply to sessions started afterwards (`listen` after a restart). The streaming
and `[browser]` settings are defaults: each browser can choose its own (Settings → Sound,
Displays & input and Streaming), which apply at once and win over them. The defaults themselves are
under Advanced in those sections.

## Other devices (HTTPS)

To use WebDE from another device (`--listen 0.0.0.0:8080`), open it over **HTTPS**:
`https://<server>:8080`. Browsers give a page what WebDE needs (WebCodecs video,
AudioWorklet sound, the microphone, the clipboard) only in a secure context: HTTPS, or
`localhost`. Over plain HTTP from another device there was no sound at all, and busy windows
came as still images.

The server takes HTTP and HTTPS on the same port. Plain page loads from other hosts are
redirected to HTTPS; `localhost` keeps working over HTTP. Without `tls_cert`/`tls_key`, a
self-signed certificate is made for the server's host name (and `.local` name) and
addresses, and remade when it gains new ones (in `tls/` next to `config.toml`). The browser
warns about it once per device; accept it (or install `tls/cert.pem` as trusted on the
device). With TLS off and an insecure page, a notice says what's missing, and sound still
plays through a fallback player (no microphone).

### As an app

Browsers can install WebDE as an app: a window of its own, without the address bar and tabs,
and an icon among the device's apps. **Settings → System → Install WebDE as an app** asks
the browser, or says how it's done there:

- **Chrome, Edge and other Chromium browsers:** that button, or the icon in the address bar.
  They need a certificate they trust (Tailscale's below, or one of your own) or the server's
  own `127.0.0.1`; with the self-signed one they only offer a plain shortcut.
- **Safari on a Mac:** File → Add to Dock.
- **iPhones and iPads:** Share → Add to Home Screen. Its logins are apart from Safari's, so
  it asks for one once more (a pairing code works).
- **Firefox** doesn't install web apps.

In Chromium the arrow in the app's title bar hides that bar's own line, and WebDE draws
there (Window Controls Overlay): a bar at the top of the screen moves up into it, beside the
window's buttons; without one, a strip shows the session's name. Its empty parts move the
window. As in a tab, keys such as Ctrl+W reach apps only in full screen.

When the server doesn't answer, the app opens anyway, says so, and goes on by itself once it
does. For that the browser keeps the shell's own files (a service worker,
`web/packages/shell/public/sw.js`); it never handles the API, logins or the stream. Browsers
allow this only with a trusted certificate too, and the kiosk doesn't use it.

### Tailscale

**From away from home, use a VPN**, Tailscale or WireGuard, and serve WebDE on it
(`networks`), never straight on the internet: a logged-in browser controls the desktop, so
strangers shouldn't even reach the login page. The VPN doesn't replace logging in: a device
on it still needs a link or a pairing code. Tailscale is the easiest, and it gives WebDE a
real certificate (below); Settings → Remote access sets it up.

Where Tailscale is installed (and `tailscale` isn't `false`), WebDE reads its state through
the `tailscale` command every 15 s: the machine's MagicDNS name, its tailnet addresses,
whether the tailnet has HTTPS certificates on (admin console → DNS → HTTPS Certificates),
and whether WebDE's user may change tailscaled's settings (it's root, or tailscaled's
operator: `tailscale set --operator=USER`).

With HTTPS certificates on and that permission, WebDE gets a real certificate for the
MagicDNS name (`tailscale cert`, Let's Encrypt), keeps it in `tls/<name>.crt` and `.key`,
and runs `tailscale cert` again daily, which renews it when a third of its 90 days is left
(after a failure: hourly). A browser opening the `.ts.net` name gets that certificate (by
SNI): no warning, and passkeys work. Every other name still gets the self-signed one (or
your own). When the tailnet reaches WebDE (`networks` has `tailscale0`, or `listen` is on
every address), login links list the `.ts.net` name first.

For browsers on the tailnet, `tailscale whois` says whose device each one is; Settings →
Devices & sign-in shows it, and whether Tailscale connects it directly or through one of
its relay servers (DERP, a region like `fra`, from `tailscale status`; or a peer relay).
A relayed path is slower: when the connection is what slows a session down, the
slowdown notice says so.

**Only some tailnet users** (`tailnet_users`, Settings → Remote access): browsers coming
over Tailscale get in only when `tailscale whois` names one of these users (case doesn't
matter); others get a "Not allowed here" page, the login page included. It's checked on
top of logging in, never instead of it: a device isn't its person. It fails closed: an
address Tailscale doesn't know, or `tailscale` off, is refused. A change that would shut
out the browser making it (over the tailnet) is refused. Browsers not on the tailnet
aren't affected. Answers are kept for 10 minutes; the first request from an address waits
for `tailscale whois` (3 s at most).

WireGuard's smaller packets (Tailscale's MTU is 1280) need nothing of WebDE's: the stream
is TCP, which sizes its segments to the path by itself.

Settings → Remote access sets it up step by step, ticking each off as it's done (here or
elsewhere): install Tailscale (NixOS: `services.tailscale.enable = true;`), start it, let
WebDE manage it ("Allow" runs `pkexec tailscale set --operator=USER`, whose password prompt
comes to the page; or `services.tailscale.extraSetFlags = [ "--operator=USER" ];`), log the
server in (Tailscale's login page opens in a new tab), turn on MagicDNS and HTTPS
certificates in the admin console, and serve WebDE on `tailscale0`. Then it shows the
address to open. Its Networks group chooses `networks`, and asks before turning off the
network the browser came by.

### Other VPNs

Settings → Remote access → VPNs lists NetworkManager's WireGuard and VPN-plugin
(OpenVPN and the like) connections, through `nmcli`: connect, disconnect, remove, and
serve WebDE on one (its interface in `networks`; a WireGuard connection's interface is
known before it connects). "Import a WireGuard file…" takes a `.conf`
(`nmcli connection import`): the connection and its interface are named after the file,
and it's left disconnected and not connecting by itself. A file whose `AllowedIPs` has
`0.0.0.0/0` or `::/0` (all of the server's traffic) is imported only after a warning.
Disconnecting or removing the connection the browser came by asks first. While the file
is imported it's in the runtime directory, readable by WebDE's user only, and removed
after. Whether a change is allowed is NetworkManager's polkit policy (usually yes in a
local session; otherwise the prompt comes to the page). Without NetworkManager, a VPN
connected another way is chosen by its interface under Networks.

A connection that sends no request within 30 s is closed (browsers open spare ones). A
device that disappears without closing its connections (sleep, a lost network, a dropped
VPN) is noticed within about two minutes, by TCP keepalive. The system holds at most
128 KiB not yet sent per connection (`TCP_NOTSENT_LOWAT`), so less waits behind a lost
packet. The server raises its own
open-file limit to the system's maximum, as every connection uses a few; sessions, and the
apps in them, keep the usual limit.

## Logging in

Every browser logs in once, with a **one-time link**, and then stays logged in (a cookie,
kept for a year after its last use). The page itself loads without a login; everything it
does (the sessions, the API) needs one.

- **On the server:** `webde --login-link` prints a link; open it in a browser here. When
  WebDE is started from a terminal, it prints one too.
- **Other devices:** on a device that's logged in, Settings → Devices & sign-in → Add a device gives a
  link, its QR code, and a **pairing code** (`K7QM-4XPA-9TZC`); open the link on the new
  device, or type the code on its login page ("Have a pairing code?"). Or on the server:
  `webde --login-link --device "Phone"` prints both. The link lists the server's addresses:
  Tailscale's `.ts.net` name first when it has a real certificate, then Tailscale's address.
  The pairing code is the link's secret: 12 characters, without 0/O or 1/I/L, case, spaces
  and dashes ignored; one use between the two. It's about 2^59 codes, and failed logins are
  held to 30 a minute.
- **The kiosk** (the login screen's WebDE session) logs itself in.
- A link works once, for 10 minutes. Links are files in the runtime directory, only
  readable by you, so other users of the machine can't make one.
- **Already logged in at another address of the server?** A login belongs to one address
  (`nixos:8080`, `192.168.1.5:8080` and `localhost:8080` are separate to a browser). The
  login screen at a new address offers "From <the other address>": that address asks you
  to confirm, then logs this browser in at the new one. Only the server's own names and
  addresses, and ones devices logged in at, are accepted.
- Logins from the server (the terminal's link, the kiosk) only work on requests from the
  server itself: from loopback, to a loopback name, with no proxy headers (`Forwarded`,
  `X-Forwarded-*`, `X-Real-IP`, `CF-Connecting-IP`…). Anything arriving through a proxy or
  tunnel counts as another device.
- Settings → Devices & sign-in lists the logged-in browsers. Logging one out closes the sessions it
  has open at once (they keep running) and it needs a new link to come back.
- Logins are kept in `devices.json` next to `config.toml` (mode 0600; only hashes of the
  cookies). Deleting the file logs every browser out.

### The password

WebDE needs a password before other devices can be paired, but **the password never logs
a new browser in**: pairing always takes a link or QR code. It **unlocks** a paired device
that locked:

- unused for its lock time (14 days by default, `lock_after_days`); an open session
  counts as use;
- the kiosk: at each start, and after 10 minutes without input (`kiosk_lock_minutes`);
  its sessions keep running underneath;
- after the password changed.

Each device's lock time can be changed in Settings → Devices & sign-in (5 minutes to 90 days); that
needs the password, so a stolen, unlocked device can't keep itself unlocked. A locked
device's connections close; it stays paired. After 5 wrong passwords a device is logged
out (it needs a new link); the kiosk is never logged out, it waits longer after each
wrong one. Wrong passwords on all devices together are limited too. Devices logged in
through a login service don't lock (the service logs them in again).

Setting it, first match wins:

1. the config: `password_file` (a file holding it, e.g. a secret from agenix or sops;
   the NixOS module's `services.webde.passwordFile`), `password_hash` (from
   `webde --hash-password`), or `WEBDE_PASSWORD` (WebDE takes it out of its environment
   at start, so apps don't inherit it). Settings can't change these; changing one locks
   every device.
2. set in WebDE: on the kiosk's first start (it asks before showing the desktop), on any
   paired device the first time (it asks too), with `webde --set-password`, or in
   Settings → Devices & sign-in → WebDE password (needs the current one). Kept as an Argon2id hash in
   `password.json` next to `config.toml` (mode 0600). Changing it locks every other
   device, the kiosk included; they stay paired.

The password guards against other devices and people, not against apps you run: they run
as you and can read WebDE's files.

### Login services

A **login service** (WebDE-auth, coming next; see `future_work.md`, point 5) logs people in
with passkeys, or a password and a one-time code, and sends them to WebDE logged in. WebDE
and the service are **paired** once:

1. Get a code: Settings → Devices & sign-in → Pair a login service, or `webde --pair` on the server.
   It works once, for 10 minutes (case, dashes and spaces don't matter; I and L read as 1,
   O as 0).
2. Enter it in the login service. The service sends WebDE its public key, signed with the
   code; WebDE answers with its id, also signed with the code, so each side knows the other
   had it. After 10 wrong attempts every pending code is thrown away.

From then on, a browser that isn't logged in shows "Log in with …" for each paired service.
The service logs the person in and sends the browser back with a **ticket**: signed by the
service, for this WebDE only, valid for a few minutes, usable once. The browser gets a login
cookie for `ticket_hours` (12 by default), then logs in again. Settings → Devices & sign-in shows who
each such browser logged in as, and how. The service can also log a device out at once.
**Unpair** a service in Settings → Devices & sign-in: it can't log anyone in any more, and the browsers
it logged in are logged out.

The services are kept in `auth.json` next to `config.toml` (mode 0600; only their public
keys). With `device_links = false`, other devices can only log in through a login service
(links made on the server and the kiosk keep working).

Until a login service is set up, keep WebDE on a network you trust (your LAN, or a VPN such
as Tailscale), not on the open internet.

### Protections

- **The cookie** is `__Host-webde_<port>` over HTTPS: browsers take a `__Host-` cookie only
  from HTTPS, with no domain, so nothing on another port or a sibling name can set or
  replace it. Over plain HTTP (on the server itself) it's `webde_<port>`. Browsers logged in before
  the prefix existed keep their old cookie, which still works. It's HttpOnly and
  SameSite=Strict. Cookies don't tell ports apart, so other services on the same host name
  receive it: give WebDE a host name of its own if others run there.
- **Headers:** every answer carries a Content-Security-Policy (the page runs only its own
  scripts, loads images from anywhere for wallpapers and cover art, and can't be framed by
  other sites), `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin` (a login
  link's token never goes to another site) and `X-Frame-Options: DENY`. With a certificate
  of your own (`tls_cert`), the page also sets HSTS for 180 days: browsers then use only
  HTTPS for that host name, every port of it. (They ignore HSTS from a self-signed
  certificate.)
- **Connections:** at most 256 open at once from one address and 2048 in all; more are
  closed at once (logged, at most once a minute). Loopback isn't limited: the kiosk, and
  proxies and tunnels, whose users all arrive from there.
- **Tested:** the request parser has a fuzz target (`fuzz/`, see Development), and the
  wire tests send 1500 mangled requests to everything reachable without a login.

## Sessions

A session is a complete desktop (its own compositor process, Wayland socket, Xwayland
display, audio devices and apps), independent of browser tabs and of other sessions.

- Sessions are started from the session picker, the Sessions widget or Settings →
  Sessions, where they can also be renamed and ended. The server starts none by itself,
  except one for apps given at its start and, with `session.restore = "always"`, the saved
  ones.
- A tab holds any number of sessions and shows one at a time (switch with the Sessions
  widget). Hidden sessions keep running, but nothing is streamed for them (no bandwidth);
  showing one sends only what changed meanwhile.
- A session shows in one tab at a time. Opening it in another tab moves it there; the first
  tab offers to bring it back. Closing a tab, or "Close in this tab", leaves the session
  running in the background. A new tab shows the session picker (the kiosk's too), as does
  a tab after the server has started again, or after its connection was lost for 5 minutes
  or more; a reload keeps the tab's sessions.
- A session sends something every second. After 5 seconds of nothing the connection counts
  as lost, even if the socket hasn't noticed (a network that's gone can take TCP minutes):
  the connection's dot and the desktop say "Connection lost for …". After 10 seconds the
  tab drops it and connects again, giving up on an attempt that hasn't opened in 10 seconds. On a phone
  the picker's main button starts a mobile session. Windows keep their places and sizes from the other tab; ones too big for this
  screen (or for the tab after it shrinks) are made to fit and moved into view.
- Sessions outlive the server: stopping and restarting WebDE (even after an update) finds
  them again. Sessions started by an older build are marked as such; end them and start
  new ones to get updates. A session that crashes takes its helpers along (sound capture,
  the volume watcher, its D-Bus bus); its audio devices are removed by the next session
  that starts. Each session's files (socket, info, D-Bus bus) are in the runtime
  directory; its logs are kept with WebDE's (see Logs).
- Apps open in another session are marked in the app menu, pinned apps, desktop icons and
  the mobile home screen. Launching one asks whether to go to that session (its window is
  brought forward), move the app here (a running app can't change sessions: it's closed
  there, after any question it asks, and started here), or open another one here.
  Terminals aren't asked about. Sessions report their apps (window app ids and program
  names) every few seconds; what the page started in a session in the last few seconds
  counts as open there before its report says so. A session's apps are the processes it
  started, those whose environment names its Wayland socket or D-Bus bus, and those with
  one of its windows (Flatpak apps and Electron apps hide the first two), with their
  children.

### When something fails

- **A session's helpers** come back when they die, up to 3 times a minute each, and the
  page says so: Xwayland (on the same display; X11 apps that were open lose their windows),
  the session's D-Bus bus (with the tray, notifications, media players and portal on it;
  apps connected to the old bus lose it) and the sound devices (when the sound server
  restarts, or they're removed: set up again as soon as it's back).
- **A session that stops responding** (its main loop stuck for 5 s, or the process frozen)
  is marked "not responding" in the Sessions widget; its log says where it's stuck. It's
  left running: it may recover, or it can be ended.
- **Windows come back** after a session crashed, or the computer was shut down with it
  running. A session saves its apps and windows every 10 s (how each app was started; each
  window's app id, title, size and place on the page) to `layouts/` next to the logs. Started
  again, its apps start again and each window that comes back within 2 minutes gets its
  saved size and place, matched by app id and title (else app id, in order). Apps restore
  their own contents (browsers their tabs; a terminal starts afresh). With `session.restore
  = "ask"`, the crash screen has a **Restore** button, and stopped sessions are listed in the
  Sessions widget (click to restore; ⋯ → Forget). With `"always"`, WebDE restores them by
  itself: at start-up instead of a new session, and after a crash (but not after a second
  crash within 2 minutes of being restored). A session ended by the user isn't saved.
- **Logging out of the machine** ends a WebDE started in that login if logind's
  `KillUserProcesses` is on (it's off by default on NixOS and many distributions; WebDE
  warns at start-up when it applies). A session stopped this way is saved, so it can be
  restored. To keep sessions running across logouts, run WebDE as a service: a systemd
  user service (the NixOS module's `mode = "user"`) with `loginctl enable-linger $USER`,
  which keeps your user services running with no one logged in (otherwise they stop when
  your last login ends; WebDE says so at start-up), or a system service in a login of its
  own (`mode = "session"`, or [`contrib/webde@.service`](../contrib/webde@.service), see
  Authentication prompts).

### Mobile sessions

"New mobile session" (Sessions widget, Settings → Sessions) starts a session that works
like a phone; on a phone-sized touch screen, a new tab starts one by default.

- Every app window fills the screen between a status bar (clock, tray, sound, connection;
  tap or pull it down for quick settings) and a navigation bar: **Back** (closes the
  switcher, a menu, the keyboard, a Settings window, or sends Escape to the app), **Home**
  (the home screen: favourites, all apps, search or run a command), **Open apps** (cards of
  the open windows; tap to switch, swipe sideways or × to close) and the **keyboard**.
- Dialogs are centred and kept on screen. Apps that can't be as small as the screen
  (a minimum width over the phone's) are shown scaled down to fit, and asked for the
  height that fills the screen at that scale.
- Quick settings: the same panel as the desktop's (see **Quick settings** under the bar's
  widgets), with every action as a tile, the on-screen keyboard, and the notifications.
- Apps are told they're on a phone: `QT_QUICK_CONTROLS_MOBILE=1` and
  `PLASMA_PLATFORM=phone:handset` (Kirigami/KDE and Qt Quick apps switch to their mobile
  layouts). GTK 4 / libadwaita apps adapt to the narrow window by themselves.
- Turning the phone resizes the apps; so does the on-screen keyboard (apps shrink to the
  space above it).

### D-Bus

Each session has its own D-Bus session bus (`session.dbus`). Without one, apps would share
the bus of the desktop WebDE was started from, and anything started through it would open
there, not in WebDE: D-Bus-activated apps and services, links opened through portals, and
single-instance apps handing over to a copy already running on the host. The bus starts
services with the session's environment (its Wayland and X displays), so portals' dialogs,
file managers and the like open in the session.

Services that must not run twice (`session.dbus_forward`, the keyring by default) are passed
through to the host's bus when the host runs them, so apps in WebDE use your real keyring;
otherwise they can't be started on the private bus. (Started a second time, gnome-keyring
never takes its name, and everything asking for it, the portal included, waited 25 s.)
The document portal and its permission store are forwarded the same way when the host runs
them (there can only be one: its FUSE mount is `$XDG_RUNTIME_DIR/doc`; Flatpak apps need it).
Each forwarded service gets a connection of its own, so calls addressed to its unique bus
name (as GDBus proxies send them) reach it too.

Apps that find an already-running copy by other means than D-Bus still hand over to it:
Chromium and Electron apps such as VS Code (a socket in their profile), Steam, Firefox. Their
window then opens where that copy runs. WebDE checks first: launching one that runs on the
host's desktop asks whether to close it there and open it here, or to open it here with a
separate WebDE profile (`~/.local/share/webde/profiles/<app>`; browsers and Electron apps).
A launch that ends within seconds without a window, while the app runs elsewhere, is
reported the same way.

### Portals

Each session is its own desktop to apps: `XDG_CURRENT_DESKTOP=WebDE`, with a
`webde-portals.conf` (in the runtime directory) that picks WebDE's portal backend, then GTK's
or KDE's for the rest (never GNOME's, which needs GNOME Shell: with the host's GNOME/niri
choice, every GTK Flatpak waited 25 s at start). WebDE's backend, served by the session:

- **Settings**: apps follow the shell's dark/light theme, accent colour, animations setting
  and cursor (libadwaita, GTK 4, Qt 6, Flatpaks), live.
- **File chooser**: a file dialog in the page, with your places (home, XDG folders, GTK
  bookmarks), filters, new folders, hidden files and a path field: type or paste a path
  (`~` is home) and it lists the folders that match (Tab completes, `/` goes into the one
  chosen, Enter opens). Its search finds files and folders by name in the folder shown and below
  it (nearest first, each with the folder it's in; up to 6 levels, without hidden folders
  unless they're shown, or `node_modules`); a folder found opens with a double click.
  Keys: the arrows (Shift for a range when several can be picked), Enter, Backspace for
  the folder above, `/` or `~` to type a path, typing to search, Escape. **From this device** copies files from the
  machine the browser runs on into the folder shown and opens them.
- **Inhibit**: an app keeping the screen on keeps the browser's screen on (Wake Lock).
- **Notification**: portal notifications (Flatpaks, GApplication) appear with WebDE's own.
- **Global shortcuts** (version 1): keys an app asks for (push to talk, a screenshot tool's
  key) reach it wherever you are. The first time an app asks, the page shows its shortcuts
  with the keys it suggests; change them, clear them, then **Allow** or **Don't allow**
  (Escape: not now, it asks again next time). The answer is kept per app id in
  `app-shortcuts.json` next to `config.toml`, so the app isn't asked again; in **Settings →
  Keyboard shortcuts** (marked "App's own"), clicking one changes its keys (the app hears
  at once) or forgets the app.
  The page catches the keys in the session in front, after the shell's own (a clash with
  the shell's keys is marked, and the shell's win): the app gets a press when they go down
  and a release when the key comes up, or when the browser loses focus. Keys an app had
  already (Ctrl, Alt) are let go in the app first. A modifier on its own can't be an app's
  shortcut. The portal names unsandboxed apps only if they register with an installed
  app's id; apps it can't name share one entry, "". It needs the session's D-Bus
  (`session.dbus`) and xdg-desktop-portal on the server; without them, Settings →
  Keyboard shortcuts says why apps can't ask.

Screen sharing (ScreenCast) isn't offered.

### Authentication prompts (polkit)

WebDE is a polkit authentication agent: when an app needs authorization (pkexec, mounting a
disk, gamemode, package managers, NetworkManager…), the password prompt appears in the
page of the session that asked (every tab, if no session did). Polkit checks the password
itself (through its helper); WebDE only passes it on. Over plain HTTP the dialog warns that
the password crosses the network unencrypted.

Polkit sends prompts to the agent of the asking app's **login session**, one agent per
session. Started from a terminal on your desktop, or as a systemd user service, WebDE and its
apps are in no login session of their own, so polkit counts them as part of your graphical
session, whose desktop (GNOME, KDE, a niri/Hyprland shell…) usually has an agent already:
the prompts then appear on that desktop, not in WebDE (Settings → Devices & sign-in says so). To get
them in WebDE, run it in a login session of its own: [`contrib/webde@.service`](../contrib/webde@.service)
is a system service that does that (`PAMName=login`):

```sh
sudo cp contrib/webde@.service /etc/systemd/system/
sudo systemctl enable --now webde@$USER      # edit ExecStart to where webde is
```

On NixOS, the module's default mode does better: "WebDE" on the login screen runs it in your
own login (see Install with Nix); `mode = "session"` is this service.

This also makes WebDE independent of any desktop on the machine (a headless server works the
same). A session without a seat isn't "local and active" to polkit, so actions that a desktop
user may do without a password (mounting a USB disk, for example) ask for one in WebDE, which
suits a desktop used from other devices.

## Shell

The shell is a React app. Everything is customizable, from Settings (a window like any
other) or by right-clicking bars, the desktop, icons and title bars:

- **Settings**: sections for Appearance, Desktop & bars, Sound, Displays & input, Streaming, Apps,
  Sessions, Devices & sign-in, System and About, each with its rarely needed settings
  folded under Advanced. The search above the sections (Ctrl+F) looks through every
  setting by its name, description, other words for it and its choices, and shows the
  matches from all sections with their controls, the words marked; Enter shows the first
  one in its section, Escape clears the search. Badges say where a setting is kept: *this
  browser*, *system* (config.toml, for new sessions, saved with the Save bar that appears
  when one changed), *kiosk*; the rest are the shell's (shell.json).

- **Bars** on any screen edge (several are fine), with a chosen size and widgets in any
  order: app menu (installed apps from `.desktop` files, search, run a command), task
  manager, pinned apps, run box, clock with calendar, sessions, sound (with the microphone),
  status, tray, on-screen keyboard (touch screens only), now playing (media controls),
  clipboard sync, settings, spacers and separators. The default bar has the app menu, task
  manager, now playing, tray, keyboard, sound, status, sessions and clock. Windows
  are maximized into the space between the bars, which is also the output size apps see.
- **App menu** (the launcher; **Super** on its own or **Alt+F1** opens and closes it, where
  the browser and the system let those keys through; see **Shell shortcuts**): installed apps by category (Internet,
  Games, Sound & video, Graphics, Office, Development, Education & science, Accessories,
  System, Settings, Other; an app is listed under the first that fits from its `.desktop`
  categories), with a **Frequent** row above all apps: those started from it most, and
  lately (kept in this browser). The search looks through names, `GenericName`,
  `Keywords`, descriptions and commands, marks the words, finds WebDE's own Settings and
  System monitor too, and always offers to run what was typed as a command. Keys: typing
  searches; the arrows move through the Frequent row and the list (PageUp/PageDown,
  Home/End too); Enter starts; Shift+F10 or the Menu key opens an app's menu (its own actions
  from its desktop file, such as "New private window"; pin; add to the desktop); Tab goes to the categories (the arrows pick one, typing searches again);
  Escape clears the search, then closes.
- **Task manager**: an icon per app, pinned and running together, with a mark for each
  open window (a count past three). Hovering over an icon shows the app's windows, each
  with a still of it, its title and a close button; clicking starts the app, brings its
  window forward (or minimizes it, if it's in front), or with several lists them to choose
  from. Middle-click opens another window; right-click offers the app's own actions (from its
  desktop file), pins or unpins it, opens a new window, and has the window's menu (or
  closes all its windows). Its option **A button per window** shows a button per
  window instead (with **Window titles** on or off). A Pinned apps widget on the same bar
  hides while the icons are shown, as they include the pinned apps.
- **Quick settings** (in the default bar, in place of Sound and Status): the connection's
  dot, the speaker, and marks for a shared microphone and Do not disturb; scroll on it to
  change the volume. Click it for one panel: the connection and its numbers; **Paste to
  apps**, the system monitor, Settings and **Log out** (when WebDE is the login's desktop);
  tiles for this browser's sound, the microphone, **Do not disturb** and full screen (and
  the on-screen keyboard on touch screens); the session's volume; this browser's
  **Streaming quality** (Auto, Best, High, Balanced, Saver; **More settings** opens the
  rest); and the mixer, the running apps and the sessions, each opening in place.
- **Status**: the connection's dot in the bar (and, with **Statistics in the bar**, the
  frame rate and bandwidth); click it for the connection, the stream's numbers, **Send the
  clipboard to apps**, the streaming settings, the system monitor and Settings.
- **Tray**: apps' status icons (StatusNotifierItem: Qt/KDE, Electron, Steam, Ayatana
  indicators…). Click to activate, middle-click for the secondary action, scroll, and
  right-click for the app's menu (drawn as a web menu). Next to them, **Running apps**
  lists the session's apps, including those running in the background without windows,
  with their processes and memory, to show, close, end or force-quit them.
- **Media**: what apps play (MPRIS: music and video players, browsers, Spotify…) shows in
  the bar with play/pause and skip buttons; click it for cover art, progress and seeking,
  and every player. It's passed to the browser's Media Session too, so the media controls
  of the machine you browse from work the session's players: hardware media keys, the
  lock screen, a phone's notification shade. Media keys pressed in the page go to the
  player in front as well.
- **Notifications** from apps appear at the top right, with their actions; in a background
  tab, also as browser notifications if the site may show them. One that goes away by
  itself (after 6 s, unless the app set its own time, which closes it) waits in the clock's
  menu, beside the calendar, until it's dismissed or its app closes it; a dot on the clock
  shows there are some (on a phone: Notifications in the panel). The session keeps them (at
  most 50), so they're still there after a reload or on another device. Do not disturb (in
  that menu, per browser) lets only critical ones pop up; the rest go straight to the list.
- **Windows**: drag by the title bar, or anywhere with Alt+drag; resize from the edges, or
  anywhere with Alt+right-drag (the nearest edge or corner moves; the browser's context
  menu and Alt menu bar stay out of it). Fullscreen (apps asking,
  e.g. F11 or a game, or from the window menu) hides the bars, which slide in at the screen
  edge, and makes the browser fullscreen too if it allows. Double-clicking a title bar
  (WebDE's or an app's own) maximizes and restores; a drag only starts once the pointer
  moves. **Snapping**: drag a window by its title bar to a side of the screen for that half,
  near a corner for that quarter, or to the top to maximize it; an outline shows where it
  will go before you let go. Dragged away, it gets its own size back. Snapped windows are
  told so (xdg-shell's tiled states, so apps that draw their own frame square their corners).
  Also in the window menu (Left half, Right half) and with **Super+Left**, **Super+Right**
  and **Super+Up** (maximize) where those keys reach the page; turned off in Appearance →
  Snap windows to the screen's edges. Each window's place, size before maximizing or
  snapping, stacking, and whether it's minimized, maximized, snapped or fullscreen are kept
  by the session: a tab that reconnects (or
  another device) shows the windows as they were, kept within its own screen.
  The title bar's buttons are on the left by default, as traffic lights (close, maximize,
  minimize; their symbols show on hover, and they're grey on windows in the back), with the
  app's icon on the right; on the right they're minimize, maximize, close, with the icon on
  the left. Set in Appearance → Window buttons; pressing one leaves the keyboard with the
  app. Title bars take a tint of the accent colour, the focused window's more. Right-clicking a title bar gives the window's menu.
- **A window in its own browser tab** (**Open in its own tab** in an app window's menu; also
  offered when an app goes full screen, unless turned off in Appearance → Offer full-screen
  apps their own tab). The window fills the tab, at the tab's size and scale, with no bar or
  frame; its menus and dialogs go along, and so do the keyboard, mouse capture and controllers
  while you're there. Apps see the tab as a second monitor. One that asked to be full screen
  is told it is; others are told they're maximized. A small bar shows at first, and when the
  pointer reaches the middle of the top edge: **Full screen** (browsers need a click for it) and
  **Bring it back**, which returns the window to its place, as closing the tab does. A reload
  keeps it there. On the desktop, the app's icon in the bar has a mark, its preview says **In
  its own tab**, and clicking either goes to the tab. Sound plays in the desktop's tab, or in
  the window's own while no desktop is open. If the app replaces its window (games do, going
  full screen), the new one takes the tab. Shell shortcuts don't work there: every key is the
  app's. Not in the kiosk, which has no tabs, nor in mobile sessions. X11 apps share one scale,
  the desktop's, so they can look soft in a tab with another.
- **Menus, dialogs and messages**: right-click menus work by keyboard (arrows, Enter,
  Escape; Right and Left open and leave submenus, such as tray apps' own). Escape closes
  the innermost thing open: a search's text first, then a dialog, then the menu or panel
  under it. Short messages (toasts) appear at the bottom and can be dismissed. Apps'
  notifications show at the top right with their actions and a Dismiss button, and wait
  in the clock's menu after they go.
- **A session that ends** shows why: stopped by the user, or crashed (with the reason and
  its crash report, and Restore, which starts it again with its apps and windows, when it
  was saved).
- **Touch screens**: a finger taps, drags and scrolls in apps as a touchscreen (Wayland
  touch; X11 apps get it through Xwayland), and moves and resizes windows by their title
  bars and (larger) edges. The on-screen keyboard doesn't pop up on every tap: the
  keyboard widget shows it, and it comes up by itself when an app's text field takes focus
  (apps with text-input). Apps without text-input (X11 apps, most terminals) get the typed
  text as key presses, in the session's keyboard layout; words the phone keyboard is still
  composing are typed as they change.
- **Keyboard & mouse** (Settings → Displays & input, per browser): on a Mac, Command acts as Ctrl
  (copy, paste, save…; in terminals Ctrl+Shift), Cmd+←/→ go to the start/end of the line,
  Cmd+↑/↓ of the document, Option+←/→ and Option+⌫ work by word, Cmd+⌫ deletes to the
  line start; Control stays Ctrl and Option is Alt. Or make Command Super. Under Advanced, a key tester
  shows what the browser reports, for keyboards and input methods that misbehave, and a
  mouse capture test shows whether the browser grants pointer lock (games) and what
  movement it reports. When a game locks the pointer and the browser won't capture the
  mouse, the game still gets the movement (only its pointer stays put), so a camera doesn't
  jump when the game re-centres the pointer; clicking the window captures it.
- **Shell shortcuts** (Settings → Keyboard shortcuts): one list of every shortcut, each
  with its keys, what it does and its kind, grouped by app (WebDE's own first, then each
  app's: its own and keys sent to it); chips show one kind, **Add a shortcut** lists
  them all, and clicking one opens it to change or delete. The kinds, all kept per browser
  except apps' own:
  - **Shell**: something the shell does: switch windows, open Apps, close, maximize or
    restore, minimize the window in front or make it full screen, log out.
  - **Send keys to an app**: presses keys (Ctrl+Shift+M) in a running app, wherever you are,
    for apps that can't ask for shortcuts. The app's front window gets the keyboard for a
    moment and gives it straight back; nothing moves on screen. The keys are pressed then
    let go at once, so holding them down doesn't work (push to talk needs the app's own),
    and some games pause for a moment when they lose the keyboard. When the app isn't
    running, a message says so.
  - **Command**: runs a command in the session in front, as a launcher entry does.
  - **Sequence**: several steps in turn from one shortcut: shell actions (not the switcher),
    keys sent to an app, commands, multibinds, and waits (up to 10 s each). It can show a
    notification when it runs.
  - **Multibind**: its keys run every shortcut on them at once, not only the first:
    WebDE's own and apps' own (across apps; held down, they stay held). Without one, only
    the first shortcut on some keys works. It can show a notification each time; a
    sequence's step runs it (apps' own get a press and an immediate release), and a
    sequence it runs again doesn't loop.
  - **App's own**: see Portals, Global shortcuts; apps ask for these themselves.

  The defaults are **Super** on its own and **Alt+F1** for Apps, **Alt+`** and **Alt+Tab**
  to switch windows (with Shift, backwards), **Super+Left**, **Super+Right** and
  **Super+Up** to snap a window to a half or maximize it, **Super+W** for all windows, and
  **Ctrl+Super+Left** and **Ctrl+Super+Right** for the desktop on either side (moving the
  window there too has no keys by default). A key is recorded by pressing it (a modifier on its own
  counts once it's let go; Escape cancels, Backspace clears); keys are the physical keys, so
  they stay put on any layout. Any key not listed goes to the app, so removing a shortcut
  gives its keys back to apps. Keys browsers and systems usually keep (Alt+Tab, Super,
  Ctrl+W…) are marked: they reach WebDE only in full screen in Chromium (keyboard lock) or
  on the machine's own screen. **Back to the default shortcuts** undoes this browser's
  changes.

  A changed list still gets the defaults a newer WebDE adds, unless it already uses their
  keys or has the action on other keys; defaults deleted here stay deleted. **Export** saves
  this browser's list as `webde-shortcuts.json`, and **Import…** reads one, to replace this
  browser's or add to it (keys already in use here keep what they do). Apps' own shortcuts
  aren't in the file (the server keeps them for every browser), nor the kiosk's
  (`config.toml`). The file is JSON: `webde` ("shortcuts"), `version` (1), `shortcuts` (the
  bindings) and `offered` (the defaults the list has been offered, so that one from an older
  WebDE gets the newer ones). It can hold commands to run, and the import says how many.
- **All windows** (the overview; **Super+W**, **Show all windows** in the desktop's menu,
  or the **All windows** bar widget): every window of the session side by side over the
  dimmed desktop, each as large as fits and never larger than it is, minimized ones dimmed.
  Typing finds windows by title or app; the arrows pick one and Enter brings it forward, as
  does a click; middle-click closes one, right-click gives its menu. Escape clears the
  search, then closes; so does a click on the empty space. (A phone shows its switcher.)
  Along the top are the session's desktops, each with a small picture of its windows: click
  one to go there, drag a window onto one to move it, × removes one, + adds one.
- **Screenshots** (**Print Screen**; the **Screenshot** bar widget, in the default bar;
  **Screenshot** in Apps; **Take a screenshot…** in the desktop's menu): choose an area, a
  window or the whole screen, with a delay to open a menu first. **Alt+Print Screen** and
  the window menu's **Take a screenshot** capture that window at once. Many systems keep
  Print Screen for themselves; then use the others, or set other keys. What's captured:

  | | The kiosk | Other browsers | Phones |
  |---|---|---|---|
  | Window | whole, even if covered | whole, even if covered | the app in front, at once |
  | Area | the real screen | the desktop: wallpaper, widgets and windows, not bars or menus | no |
  | Whole screen | the real screen | the tab, after the browser asks to share it | no |

  A page can't photograph itself, so outside the kiosk the desktop is put together again:
  app windows are exact; the shell's own (Settings…) are close, without gradients. A
  wallpaper from another site shows only if that site allows it.

  The picture opens in an editor: crop, draw, highlight, arrow, box, text, and Hide, which
  covers a part with solid black (blurred text can be worked back; this can't). Select
  moves a mark, changes its colour and thickness, or deletes it (**Delete**); undo and redo
  are **Ctrl+Z** and **Ctrl+Shift+Z**. **Copy** (**Ctrl+C**) puts it on the clipboard of
  the browser and of the session's apps (over 15 MB, only the browser's), **Save to
  Pictures** (**Ctrl+S**) saves it on the server (`session.screenshot_dir`), **Download** on
  this device. Closing the editor discards a picture that wasn't kept.
- **Desktops** (virtual desktops, up to 20 in each session; sessions stay separate from
  them): each window is on one desktop, or on every desktop. New windows open on the one
  you're on, dialogs on their parent's. Going to another desktop hides the rest (their apps
  are told nobody sees them, as for a minimized window). The task bar, the window switcher
  and All windows show the windows of the desktop you're on; bringing forward a window on
  another desktop (from a notification, say) goes there. Add desktops in All windows; the
  **Desktops** bar widget (in the default bar; hidden while there's only one) shows a
  button per desktop, right-click one to remove it or add another. The window menu's
  **Move to desktop** moves a window (and its dialogs) to one, to every desktop, or to a new
  one. Removing a desktop moves its windows to the one before it (the first's to the next). The session keeps the
  desktops, the one you're on, and each window's.
- **Window switcher** (**Alt+`** or **Alt+Tab**; see **Shell shortcuts**): the session's
  windows, most recent first, minimized ones too (dimmed, marked "Minimized"), with the window
  before the one in front picked. Tab (or the shortcut again) moves on, Shift+Tab back, Q
  closes the picked window, Esc closes the switcher; letting go of Alt switches, bringing a
  minimized window back. Pressed and let go at once, it switches without showing anything.
  Many windows make the cards smaller, in up to four rows, then the list scrolls. On phones
  the shortcut opens the app switcher.
- **System monitor** (app menu, or the status menu), laid out like Windows' Task Manager:
  - *Processes*: every app and process in one table, in groups (apps with windows,
    background processes, WebDE's own, and other users' with *Other users*), with CPU,
    memory and disk use, sortable by any column and searchable by name, command line or
    PID. An app opens to show its processes. **End task** (the button, Delete, or the
    right-click menu) closes an app's windows or ends a process; *Force quit* (Shift+Delete)
    stops it at once. Only WebDE's user's processes can be ended, and not WebDE itself or a
    session's compositor (end the session instead).
  - *Performance*: CPU (per core), memory, each disk (activity, read and write, and its
    filesystems), network, GPU and WebDE's streaming, each with a graph of the last minute;
    the one picked is shown in large with its details.
  - *Sessions*: each session with its status, what it sends to and receives from browsers,
    and its CPU and memory; the one picked with a graph, its apps (each can be ended), and
    *Open in this tab* and *End session*.
- **Desktop**: app shortcuts (from the app menu, "Add to desktop", or any command),
  arranged by dragging; widgets (clock, sticky note, stream monitor).
- **Appearance**: dark/light theme, accent colour, wallpaper (presets, a colour or an image
  URL), window corner radius, title bar button side, text size, translucent panels (off: the
  whole shell is drawn solid, for browsers that draw slowly), animations
  (windows opening, closing and minimizing, menus, dialogs, the mobile shell; off when
  the system asks for reduced motion), font, cursor theme and size (the shell's cursors and
  apps' named ones are drawn from the theme; new apps get `XCURSOR_THEME`/`XCURSOR_SIZE`
  and the Settings portal), title alignment, what double-clicking a title bar does, and a
  12/24-hour clock. Apps follow the dark/light theme and accent colour (Settings portal).
- **Streaming** (per browser), **Sessions**, and **System** (the server's settings: each
  shows whether it's a system default, set on the command line or set by the system, and
  Reset goes back to the system's default; whether
  password prompts come to WebDE; **Restart WebDE**, which restarts the server with the
  build on disk while sessions keep running).

The layout and appearance are stored on the server (`shell.json` next to `config.toml`,
holding only what differs from the defaults, built-in or the system's `[shell]`), so they
follow you to any browser.

## Controllers

Game controllers connected to the device the browser runs on reach the session in front:
each becomes a virtual controller on the host (uinput) that looks exactly like an Xbox 360
pad to Linux's xpad driver, so SDL, Steam, Wine/Proton and most games map it by
themselves. Rumble a game plays goes back to the real controller (where the browser
supports it: Chromium-based browsers). Switching sessions moves the controllers along.

- The browser shows a page its controllers only after a button is pressed while the page
  has focus (a notice says so when one connects), and only on a secure page (HTTPS or
  localhost).
- Controllers the browser reports with the *standard* layout (most do) map exactly; others
  map their first buttons and axes in order.
- Creating a virtual controller needs write access to `/dev/uinput`. On a desktop with
  Steam installed, Steam's udev rule gives it to whoever is logged in at the machine; for
  WebDE in a login session of its own, or a headless server, give it for good:

  ```nix
  # NixOS (the module does this unless services.webde.controllers.enable = false)
  hardware.uinput.enable = true;
  users.users.you.extraGroups = [ "uinput" ];
  ```

  ```sh
  # elsewhere: a udev rule, then log in again
  echo 'KERNEL=="uinput", GROUP="input", MODE="0660", OPTIONS+="static_node=uinput"' | sudo tee /etc/udev/rules.d/60-webde-uinput.rules
  sudo usermod -aG input "$USER"
  ```

  Without it, a notice says that controllers can't reach apps.
- Virtual controllers are system-wide (uinput has no sessions): programs outside the
  session, Steam and games on the host or in other sessions, see them too. They're named
  `Microsoft X-Box 360 pad (WebDE <session>)`.

## Streaming

Windows are sent with the cheapest encoding that looks right, adapting to each window and to
the link:

- **Still updates** (typing, menus, scrolling bits): lossless PNG or WebP for the changed
  rectangles. Big changes on a slow link are sent as JPEG first, then sharpened to lossless
  once the window settles. So is a small part that keeps moving (a little video in a page),
  on any link, unless the quality is Best.
- **Busy windows** (games, video, animations, scrolling: three large changes within
  0.4 s) switch to H.264 video, and a window that was video in the last 30 s goes straight
  back on its next big change. Video is hardware-encoded with VAAPI where available, otherwise with x264, and
  decoded by the browser's WebCodecs. It's HEVC (`stream.codec`) where the GPU encodes it and the
  browser decodes it (Safari; Chrome and Edge with a GPU that decodes it): about a third less
  data than H.264 for a film or a game, and far less at low bit rates (measured on an
  RX 6800 XT: a detailed scene in motion at 0.8 Mbit/s where H.264 can't go below 4.7). By
  default only games, videos and full-screen windows get it: that GPU's HEVC encoder loses
  track of fast scrolling (6× the data at 10 px a frame) where H.264 doesn't. Only the GPU
  encodes HEVC; with x264 it's H.264. A browser that says it decodes HEVC and then doesn't
  (Chromium on Linux, with VAAPI forced on) gives it up after three failed decoders, and gets
  H.264. Settings → Streaming says which one plays, and why it isn't HEVC. What holds still in such a window is sharpened to
  lossless while the rest moves on: the text next to a playing video is sharp. A window
  returns to lossless updates when it calms down.
- **On the GPU**: with VAAPI, the frames of a busy window never reach the CPU. The GPU draws
  the window, scales it, converts its colours and encodes it. That needs a window that
  has its contents in GPU buffers and is solid but for its edges, as its app describes it
  (shadows, round corners: only those are read back, to notice when they change); others
  (shared memory, windows see-through all over, x264) are composited on the CPU first. A hardware-decoded video goes from the decoder to
  the encoder this way, with the colours the player describes (`color-representation`:
  BT.601, BT.709 or BT.2020, limited or full range; undescribed ones count as BT.709 from
  720 lines up, as BT.601 below). After 30 frames with nothing new in them, an app
  that keeps redrawing is compared pixel by pixel, so its window can settle.
  `--check-damage` also compares each frame the GPU draws with what the CPU would. The
  session's log (at `debug`) says how many of a window's frames were read back and how many
  the GPU composed.
- **Flow control**: a window has only a few frames in flight; the browser acknowledges each,
  and apps get their frame callbacks as acknowledgements come in, so they render at what the
  link and the browser can show. Games and videos (full-screen windows, and those that say
  so) aren't held back that way: they draw on at the screen's rate, and frames the link has no
  room for aren't sent, only the newest. The link's capacity is measured from how fast big frames
  arrive (a high percentile of the last 10 s); one that arrives at once counts as having
  taken 2 ms, so the fastest links show as at least that fast. The base latency comes from a
  small message before a frame, twice a second. While nothing queues, the estimate falls
  slowly: a frame that's late now and then isn't a slower link. A round trip starts
  when a frame is handed to the connection (encoding time isn't the network's), and time
  the browser spends decoding isn't counted either, so a slow decoder lowers the frame rate
  rather than the picture quality. The link is congested when round trips exceed the base
  latency by more than the frames' own size and the link's usual unevenness explain, and
  even the least of the last half second's did, for over 150 ms (Wi-Fi's brief spikes and a
  mobile link's swings don't count; the usual unevenness is how far small messages sent
  while nothing else is on the way come back late, three times in four, over 30 s). While
  it isn't congested the estimate is never below what just got through, so a link that
  answers unevenly isn't taken for a slow one, and up to 30 frames may be in flight, a
  half-second's worth on a train. Then fewer frames are in flight and they're planned smaller. What got
  through just before is remembered: for a while no more than 85 % of that is planned with,
  rising by 4 % a second, and half as fast each time the link chokes again.
- **Even pictures**: an uneven connection delivers video in bunches. While two pictures come
  for one refresh of the screen more than about twice a second, the page shows one per refresh
  and keeps up to two for the next ones, so they're seen up to two refreshes later (about 15 ms
  on average). On an even connection each is drawn as it comes.
- **Quality** (`stream.quality`) says how much video may use, if the link has it:

  | Level | Bits per pixel | 2560×1440 at 60 fps | Big still changes |
  |---|---|---|---|
  | Automatic | 0.68 (0.3 if the CPU encodes) | 150 Mbit/s | JPEG first, by the link |
  | Best | 0.68 | 150 Mbit/s | always lossless |
  | High | 0.45 | 100 Mbit/s | JPEG at 90 first |
  | Balanced | 0.225 | 50 Mbit/s | JPEG at 80 first |
  | Data saver (`low`) | 0.045 | 10 Mbit/s | JPEG at 45 first |

  That's for games, videos (apps that say so: content-type) and full-screen windows, which
  can have a level of their own (`stream.games_quality`). They get at most three quarters of
  the link. Other windows move briefly and are sharpened losslessly when they settle: they
  get at most 0.2 bits per pixel (0.12 or 0.3 with Motion at Smoothness or Sharpness) and
  half the link. No video gets more than 200 Mbit/s.
- **Pacing**: an app is told to draw its next frame (frame callback) as soon as its frame
  arrives, like a display's vsync, if another frame may follow in flight and a frame
  interval has passed: drawing and WebDE's work overlap instead of taking turns. Frames in
  flight follow the actual round trip (with Wi-Fi's variation), at least three. A window
  sent as video skips the exact pixel comparison while composing.
- **Hidden windows** (minimized, or under a maximized or fullscreen window) aren't streamed:
  their changes add up and go out when they show again. Their apps are told to draw at most
  once a second and, with xdg-shell 6, that they're suspended, so a music player in the
  background doesn't keep redrawing at 60 fps.
- **Motion** (Settings → Streaming; the default for every browser under Advanced): *Prefer
  smoothness* switches to video after two quick big changes, on 2× screens sends big
  windows (over about 1.6 MP) at half resolution while they move, and waits a little
  longer before sharpening; *Balanced* is the default; *Prefer sharpness* uses video only for lasting
  motion, at a higher bitrate, and sharpens sooner. Fullscreen windows (games) aren't
  affected.
- **Window resizing** (Settings → Streaming; the default for every browser under Advanced): each new size
  means a redraw and a full frame at that size, so resizing live trails the pointer on a
  slow link. *Live* tells the app every size as you drag. *When paused* tells it
  once the pointer has stood still for 250 ms, and on release. *On release* tells it only
  then. Until the app has drawn the size shown, the window shows its last frame stretched
  to that size, dimmed, with the app's icon. *Automatic* (the default) is live on this
  machine, in the kiosk, and when the round trip is 10 ms or less without congestion, and
  pauses otherwise. WebDE's own windows (Settings) always resize live.
- **Frames apply whole**: a frame's regions are drawn together once all are decoded, and a
  window's new size and position take effect with the frame drawn at that size (no tearing
  while scrolling, no stretched flashes while resizing).
- **Resolution** (Settings → Streaming, per browser): the share of the screen's pixels
  windows are sent at, 25 % to 100 %; 50 % is a quarter of the data, a little softer. Down
  to 1× (50 % on a 2× screen) apps draw at that scale. Below 1× they still draw at 1× and
  their frames are scaled down (averaged) before they're sent: apps get scales below 1
  wrong (VSCode drew itself small, and its clicks were off).
- **A full-screen window with fewer pixels than the screen** (a game set to a lower
  resolution, one that started before the resolution was raised, a film) is sent at its own
  size, and the page enlarges it: enlarged before, it would cost more to encode and send and
  show no more (`frame::own_scale`).
- **Sharp upscaling** (Settings → Streaming, per browser; on by default): a full-screen window that has been video for about
  three seconds and has fewer pixels than the screen (the resolution above, or its own) is
  enlarged with AMD's FSR 1 (`web/packages/client/src/enlarge.js`, in WebGL), until it leaves
  full screen. Other windows are enlarged by the browser, softly: text would look sharpened.
  The browser does it for games too without WebGL 2, or where FSR takes over 4 ms a picture
  (tried as it starts).
- **Lossless** never uses video: every frame is pixel-exact, so games get far fewer frames.
- If the browser decodes video too slowly (over 25 ms a frame, seen in Firefox on some
  systems), a notice says so; Chromium-based browsers decode with the GPU.
- Decoding and drawing happen in a worker (`web/packages/client/src/net-worker.js`) on
  `OffscreenCanvas`es, off the page's main thread.

Measured on a 1080p animation (localhost): before, 14 fps at ~22 MiB/s; now 60 fps at ~1 MiB/s.
Scrolling GNOME Files maximized on a 2× screen over a throttled 60 Mbit/s link with Wi-Fi-like
jitter: 1.5–3.8 MiB/s and congestion flagged before; ~0.5 MiB/s settled, no congestion, after
(~0.25 MiB/s at 1×). Touchpad-style scrolling: 60 fps at 1×; at 2× 40–60 fps (Files' own
drawing at 2560×1512 is then the limit), ~0.3 MiB/s with *Prefer smoothness*.
Busy UI (gtk3-widget-factory with spinners): 1.5 MiB/s → 60 KiB/s. Over a 4 Mbit/s link
with 60 ms latency the same animation runs at ~60 fps within the link.

## Which build

Each build of WebDE knows the commit it was built from and when it was built:
`webde --version` prints `webde 0.1.0 (e5afe79, built 2026-12-17 13:05 UTC)`, with
`+changes` after the commit if files git tracks had uncommitted changes. So do the first
line of each log, the terminal WebDE was started from, crash and bug reports, and
Settings → About (in local time). A session started by another build is marked "older
WebDE version" in the sessions list; its tooltip says which build each runs. The commit
comes from git, or for a Nix build from the flake (`unknown` without either).

In the API it's the build ID, `VERSION-COMMIT-TIME` (the time in hex seconds since 1970):
`build` in `GET /api/sessions` (the server's, and each session's) and `GET /api/config`.
Two builds are the same only if their IDs are.

## Logs

Logs are kept in `$XDG_STATE_HOME/webde/logs` (normally `~/.local/state/webde/logs`;
`WEBDE_LOG_DIR` overrides it), so they survive a crash, a logout and a reboot. Settings →
About → Logs opens them in the browser.

- `server.log`: the server (also printed to its stderr, so a systemd unit's journal has it).
- `session-<id>.log`: a session's compositor, with messages from Xwayland and other helpers
  it starts.
- `session-<id>.apps.log`: what the apps launched in the session print, kept apart from
  WebDE's own messages.
- `crashes/<time>-<who>.txt`: one report per crash: a panic (message, place, thread,
  backtrace), or a session process that ended unexpectedly (its exit code or signal). Each
  report ends with the last lines of the log. The page says when the session it shows
  crashed, with a link to the report.

Each line carries a time (UTC), a level and the part of WebDE it comes from. The level
(`log_level`, `WEBDE_LOG`, `--log-level`, or Settings → System → Log level) is `info` by default; use
`debug` while chasing a problem (applies to new sessions; the server's after a restart).
`RUST_LOG` takes a full filter instead (e.g. `webde::picture=trace,info`). A log is cut at
10 MB (5 MB for apps' output), keeping the previous part as `<name>.1`. Logs of the 10 most
recent sessions are kept, and the 30 most recent crash reports.

When something slows a session down, its log names the cause with the numbers behind it (`slow,
window 3: the GPU is full (…)`): once per slowdown at `info`, every second of it at `debug`.
Settings → Streaming shows the last one. How busy the GPU is comes from its driver
(`gpu_busy_percent`: AMD's has it); without it, the answer says "probably".

Errors in the page (uncaught errors, frames that failed to draw) are logged in `server.log`
as `webde::client`, a few a minute at most. At `debug`, WebDE also logs how many files it
has open every 30 s, and warns at any level when it nears the limit.

**Bug reports:** Settings → About → Logs → Bug report, `GET /api/report`, or `webde
--report` give one text with the build, system (OS, kernel, CPU, memory, GPUs), sessions,
settings, the latest crash reports and the end of each log. It includes paths, app names
and window titles from the logs; read it before sharing.

## Development

Start with [ARCHITECTURE.md](ARCHITECTURE.md) (how the parts fit, where things live) and
[CONVENTIONS.md](CONVENTIONS.md) (the rules for new code, and the checks before calling work
done).

The web client is npm workspaces in `web/`: the client library (`packages/client`), the
default shell (`packages/shell`) and the example shell (`web/examples/minimal-shell`; building
a shell of your own: [SHELLS.md](SHELLS.md)). To work on the shell with hot reload, run a WebDE of
your own on a spare port (not the one you use) and point the dev server at it:

```sh
WEBDE_LISTEN=127.0.0.1:18080 WEBDE_RUNTIME_DIR=/tmp/webde-dev/run \
  WEBDE_CONFIG=/tmp/webde-dev/config.toml cargo run --release
cd web && WEBDE_DEV_TARGET=127.0.0.1:18080 npm run dev
# open the login link WebDE printed with the dev server's address instead
# (http://localhost:5173/login?t=…)
```

The dev server forwards the API, the session sockets and the login pages
(`WEBDE_DEV_TARGET`, default `127.0.0.1:8080`). `WEBDE_SKIP_WEB_BUILD=1 cargo build` skips
rebuilding the client; `cargo build --no-default-features` builds WebDE without it (no npm),
to run with `--shell-dir`. In the browser console, `webde.manager` and `webde.shell` give access
to the sessions and the shell settings.

Checks: `nix develop -c ./tests/all.sh` runs all of them, the build and clippy. Each test
starts a WebDE of its own (own port and folders; a running WebDE isn't touched).
`nix develop -c ./tests/wire.sh` runs those without a browser: the server, what a session does
for apps, and recovering from crashes; `nix develop -c ./tests/browser.sh` uses the
default shell and the example shell in headless Chromium.
[tests/README.md](../tests/README.md) says more. `cargo test` runs the unit
tests, `cd web && npm test` the page's.
The fuzz targets (`fuzz/`, `crates/webde-ticket/fuzz/`) run with cargo-fuzz; with Nix's
stable Rust:
`cd fuzz && RUSTC_BOOTSTRAP=1 cargo fuzz run -s none http`.

## HTTP API (JSON)

**Versions.** The API and the wire protocol below have one version number, `protocol`
(`/api/ping` and each session's `hello` report it; now 1). It goes up only for a change that
breaks something existing: a message, field or endpoint removed, renamed or given another
meaning. Adding one doesn't change it, so a shell ignores what it doesn't know. The client
library (`@webde/client`) checks the version against the server and each session and says
when one is older; shells use the library rather than the protocol directly (see
[SHELLS.md](SHELLS.md)). Not for shells: the login service's calls (`/api/pair`,
`/api/auth/drop`) and the server's own pages (`/login`, `/handoff`).

Every request needs a login cookie (see Logging in), except `GET /api/ping` (`{ok,
protocol}`: is WebDE up, and which protocol version), `GET /login?t=<token>[&to=kiosk]` (use a login link; sets the cookie and goes
to the page), `GET /login?ticket=<ticket>` (the same with a login service's ticket),
`GET|POST /handoff?to=<origin>` (the hand-off between addresses) and the login service's two
calls below. Without one: `401 {error: "login", local, services: [{name, url, instance}],
origins}` (`services`: where to log in; `origins`: addresses to hand off from). A locked
device (or any before there's a password) gets `401 {error: "locked" | "setup"}` for
everything but `me`, `unlock` and `password`. Requests that change something
also need the header `X-WebDE: 1` and a same-origin `Origin`. On a loopback address, only
loopback host names are accepted (against DNS rebinding).

- `GET /api/me`: `{device, local, state (ok|locked|setup), password (none|stored|config),
  retry_at, min_password}`: this browser's login, and whether the request counts as local.
- `POST /api/unlock {password}`; `POST /api/password {new, current?}` (set the first one, or
  change it); `POST /api/active` (the kiosk had input). Wrong passwords answer
  `403 {error, left}` (`{unpaired: true}` the last time) or, on the kiosk, `{retry_at}`.
- `GET /api/devices`: `{devices: [{id, name, kind (local|kiosk|device), browser, created,
  last_seen, current, open}], reachable}`; `POST /api/devices {name}`: a one-time link for
  another device, `{urls, qr (SVG), code, expires, reachable}` (`code`: the same login as a
  pairing code to type); `POST /api/devices/<id> {name}`:
  rename; `POST /api/devices/<id> {lock_after, password}`: its lock time (seconds);
  `DELETE /api/devices/<id>`: log it out (and close its open sessions). Each device also has
  `state`, `lock_after` (0: doesn't lock), `lock_custom` and `active`. Devices
  logged in through a login service also have `user`, `method`, `service` and `expires`;
  the list also has `services: [{id, name, url, paired}]`, `device_links`, `password` and
  `lock_defaults: {device, kiosk}`. A device that connected over Tailscale has
  `tailnet: {user, device}` (from `tailscale whois`; otherwise `null`).
- `GET /api/tailscale`: Tailscale's state, `{state, version, name, addrs, tailnet,
  magic_dns, https, login_url, operator, cert, cert_error, error, served}`. `state` is
  `off` (the `tailscale` setting), `missing` (not installed), `down` (tailscaled isn't
  running), or tailscaled's own: `running`, `needslogin`, `needsmachineauth`, `stopped`,
  `starting`. `cert` is `none`, `getting`, `ok` or `failed` (`cert_error` says why);
  `served`: the names that reach WebDE with Tailscale's certificate; `user`: WebDE's user.
- `POST /api/tailscale/allow`: make WebDE's user tailscaled's operator, through pkexec (waits
  for the password prompt to be answered). `POST /api/tailscale/login`: start `tailscale
  login`; `{url}` is Tailscale's login page (`""` when already logged in).
- `GET /api/vpns`: NetworkManager's VPN connections, `{vpns: [{name, uuid, kind
  (wireguard|vpn), interface, state (activated|activating|deactivating|"")}]}`, or
  `{vpns: null, error}` without NetworkManager; `409` with `network_manager` off.
  `POST /api/vpns/<uuid>/up` and `/down`; `DELETE /api/vpns/<uuid>`;
  `POST /api/vpns/import {name, conf}`: a WireGuard file, `{uuid}`.
- `GET /api/networks`: the machine's networks but loopback, `{networks: [{name, addrs, kind
  (tailscale|wireguard|network|virtual)}], here, listen}`: `here` is the one this request
  came by (by its Host), `listen` that `listen` covers every address.
- `POST /api/login-services`: a pairing code, `{code, instance, expires}`;
  `DELETE /api/login-services/<id>`: unpair it (and log out the browsers it logged in).
- From a login service, no cookie: `POST /api/pair` (a pairing request, made with the code:
  `{key, name, url, mac}`; answers `{instance, mac}`) and `POST /api/auth/drop {token}` (a
  signed message that logs one of its devices out; answers `{dropped}`). The formats are in
  `crates/webde-ticket` (`cargo run -p webde-ticket --example fake_auth` plays a login
  service for testing).

- `GET /api/sessions`: `{sessions: [{id, name, created, state, responding, pid,
  wayland_display, x_display, build, attached, viewers, mobile, apps}], restorable: [{id,
  name, saved, mobile, apps}], build}` (`apps`: names of its running apps; `responding`:
  false while it's stuck; `viewers`: one per open tab, `{device, name, kind, this_device,
  since, addr, tailnet}`, where `this_device` is the asking browser's, `addr` is null from
  the server itself, and `tailnet` is `{user, device, relay}` over Tailscale; `preview_at`:
  when its still was sent, or null; `restorable`: stopped sessions with a saved layout, newest first;
  `server_start`: different each time the server starts);
  `POST /api/sessions {name?, mobile?}`: start one; `POST /api/sessions/<id>/restore`:
  start a stopped one again from its layout (409 while it runs);
  `DELETE /api/sessions/<id>/layout`: forget a saved layout;
  `POST /api/sessions/<id>/close-apps {names}`: close those apps there;
  `POST /api/sessions/<id> {name}`: rename; `DELETE /api/sessions/<id>`: end it.
  `POST /api/sessions/<id>/preview` (a WebP, PNG or JPEG image, at most 256 KB): a still of
  its desktop, from the page showing it (every 30 s, and when it stops showing it); kept
  in memory until the session ends. `GET /api/sessions/<id>/preview`: that still (404
  without one).
  `GET /api/sessions/usage`: `{usage: {<id>: {rss_kb, cpu, processes}}}`, what each
  session's compositor and apps use together (`cpu`: % of the whole machine since the
  last time it was asked, within 30 s; null otherwise). It reads every process, so the
  Sessions list asks for it only while it's open.
- `GET /api/config`: `{path, defaults_file, user, effective, defaults, sources, locked,
  version, build, runtime_dir, logout, kiosk}` (`user`: config.toml; `defaults`: the system's,
  what Reset goes back to; `sources`: per setting name, `builtin`, `defaults`, `env`, `user`
  or `flag`; `locked`: deployment settings the system sets; `logout`: started from the
  login screen, so it can log out). `PATCH /api/config` (a JSON merge patch: only what
  changes, `null` back to the default): change your choices; 409 for a locked setting.
- `GET /api/shell`: `{defaults, user}` (the system's `[shell]`, and shell.json);
  `PUT /api/shell`: save shell.json (only what differs from the defaults). Other shells
  use `/api/shell/<id>` the same way (`[shells.<id>]`, `shell-<id>.json`); an id is small
  letters, digits, `-` and `_`, up to 40, starting with a letter (400 otherwise).
- `GET /api/apps`: installed apps (`id`, `name`, `exec`, `icon`, `comment`,
  `generic_name`, `keywords`, `categories`, `terminal`, `actions`: its own, each `name` and `exec`); `GET /api/icon/<name or app id>`: an icon.
- `GET /api/monitor`: the system monitor's numbers (rates since the last call): the machine
  (CPU, memory, GPU, network, temperatures, each disk with its activity and filesystems),
  WebDE's server, each session (traffic, compositor, apps, `viewers` as above), and every process (`pid`,
  `start`, `name`, `cmd`, `cpu`, `rss_kb`, `io_bps`, `mine`, `session`, `app`, `role`).
- `POST /api/monitor/end` `{pid, start, kill?}`: end a process (SIGTERM; `kill`: SIGKILL).
  Only WebDE's user's, the one started at `start`, and not the server or a session's
  compositor.
- `GET /api/cursor-themes`; `GET /api/cursor/<theme>/<size>/<css name>`: `{png, x, y}`.
- `POST /api/upload` (headers `X-Dir`, `X-Name`, body: the file): save a file from the
  browser's device (an existing name gets a number); `{path}`.
- `POST /api/screenshots` (header `X-Name`, body: the PNG): save a screenshot in
  `session.screenshot_dir`, the same way; `{path}`.
- `POST /api/kiosk/screenshot`: a picture (`image/png`) of the kiosk's screen, taken by
  `grim`. Only for the kiosk's own browser (403 for other devices).
- `GET /api/auth/wait/<version>` (long poll): authentication prompts; `POST /api/auth/<id>
  {response | user | cancel}`.
- `POST /api/host-apps/close {names}`: ask single-instance apps outside WebDE to quit
  (`GET /api/sessions` lists them as `host_apps`; sessions list `app_groups`).
- `POST /api/restart`: restart the server.
- `GET /api/logs`: `{dir, logs: [{name, size, modified}], crashes: [{name, size, modified,
  session?, summary, reason}]}`; `GET /api/logs/<name>`, `GET /api/logs/crashes/<name>`:
  one as plain text (big logs: their end); `GET /api/report`: a bug report (plain text).
- `POST /api/client-log {source, msg, stack?}`: log an error from the page.
- `POST /api/logout`: end the login WebDE is the desktop of (only when started from the
  login screen, `webde-session`).
- WebSocket `/s/<session id>`: the session's desktop protocol (below), proxied to the
  session's socket. `/` connects to the oldest session. The server's own requests to a
  session (closing apps) use its socket's `/.webde-control` WebSocket, which pages can't
  reach.

## Wire protocol (one WebSocket per session)

A page with the desktop connects to `/s/<id>`. A window in a tab of its own has a second
connection, `/s/<id>?window=<n>`, with its own `caps`, `stream`, `output`, `visible` and `net`. It
gets that window and what hangs off it (menus, dialogs), their frames and their requests, and only
it decides about them; the desktop still hears the window's title, icon and end. What isn't about a
window (the tray, notifications, the mixer) goes to the desktop, answers to whoever asked, and
the cursor, the pointer lock, the clipboard, file dialogs and controllers (with their rumble) to
the tab that's used. Only one page plays the sound: the desktop's, or the own tab while no page
has the desktop. Closing the connection
brings the window back to the desktop after 3 s, so a reload doesn't; when the window closes, its
app's next one has 5 s to take the tab.

Each own tab is a second screen to the apps (a Wayland output and X11 monitor named `WEB-2`,
`WEB-3`…, to the right of the desktop's `WEB-1`) with the size and scale its page sends in
`output`; a game that goes full screen there gets that size. While X11
windows have own tabs, the screen of the last one is X11's primary monitor: many games look at
no other.
X11 apps all share one scale, the desktop's. The screen goes 10 s after its tab does.

Browser → session (JSON): `output` (size + scale, `full`: a full-screen window’s size), `position`, `motion` (window id +
window-local coords, raw movement `dx`/`dy`), `leave`, `button` (evdev), `axis`,
`axis_stop`, `pinch` (`scale` since it began, `rotation` since the last one, `end`), `pen`
(the whole state of a pen over a window: coords, `buttons` as in Pointer Events,
`pressure`, `tilt`, `twist`, `ago`: ms before the message), `pen_away`, `key`
(evdev), `active` (the user went to this tab: the keyboard goes to the window it last gave it; a click or key does the same), `own_tab_end` (id: bring the window back from its tab), `focus`, `configure` (size / maximized), `close`, `dismiss_popups`, `ack` (frame
`seq` shown), `pong` (the answer to `ping`, with its `n`), `shown` (once a second while video plays: `drawn` pictures, the screen's `refreshes`, pictures `skipped` (replaced before any refresh) and how many of those had come `bunched` up; only to sessions whose `net` has `slow`), `keyframe` (the video decoder needs one), `caps` (`h264`, `hevc`, `webp`: what the
browser decodes; `shape`: the page applies a window's shape to its video, see the frame region's flags; without it
windows that aren't all solid are never video; `parts`: it follows `video_parts`; sent again, without `hevc`, once HEVC failed to decode), `stream` (this browser's streaming settings), `visible` (the page shows
this session), `spawn`, `set_clipboard`, `audio` (playback on/off; `opus`: the page decodes Opus), `mic_off`, `rel`
(pointer-lock movement), `pointer_lock_lost`, `touch` (down/motion/up/cancel, slot),
`ime_preedit`, `ime_commit`, `text` (from a phone keyboard: committed to a text-input app,
typed as keys otherwise), `drag_start`, `drag_cancel`, `drop_begin`, `drop_end`,
`release_buttons` (the browser lost a release: pointer lock ended, the page lost focus),
`list_apps`, `app_signal` (pid, `kill`), `tray_activate` (id, `primary`/`secondary`/
`context`), `tray_scroll`, `tray_menu`, `tray_menu_event`, `notification_closed`,
`notification_action`, `appearance` (dark, accent, animations, cursor: for the Settings
portal and XCURSOR_*), `file_chooser_done` (id, paths or none, choices, filter),
`app_shortcuts_done` (id, `shortcuts`: `[{id, keys, label}]`, keys "" for none; `null`:
not now), `app_shortcut` (app, id, `pressed`), `app_shortcut_set` (app, id, keys, label),
`app_shortcuts_forget` (app), `send_keys` (id: a window; `codes`: up to 8 evdev codes, pressed in
order then released backwards, with the keyboard lent to that window meanwhile), `fs_list`,
`fs_places`, `fs_mkdir`, `fs_find` (path, query, hidden: names below a folder) (file dialogs), `pad_add` / `pad_remove` / `pad` (a controller:
index, buttons 0..1, axes -1..1), `hidden` (a window can't be seen), `wm` (how the page shows a window, `desk` included (-1: every desktop): kept for the next page, which gets it back as `wm` in `new_toplevel`), `desks` (`s`: the desktops, `count` and `current`; kept for the next page, at most 4 KB), `media` (player, `play_pause`/`play`/`pause`/`next`/`previous`/
`stop`/`seek` + `position` s), `volume` (mixer: `target` `sink`/`source`/`sink_input`/`source_output`,
`id` for app streams, `volume` percent, `mute`). `configure` also carries `fullscreen`, and `tiled` (the screen edges a snapped window
touches: top 1, bottom 2, left 4, right 8).
Browser → session (binary): clipboard image `u8 1 | PNG`; microphone `u8 2 | s16le mono
48 kHz`; dropped file data `u8 3 | u32 file index | bytes`.

Session → browser (JSON): `hello` (`protocol`: the version, see HTTP API; `window`: whose own tab this is; `desktop`: a page has the desktop), `desktop` (`on`: to own tabs, a page took or left the desktop), `new_toplevel` (X11 windows carry `x11` and their
requested `x`/`y`; `own_tab`: the window has a tab of its own), `own_tab` (`id`, `on`: a window moved to a tab of its own or came back; to that tab: it's its window, or isn't any more and the tab is over; coming back, the desktop gets `w`, `h`: its size before it left, and `fullscreen`: whether it's full screen now), `new_popup`, `popup_moved`, `new_override` / `override_moved` (X11 menus
and tooltips, desktop coordinates), `set_position` (an X11 app moved its window), `title`,
`geometry` (window geometry, surface size, input-region box, min/max size), `decorations`,
`video_parts` (from the window's next video frame on, the page draws only these `parts` of it, `[x, y, w, h]` each in device pixels; `null`: all of it; only to pages whose `caps` say `parts`), `destroy`, `cursor`, `activate`, `clipboard`, `clipboard_cleared`, `move_request`,
`resize_request`, `maximize_request`, `minimize_request`, `focused`, `replaced` (another tab
took the session), `pointer_lock`, `wake_lock`, `parent` (a window became another's dialog, or none's), `drag_window` (a window goes with
the app's drag: `drag`, the point in it the pointer holds; also on `new_toplevel`), `modal`, `bell`, `ime` (caret rectangle),
`dnd` (an app drag started/ended), `net` (bandwidth estimate, round-trip times, congestion, and `slow`, the last slowdown or null: `cause`
`gpu`/`cpu`/`encoder`/`network`/`browser`/`screen`/`app`/`webde`, `sure`, `window` (or null), `ago` in seconds; every second), `ping` (`n`: to be answered with `pong` at once, to measure the latency), `fullscreen_request`, `tray` (all items), `tray_menu` (an item's menu tree),
`apps_running`, `new_layer` / `layer_moved` (a layer surface: desktop `x`/`y`, `layer` 0–3, `keyboard`
none/exclusive/on_demand, `namespace`), `work_area` (the desktop minus exclusive zones), `notify` (with `time`, when it came), `notify_close`,
`notifications` (the open ones, oldest first, when a page attaches), `desks` (the desktops as the last page left them, after `hello` and before the windows), `file_chooser` / `file_chooser_close` (an app's
file dialog), `app_shortcuts` (every app's kept shortcuts: app, then id, keys, label,
description, `active` while a running app has bound it; on every change and when a page
attaches), `app_shortcuts_request` / `app_shortcuts_request_close` (an app asking for
shortcuts: id, app, and each shortcut's id, description, `preferred` keys (the XDG shortcuts
spec's form) and `keys` kept from before), `fs_list` / `fs_places` / `fs_mkdir` / `fs_find` (answers, by `req`; `fs_find`: entries with paths relative to the folder, and `complete`), `spawn_exit` (a
launch ended within seconds: `cmd`, `code`, `secs`), `error` (something failed: `msg`, shown to the user), `rumble` (controller, strong/weak 0..1, ms), `pad_error`,
`mixer` (the session's `output` and `input` volume/mute, and the app streams playing (`apps`)
and recording (`recording`): id, name, title, icon, pid, volume, mute, corked), `media` (the players, the one to show
first: status, title, artist, album, cover, length/position, what it can do). `hello` says whether audio and the tray are
available, whether it's a mobile session, and `app_shortcuts_problem`: why apps can't ask for global
shortcuts here (`dbus_off`, `no_bus`, `no_backend`, `no_portal`: xdg-desktop-portal isn't installed), or null
(Settings → Keyboard shortcuts warns); toplevels carry their `parent`, and `fullscreen`/`maximized` if the app asked
before it was shown.

Session → browser (binary):
- frame region: `u8 7 | u32 id | u32 seq | u32 bufW | u32 bufH | u8 codec | u8 flags | u16 0 |
  u32 x | u32 y | u32 w | u32 h | data` (device pixels). Codecs: 1 PNG, 2 WebP, 3 JPEG
  (premultiplied RGBA images), 4 H.264, 5 HEVC (Annex B with the parameter sets before each keyframe, whole window, limited-range BT.601 colours and marked so; a
  window's video changes codec only at a keyframe). Flags: 1 = keyframe,
  2 = more regions of this frame follow (the browser acknowledges a frame at its last
  region), 4 = not a region of the picture but of the window's shape: a PNG or WebP that's as
  opaque as the window is see-through there. Those of one frame come before its video, which
  has no transparency: they're erased from that video frame and those after it (canvas:
  `destination-out`), until a frame brings others. One with no data: the window is all solid.
- cursor image: `u8 2 | u32 w | u32 h | i32 hotspotX | i32 hotspotY | RGBA`
- clipboard image: `u8 3 | PNG`
- audio: `u8 4 | s16le stereo 48 kHz` (10 ms chunks), or, when the page said it decodes
  Opus and its settings ask for it, `u8 8 | u8 flags | Opus packet` (one per 10 ms; flags:
  1 = the first packet of a new stream, for a new decoder). After sound stops, 100 ms of
  silence is still encoded, then nothing until sound comes back.
- window icon: `u8 5 | u32 id | u8 mimeLen | mime | data` (SVG or PNG; no mime: no icon any more)
- drag icon: `u8 6 | u32 w | u32 h | i32 -offsetX | i32 -offsetY | RGBA` (0×0: none)

## Known limitations

- macOS and the browser keep some shortcuts: Cmd+Q, Cmd+Tab, Cmd+Space, and Cmd+W/T/N
  outside full screen (Chromium-based browsers hand over more in full screen).
- Moving an app to another session restarts it: Wayland and X11 apps can't migrate
  between compositors while running.

- Without VAAPI encoding (usually NVIDIA), GPU buffers are read back to the CPU for every
  frame sent and composited there before encoding. Games run, but a 4K window costs more
  CPU than it should. Tested on AMD only; Intel should work the same way.
- Explicit sync isn't tested on NVIDIA's driver (no hardware here); readback still goes
  through GBM/EGL, which NVIDIA supports on recent drivers.
- The microphone is sent uncompressed (48 kHz mono PCM, ~770 kbit/s while it's on); app
  sound is compressed (Opus). Apps that use PipeWire directly and *record* audio get the sink's monitor
  instead of the microphone (PipeWire has one target variable for both); PulseAudio apps
  are fine.
- Drag and drop doesn't cross between X11 and Wayland apps (smithay's X window manager
  has no XDND bridge), and browser drops only reach Wayland apps. Nothing can be dragged
  out of WebDE into the browser's machine.
- IME: the app's surrounding text isn't given to the browser's input method, so
  reconversion and context-aware suggestions don't work.
- X11 apps:
  - Those that know nothing of scales come out small on a screen with one (Wine, xterm):
    see [X11 apps and the screen's scale](#x11-apps-and-the-screens-scale).
  - An open X11 menu isn't closed by clicking a web element or a Wayland window (X only
    sees clicks on X windows).
  - X11 screen capture sees only X11 windows.
  - A keyboard grab gives the keyboard to windows that place themselves (launchers like
    rofi or dmenu, menus), also while a Wayland window has it, until they let go or the
    user goes to another window. An ordinary window has the keyboard only while it's in
    front, and WebDE's own shortcuts always work, whatever an app grabs.
  - X picks the window for pointer input from its own stacking order, so the X11 window
    under the pointer is raised in X (not on screen) as the pointer enters it.
  - There's no `_NET_WM_PING` hang detection.
- Clipboard: only text and PNG cross to/from the browser; primary selection (middle-click)
  stays between host apps.
- Popup grabs are simplified (outside clicks are detected by the browser).
- GTK3 ignores the toplevel size hint, so some GTK3 apps open larger than the viewport.
- Terminal apps from the app menu (`Terminal=true`) are started in `foot`.
- Tray: old XEmbed tray icons (X11 apps that embed a window in the tray) aren't shown.
- Pointer lock: the browser grants it only after a click in the window, and Esc always
  releases it; the game gets the pointer back on the next click.
- A session shows in one tab at a time (no shared viewing).
- **Security**: binds to localhost and checks the WebSocket `Origin`, but anyone who
  can reach the port can run commands as you. Don't expose it without auth + TLS.
