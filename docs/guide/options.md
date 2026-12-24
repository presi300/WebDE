# Options

Every setting of the server and its sessions: where settings come from, then each with its launch
option, environment variable, name in `config.toml` and default, by topic. The NixOS module's
options are in [Installing WebDE](install.md#options-of-the-nixos-module).

## Where settings come from

Settings come in layers; each one wins over those before it:

1. **Built in**: the defaults in the tables below.
2. **System defaults**: a defaults file (`--defaults FILE` or `WEBDE_DEFAULTS`; on NixOS,
   `services.webde.settings`), then environment variables.
3. **Your choices**: `$XDG_CONFIG_HOME/webde/config.toml` (`--config FILE`), which holds only what
   you changed. Settings writes it: the settings kept on the server, saved together with the Save
   bar (Reset takes a setting out of it). It can also be edited by hand.
4. **The command line**, for that run only.

The defaults file and config.toml use the same names (the "Setting" column, `.` being a TOML table:
`stream.max_fps` is `max_fps` under `[stream]`). Besides the named variables and options in the
tables, any setting can be given by its name: `WEBDE__STREAM__MAX_FPS=30` (`__` between the parts;
parts in capitals are lowercased) or `--set stream.max_fps=30` (repeatable). Their values are TOML
(`30`, `true`, `["foot", "kitty"]`), else text. Unknown names are warned about and ignored (`--set`
refuses them).

`webde --print-config` prints the settings in effect; `webde --help` lists every option
(`webde -h` in short), and the manual page, `man webde`, has them all with examples and the files WebDE uses.

### Settings fixed by the system

Deployment settings (`listen`, `tls`, `tls_cert`, `tls_key`, `password_file`, `password_hash`,
`shell_dir`) set by the system (defaults file or environment) can't be changed in config.toml or
Settings: the login session and services rely on them. Settings marks them, and settings the command
line sets, and disables them.

### The shell's settings and each browser's

The shell's settings (theme, bars, desktop: what `shell.json` holds, see [The desktop](desktop.md))
take system defaults the same way, under `[shell]` in the defaults file or as `WEBDE__SHELL__…`
variables (`WEBDE__SHELL__THEME__mode=light`: a part with small letters keeps its case, as the
shell's names are camelCase), but not from the command line. Other shells (see
[SHELLS.md](../SHELLS.md)) have a table each, by their id: `[shells.<id>]`, or
`WEBDE__SHELLS__<ID>__…`. `[browser]` holds defaults for what each browser keeps for itself (sound,
the microphone's processing, the Mac Command key); `stream.resolution` too.

### When a change applies

Settings apply to sessions started afterwards (`listen` after a restart). The streaming and
`[browser]` settings are defaults: each browser can choose its own (Settings → Sound, Displays &
input and Streaming), which apply at once and win over them. The defaults themselves are at
the end of those sections, under Defaults.

### Older config files

An older config.toml that held every setting is converted once on start: it keeps only what differs
from the built-in defaults, and the original is kept as `config.toml.bak` (`shell.json`'s as
`shell.json.bak`).

## Server and network

| Launch option | Environment | Setting | Default, and what it does |
|---|---|---|---|
| `--listen ADDR:PORT` | `WEBDE_LISTEN` (or `WEBDE_ADDR`) | `listen` | `127.0.0.1:8080` |
| `--networks NAMES` | `WEBDE_NETWORKS` (comma-separated, `none` for none) | `networks` | none (network interfaces served too, at `listen`'s port, by name: `tailscale0`, `wg0`, or `*` for every network. Followed as they come and go: a VPN that starts later, or restarts, is served within 3 s, and a change applies without a restart. Each address gets a socket of its own, so a network not chosen can't reach WebDE. Set by the system, it can't be changed in Settings) |
| `--tls[=BOOL]` | `WEBDE_TLS` | `tls` | `true` (HTTPS on the same port, see [HTTPS](other-devices.md#https)) |
| `--tls-cert FILE`, `--tls-key FILE` | `WEBDE_TLS_CERT`, `WEBDE_TLS_KEY` | `tls_cert`, `tls_key` | a self-signed certificate |
| `--network-manager[=BOOL]` | `WEBDE_NETWORK_MANAGER` | `network_manager` | `true` (Settings → Remote access lists and changes the server's VPN connections through NetworkManager. `false`: WebDE never runs `nmcli`) |
| `--tailscale[=BOOL]` | `WEBDE_TAILSCALE` | `tailscale` | `true` (use Tailscale where it's installed: see [Tailscale](vpn.md#tailscale). `false`: WebDE never runs `tailscale`) |
| `--tailnet-users LOGINS` | `WEBDE_TAILNET_USERS` (comma-separated, `none` for anyone) | `tailnet_users` | anyone (browsers coming over Tailscale get in only as one of these tailnet users, `name@github`: see [Tailscale](vpn.md#letting-in-only-some-tailnet-users)) |
| `--shell-dir DIR` | `WEBDE_SHELL_DIR` | `shell_dir` | the built-in shell (serve a shell's build output from this folder instead; read at start; see [SHELLS.md](../SHELLS.md)) |
| `--runtime-dir DIR` | `WEBDE_RUNTIME_DIR` | | `$XDG_RUNTIME_DIR/webde` |

## Config files

| Launch option | Environment | Setting | Default, and what it does |
|---|---|---|---|
| `--config FILE` | `WEBDE_CONFIG` | | `$XDG_CONFIG_HOME/webde/config.toml` |
| `--defaults FILE` | `WEBDE_DEFAULTS` | | none (the system defaults file) |
| `--set NAME=VALUE` | `WEBDE__NAME__PARTS` | any | |

## Logging in

| Launch option | Environment | Setting | Default, and what it does |
|---|---|---|---|
| `--password-file FILE` | `WEBDE_PASSWORD_FILE` | `password_file` | none (the WebDE password, see [The password](logging-in.md#the-password); `WEBDE_PASSWORD` also works) |
| `--password-hash HASH` | `WEBDE_PASSWORD_HASH` | `password_hash` | none (an Argon2id hash: `webde --hash-password`) |
| | | `lock_after_days` | `14` (a paired device unused this long locks; each device can have its own) |
| | | `kiosk_lock_minutes` | `10` (the kiosk locks after this long without input) |
| `--device-links[=BOOL]` | `WEBDE_DEVICE_LINKS` | `device_links` | `true` (one-time links for other devices; off: they log in through a login service) |
| | | `ticket_hours` | `12` (how long a login through a login service lasts, 1–720) |

## AI assistants

| Launch option | Environment | Setting | Default, and what it does |
|---|---|---|---|
| | | `assistants.enabled` | `false` (AI assistants added in Settings may use WebDE, over MCP) |
| | | `assistants.wait_secs` | `5` (how long an assistant waits after you clicked or typed in its session, 0–60) |
| | | `assistants.expire_days` | `90` (an assistant's key ends after this long unused, 1–365) |
| | | `assistants.instructions` | `""` (what every assistant is told before anything you ask) |
| | | `assistants.apps.browser`, `.email`, `.files`, `.editor`, `.terminal`, `.music`, `.video`, `.pictures` | `""` (the app assistants use for that kind, by its id, such as `firefox`: its desktop file's name without `.desktop`; empty: they choose) |
| | | `assistants.chat` | `""` (the command of the agent program that answers in [the chat](assistants.md#chat-with-one-in-webde), such as `gemini --acp`; empty: no chat. Needs `assistants.enabled`) |
| | | `assistants.chat_folder` | your Documents folder, or your home folder without one (where that program starts) |

## Sessions and apps

| Launch option | Environment | Setting | Default, and what it does |
|---|---|---|---|
| `APP...` (positional) | | `apps = [...]` | none; apps started in each new session |
| | | `session.restore` | `ask` (a session that crashed, or was stopped by a shutdown, can be started again with its apps and windows: `ask` offers it, `always` does it by itself, `never` saves nothing; see [Windows come back](sessions.md#windows-come-back-after-a-crash-or-a-shutdown)) |
| `--single-instance-apps NAMES` | `WEBDE_SINGLE_INSTANCE_APPS` (comma-separated, `none` for none) | `session.single_instance_apps` | browsers, Electron apps and Steam (`webde --print-config` lists them): apps the page offers to close on the server's desktop first, as their windows would open there (NixOS: `services.webde.singleInstanceApps`) |
| `--drop-dir DIR` | `WEBDE_DROP_DIR` | `session.drop_dir` | `~/Downloads/WebDE` |
| | | `session.screenshot_dir` | `Screenshots` in your Pictures folder (as `~/.config/user-dirs.dirs` has it, else `~/Pictures`); made with the first one saved |
| `--dbus[=BOOL]` | `WEBDE_DBUS` | `session.dbus` | `true` (a private D-Bus bus per session) |
| | | `session.dbus_forward` | the keyring: `org.freedesktop.secrets`, `org.freedesktop.impl.portal.Secret`, `org.kde.kwalletd5`, `org.kde.kwalletd6` |
| `--xwayland[=BOOL]` | `WEBDE_XWAYLAND` | `session.xwayland` | `true` |
| | | `session.sharp_x11` | `true` (X11 apps draw at the screen's scale; off: at 1×, enlarged, in new sessions. See [X11 apps and the screen's scale](../reference/x11.md#the-screens-scale)) |
| `--audio[=BOOL]` | `WEBDE_AUDIO` | `session.audio` | `true` |
| `--camera[=BOOL]` | `WEBDE_CAMERA` | `session.camera` | `true` ([a camera for apps](meetings.md#the-camera) that shows a browser's; needs PipeWire) |
| `--gpu[=BOOL]` | `WEBDE_GPU` (`WEBDE_NO_GPU=1` = false) | `session.gpu` | `true` |
| `--render-node PATH` | `WEBDE_RENDER_NODE` | `session.render_node` | first `/dev/dri/renderD*` |
| `--check-damage` | `WEBDE_CHECK_DAMAGE` | `session.check_damage` | off |

## Keyboard

| Launch option | Environment | Setting | Default, and what it does |
|---|---|---|---|
| `--xkb-layout`, `--xkb-variant`, `--xkb-options` | `WEBDE_XKB_LAYOUT`, `_VARIANT`, `_OPTIONS` | `keyboard.*` | libxkbcommon's (`XKB_DEFAULT_*`) |

## Streaming

What they do in detail: [Streaming](../reference/streaming.md).

| Launch option | Environment | Setting | Default, and what it does |
|---|---|---|---|
| `--quality auto\|best\|high\|balanced\|low` | `WEBDE_QUALITY` | `stream.quality` | `auto` ([the levels](../reference/streaming.md#quality); the old `lossless` reads as `best`) |
| `--games-quality same\|auto\|best\|high\|balanced\|low` | `WEBDE_GAMES_QUALITY` | `stream.games_quality` | `same` (the quality of games, videos and full-screen windows) |
| `--video auto\|vaapi\|x264\|off` | `WEBDE_VIDEO` | `stream.video` | `auto` |
| `--codec auto\|h264\|hevc` | `WEBDE_CODEC` | `stream.codec` | `auto` (HEVC for games, videos and full-screen windows, H.264 for the rest; `hevc`: HEVC for every window. HEVC only where the GPU encodes it and the browser decodes it, else H.264; see [HEVC or H.264](../reference/streaming.md#hevc-or-h264)) |
| `--max-fps N` | `WEBDE_MAX_FPS` | `stream.max_fps` | `60` |
| `--max-kbps N` (0 = none) | `WEBDE_MAX_KBPS` | `stream.max_kbps` | `0` |
| | | `stream.prefer` | `balanced` (Motion in Settings: what matters more while things move, `smoothness` or `sharpness`; see [Motion](../reference/streaming.md#motion)) |
| `--resize auto\|live\|pause\|release` | `WEBDE_RESIZE` | `stream.resize` | `auto` (when a window being resized is told its new size; see [Window resizing](../reference/streaming.md#window-resizing)) |
| `--sound high\|standard\|low\|uncompressed` | `WEBDE_SOUND` | `stream.sound` | `high` (how the session's sound is sent: Opus at 160, 96 or 48 kbit/s, or uncompressed PCM; the microphone follows, at 64, 40 or 24; see [Sound](../reference/sound.md#sent-to-the-browser)) |
| | | `stream.resolution` | `1.0` (the share of the screen's pixels windows are sent at, 0.25–1; the old words `device` and `standard` still read as 1 and 0.5) |
| | | `stream.sharp_upscaling` | `true` (full-screen games and videos with fewer pixels than the screen are enlarged with FSR 1; see [Sharp upscaling](../reference/streaming.md#sharp-upscaling)) |

## Defaults for each browser

| Launch option | Environment | Setting | Default, and what it does |
|---|---|---|---|
| | | `browser.command_key` | `auto` (what a Mac's Command key sends: `ctrl`, `super`, or `auto`: Ctrl on a Mac) |
| | | `browser.sound` | `true` (play the session's sound) |
| | | `browser.echo_cancellation`, `browser.noise_suppression`, `browser.auto_gain` | `true` (the browser's processing of the microphone) |

## The kiosk

For [WebDE on the server's own screen](install.md#the-kiosk-webde-on-the-servers-own-screen). They
apply at once.

| Launch option | Environment | Setting | Default, and what it does |
|---|---|---|---|
| | | `kiosk.mouse.accel_profile`, `kiosk.touchpad.accel_profile` | `adaptive` (faster movements go further), or `flat` |
| | | `kiosk.mouse.speed`, `kiosk.touchpad.speed` | `0` (from -1 to 1) |
| | | `kiosk.mouse.natural_scroll`, `kiosk.touchpad.natural_scroll` | `false` for the mouse, `true` for the touchpad (what's on screen follows the fingers) |
| | | `kiosk.mouse.left_handed`, `kiosk.touchpad.left_handed` | `false` (swaps the left and right buttons) |
| | | `kiosk.mouse.scroll_factor`, `kiosk.touchpad.scroll_factor` | `1.0` (how far it scrolls) |
| | | `kiosk.touchpad.tap` | `true` (a tap clicks) |
| | | `kiosk.touchpad.disable_while_typing` | `true` |
| | | `kiosk.keyboard.layout`, `.variant`, `.options` | `""` (for typing into WebDE itself; apps go by `keyboard.*`) |
| | | `kiosk.keyboard.repeat_delay`, `kiosk.keyboard.repeat_rate` | `400` ms, `30` a second |
| | | `[[kiosk.outputs]]` | none; one for each screen that shouldn't use the mode it prefers: `name` (`HDMI-A-1`), `mode` (`1920x1080@60Hz`), `scale`, `adaptive_sync`, `enabled` |
| | | `[[kiosk.shortcuts]]` | Ctrl+Alt+BackSpace logs out; each has `keys` (as sway writes them), `action` (`logout`, `screen_off` or `command`) and `command` |
| | `WEBDE_KIOSK_BROWSER` | | the first Chromium-based browser found (the program that shows it) |
| | `WEBDE_HEADLESS` | | `1`: the login screen's session runs WebDE without showing it |

## Logs

| Launch option | Environment | Setting | Default, and what it does |
|---|---|---|---|
| `--log-level error\|warn\|info\|debug\|trace` | `WEBDE_LOG` (`RUST_LOG` overrides it with a full filter) | `log_level` | `info` |
| | `WEBDE_LOG_DIR` | | `$XDG_STATE_HOME/webde/logs` |

## Commands

These do one thing and exit.

| Launch option | Environment | Setting | Default, and what it does |
|---|---|---|---|
| `--login-link [--device NAME]` | | | prints a one-time login link (see [Logging in](logging-in.md)); with `--device`, a pairing code too |
| `--pair` | | | prints a code to pair a login service with (see [Login services](logging-in.md#login-services)) |
| `--set-password` | | | sets the WebDE password (asks for it) |
| `--hash-password` | | | prints a hash for `password_hash` (asks for the password) |
| `--print-config` | | | prints the settings in effect, as config.toml |
| `--man` | | | prints the manual page; the packages install it. From a build of your own: `webde --man \| man -l -` |
| `--licences` | | | prints the libraries built into WebDE, and their licences |
| `--report` | | | prints a bug report (see [Bug reports](logs.md#bug-reports)) |
