# Options

This page lists every setting of the server and its sessions by topic, with its launch option,
environment variable, name in `config.toml` and default. It also explains where settings come from.
For the options of the NixOS module, see [WebDE on NixOS](nixos.md#options-of-the-nixos-module).

## Where settings come from

Settings come from four places. Each one takes priority over those before it:

1. **Built-in defaults,** listed in the tables below.
2. **System defaults:** a defaults file (`--defaults FILE` or `WEBDE_DEFAULTS`, or
   `services.webde.settings` on NixOS), followed by environment variables.
3. **Your choices:** `$XDG_CONFIG_HOME/webde/config.toml` (or `--config FILE`), which only contains
   what you changed. Settings writes this file when you click **Save**, and **Reset** removes a
   setting from it. You can also edit it by hand.
4. **The command line,** for that run only.

In the tables, the "Setting" column shows up to three names for each setting: its name in the defaults
file and `config.toml`, its launch option (starting with `--`) and its environment variable (starting
with `WEBDE_`). In the first one, a dot stands for a TOML table: `stream.max_fps` is `max_fps` under
`[stream]`.

You can also set any setting by its name, in addition to the options and variables in the tables:

- As an environment variable: `WEBDE__STREAM__MAX_FPS=30`. Put `__` between the parts. Parts in
  capitals are converted to lower case.
- On the command line: `--set stream.max_fps=30`. You can repeat this option.

These values are read as TOML (`30`, `true`, `["foot", "kitty"]`), or as text if they aren't valid
TOML. WebDE warns about unknown names and ignores them, except with `--set`, which rejects them.

To see the settings in effect, run `webde --print-config`. For a list of the options, run `webde
--help`, or `webde -h` for a short version. The manual page, `man webde`, also has examples and the
files that WebDE uses.

### Settings fixed by the system

The login session and services rely on the deployment settings: `listen`, `tls`, `tls_cert`,
`tls_key`, `password_file`, `password_hash` and `shell_dir`. If the system sets them, in the
defaults file or the environment, you can't change them in `config.toml` or Settings. Settings marks
and disables them, as it does with settings from the command line.

### The shell's settings and each browser's

- **The desktop's settings,** such as the theme and bars, are stored in `shell.json` (see [The
  desktop](desktop.md)). System defaults for them go under `[shell]` in the defaults file, or in
  `WEBDE__SHELL__…` variables, such as `WEBDE__SHELL__THEME__mode=light`. Parts with small letters
  keep their case, because these names are in camelCase. They can't be set on the command line.
- **Other shells** (see [SHELLS.md](../SHELLS.md)) each have a table named after their ID:
  `[shells.<id>]`, or `WEBDE__SHELLS__<ID>__…`.
- **Each browser's settings** (sound, microphone processing and the Mac Command key) get their
  defaults from `[browser]`. `stream.resolution` works the same way.

### When a change applies

Settings apply to sessions that you start afterwards. `listen` applies after WebDE restarts.

The streaming and `[browser]` settings are only defaults. Each browser can choose its own under
Streaming, Sound, and Displays & input in Settings. Those choices apply immediately and take
priority. To change the defaults themselves, go to the end of the same sections.

### Older config files

Older versions of WebDE saved every setting in `config.toml`. WebDE converts such a file once, when
it starts, so that it only contains what differs from the built-in defaults. The original is kept as
`config.toml.bak`. The same applies to `shell.json` (`shell.json.bak`).

If `config.toml` has a mistake in it while WebDE runs, WebDE keeps using the last settings that it
could read, and the server's log says what's wrong. It doesn't start with such a file.

## Server and network

| Setting | Default | What it does |
|---|---|---|
| `listen`<br>`--listen ADDR:PORT`<br>`WEBDE_LISTEN` (or `WEBDE_ADDR`) | `127.0.0.1:8080` | The address and port that WebDE uses. |
| `networks`<br>`--networks NAMES`<br>`WEBDE_NETWORKS` (comma-separated, or `none`) | none | More network interfaces to serve, on `listen`'s port: names such as `tailscale0` and `wg0`, or `*` for every network. See [Networks](#networks). |
| `tls`<br>`--tls[=BOOL]`<br>`WEBDE_TLS` | `true` | Serves HTTPS on the same port. See [HTTPS](other-devices.md#https). |
| `tls_cert`, `tls_key`<br>`--tls-cert FILE`, `--tls-key FILE`<br>`WEBDE_TLS_CERT`, `WEBDE_TLS_KEY` | a self-signed certificate | Your own certificate and its key. |
| `network_manager`<br>`--network-manager[=BOOL]`<br>`WEBDE_NETWORK_MANAGER` | `true` | Lets Settings → Remote access list and change the server's VPN connections, using NetworkManager. If `false`, WebDE never runs `nmcli`. |
| `tailscale`<br>`--tailscale[=BOOL]`<br>`WEBDE_TAILSCALE` | `true` | Uses [Tailscale](vpn.md#tailscale) if it's installed. If `false`, WebDE never runs `tailscale`. |
| `tailnet_users`<br>`--tailnet-users LOGINS`<br>`WEBDE_TAILNET_USERS` (comma-separated, or `none` for anyone) | anyone | The only tailnet users, such as `name@github`, who can connect over Tailscale. See [Letting in only some tailnet users](vpn.md#letting-in-only-some-tailnet-users). |
| `shell_dir`<br>`--shell-dir DIR`<br>`WEBDE_SHELL_DIR` | the built-in shell | Serves a shell's build output from this folder instead. Read when WebDE starts. See [SHELLS.md](../SHELLS.md). |
| `--runtime-dir DIR`<br>`WEBDE_RUNTIME_DIR` | `$XDG_RUNTIME_DIR/webde` | The folder for sockets and other files that are only needed while WebDE runs. |

### Networks

WebDE follows the interfaces in `networks` as they come and go. A VPN that starts later, or
restarts, is served within 3 seconds. Changes apply without a restart. Each address has its own
socket, so WebDE can't be reached from a network that you haven't chosen. If the system sets
`networks`, you can't change it in Settings.

## Config files

| Setting | Default | What it does |
|---|---|---|
| `--config FILE`<br>`WEBDE_CONFIG` | `$XDG_CONFIG_HOME/webde/config.toml` | The file with your own settings. |
| `--defaults FILE`<br>`WEBDE_DEFAULTS` | none | The file with the system defaults. |
| `--set NAME=VALUE`<br>`WEBDE__NAME__PARTS` |  | Sets any setting by its name. |

## Logging in

| Setting | Default | What it does |
|---|---|---|
| `password_file`<br>`--password-file FILE`<br>`WEBDE_PASSWORD_FILE` | none | A file that contains the [WebDE password](logging-in.md#the-password). `WEBDE_PASSWORD` can contain the password itself. |
| `password_hash`<br>`--password-hash HASH`<br>`WEBDE_PASSWORD_HASH` | none | An Argon2id hash of the password, from `webde --hash-password`. |
| `lock_after_days` | `14` | How long a paired device can go unused before it locks. You can change this for each device. |
| `kiosk_lock_minutes` | `10` | How long the kiosk can go without input before it locks. |
| `device_links`<br>`--device-links[=BOOL]`<br>`WEBDE_DEVICE_LINKS` | `true` | Allows one-time links for other devices. If `false`, they can only log in through a login service. |
| `ticket_hours` | `12` | How many hours a login through a login service lasts, from 1 to 720. |

## AI assistants

| Setting | Default | What it does |
|---|---|---|
| `assistants.enabled` | `false` | Lets [AI assistants](assistants.md) that you add in Settings use WebDE, over MCP. |
| `assistants.wait_secs` | `5` | How many seconds an assistant waits after you click or type in its session, from 0 to 60. |
| `assistants.expire_days` | `90` | How many days an assistant can go unused before its key expires, from 1 to 365. |
| `assistants.instructions` | `""` | What every assistant is told before you ask it anything. |
| `assistants.apps.browser`, `.email`, `.files`, `.editor`, `.terminal`, `.music`, `.video`, `.pictures` | `""` | The app that assistants use for each purpose, by its ID, such as `firefox`. The ID is the name of its desktop file without `.desktop`. If empty, assistants choose. |
| `assistants.chat` | `""` | The command of the agent program that answers in [the chat](assistants.md#chat-with-one-in-webde), such as `gemini --acp`. If empty, there's no chat. Requires `assistants.enabled`. |
| `assistants.chat_folder` | your Documents folder, or your home folder if there's none | The folder that the agent program starts in. |

## Sessions and apps

| Setting | Default | What it does |
|---|---|---|
| `apps = [...]`<br>`APP...` (without an option name) | none | Apps to start in each new session. |
| `session.restore` | `ask` | Whether to restore the apps and windows of a session that crashed or was shut down: `ask` offers it, `always` does it automatically, and `never` saves nothing. See [Windows come back](sessions.md#windows-come-back-after-a-crash-or-a-shutdown). |
| `session.single_instance_apps`<br>`--single-instance-apps NAMES`<br>`WEBDE_SINGLE_INSTANCE_APPS` (comma-separated, or `none`) | browsers, Electron apps and Steam | Apps that open their windows on the server's desktop if they're already running there. WebDE offers to close them there first. `webde --print-config` shows the full list. On NixOS, use `services.webde.singleInstanceApps`. |
| `session.drop_dir`<br>`--drop-dir DIR`<br>`WEBDE_DROP_DIR` | `~/Downloads/WebDE` | The folder for files that you drop or paste into apps from your device. |
| `session.screenshot_dir` | `Screenshots` in your Pictures folder | The folder for screenshots, created when you save the first one. The Pictures folder is taken from `~/.config/user-dirs.dirs`, or is `~/Pictures`. |
| `session.dbus`<br>`--dbus[=BOOL]`<br>`WEBDE_DBUS` | `true` | Gives each session its own D-Bus bus. |
| `session.dbus_forward` | the keyring | Services that sessions use from your user's own D-Bus bus, because they must only run once. The default is `org.freedesktop.secrets`, `org.freedesktop.impl.portal.Secret`, `org.kde.kwalletd5` and `org.kde.kwalletd6`. |
| `session.xwayland`<br>`--xwayland[=BOOL]`<br>`WEBDE_XWAYLAND` | `true` | Supports X11 apps, using Xwayland. |
| `session.sharp_x11` | `true` | X11 apps draw at the screen's scale. If `false`, they draw at 1× and are enlarged. Applies to new sessions. See [X11 apps and the screen's scale](../reference/x11.md#the-screens-scale). |
| `session.audio`<br>`--audio[=BOOL]`<br>`WEBDE_AUDIO` | `true` | Gives each session its own speakers and microphone. |
| `session.camera`<br>`--camera[=BOOL]`<br>`WEBDE_CAMERA` | `true` | Gives apps [a camera](meetings.md#the-camera) that shows the one of a browser. Requires PipeWire. |
| `session.gpu`<br>`--gpu[=BOOL]`<br>`WEBDE_GPU` (`WEBDE_NO_GPU=1` means `false`) | `true` | Lets sessions use the GPU. |
| `session.render_node`<br>`--render-node PATH`<br>`WEBDE_RENDER_NODE` | the first `/dev/dri/renderD*` | The GPU to use. |
| `session.check_damage`<br>`--check-damage`<br>`WEBDE_CHECK_DAMAGE` | `false` | Checks each partial update of a window against a full copy. For troubleshooting. |

## Keyboard

| Setting | Default | What it does |
|---|---|---|
| `keyboard.layout`, `keyboard.variant`, `keyboard.options`<br>`--xkb-layout`, `--xkb-variant`, `--xkb-options`<br>`WEBDE_XKB_LAYOUT`, `WEBDE_XKB_VARIANT`, `WEBDE_XKB_OPTIONS` | from libxkbcommon (`XKB_DEFAULT_*`) | The keyboard layout for apps. |

## Streaming

For details, see [Streaming](../reference/streaming.md).

| Setting | Default | What it does |
|---|---|---|
| `stream.quality`<br>`--quality auto\|best\|high\|balanced\|low`<br>`WEBDE_QUALITY` | `auto` | The picture [quality](../reference/streaming.md#quality). The older value `lossless` means `best`. |
| `stream.games_quality`<br>`--games-quality same\|auto\|best\|high\|balanced\|low`<br>`WEBDE_GAMES_QUALITY` | `same` | The quality of games, videos and full-screen windows. |
| `stream.video`<br>`--video auto\|vaapi\|vulkan\|x264\|off`<br>`WEBDE_VIDEO` | `auto` | The video encoder: the GPU (`vaapi` or `vulkan`), the processor (`x264`) or none. `auto` uses the first of these that works. Settings → Streaming shows the one in use while video plays. |
| `stream.codec`<br>`--codec auto\|h264\|hevc`<br>`WEBDE_CODEC` | `auto` | The video codec. `auto` uses HEVC for games, videos and full-screen windows, and H.264 for the rest. `hevc` uses HEVC for every window. If the GPU can't encode HEVC or the browser can't decode it, H.264 is used. See [HEVC or H.264](../reference/streaming.md#hevc-or-h264). |
| `stream.max_fps`<br>`--max-fps N`<br>`WEBDE_MAX_FPS` | `60` | The maximum frame rate. |
| `stream.max_kbps`<br>`--max-kbps N`<br>`WEBDE_MAX_KBPS` | `0` | The bandwidth limit in kbit/s. Set to 0 for no limit. |
| `stream.prefer` | `balanced` | What matters more while things move: `smoothness`, `sharpness` or `balanced`. Settings calls this [Motion](../reference/streaming.md#motion). |
| `stream.resize`<br>`--resize auto\|live\|pause\|release`<br>`WEBDE_RESIZE` | `auto` | When an app is told its window's new size while you resize it. See [Window resizing](../reference/streaming.md#window-resizing). |
| `stream.sound`<br>`--sound high\|standard\|low\|uncompressed`<br>`WEBDE_SOUND` | `high` | The sound quality: Opus at 160, 96 or 48 kbit/s, or uncompressed PCM. The microphone uses 64, 40 or 24 kbit/s accordingly. See [Sound](../reference/sound.md#sent-to-the-browser). |
| `stream.resolution` | `1.0` | The resolution that windows are sent at, as a share of the screen's, from 0.25 to 1. The older values `device` and `standard` mean 1 and 0.5. |
| `stream.sharp_upscaling` | `true` | Uses FSR 1 to enlarge full-screen games and videos that have a lower resolution than the screen. See [Sharp upscaling](../reference/streaming.md#sharp-upscaling). |

## Defaults for each browser

| Setting | Default | What it does |
|---|---|---|
| `browser.command_key` | `auto` | What the Command key on a Mac sends: `ctrl` or `super`. `auto` means Ctrl on a Mac. |
| `browser.sound` | `true` | Plays the session's sound. |
| `browser.echo_cancellation`, `browser.noise_suppression`, `browser.auto_gain` | `true` | How the browser processes the microphone. |

## The kiosk

These settings are for [WebDE on the server's own
screen](install.md#the-kiosk-webde-on-the-servers-own-screen). They apply immediately, unless the
table says otherwise.

| Setting | Default | What it does |
|---|---|---|
| `kiosk.mouse.accel_profile`, `kiosk.touchpad.accel_profile` | `adaptive` | With `adaptive`, the pointer moves further when you move the device faster. `flat` turns this off. |
| `kiosk.mouse.speed`, `kiosk.touchpad.speed` | `0` | The pointer speed, from -1 to 1. |
| `kiosk.mouse.natural_scroll`, `kiosk.touchpad.natural_scroll` | `false` for the mouse, `true` for the touchpad | Content moves in the same direction as your fingers. |
| `kiosk.mouse.left_handed`, `kiosk.touchpad.left_handed` | `false` | Swaps the left and right buttons. |
| `kiosk.mouse.scroll_factor`, `kiosk.touchpad.scroll_factor` | `1.0` | The scroll speed. |
| `kiosk.touchpad.tap` | `true` | Tapping the touchpad clicks. |
| `kiosk.touchpad.disable_while_typing` | `true` | Ignores the touchpad while you type. |
| `kiosk.keyboard.layout`, `.variant`, `.options` | `""` | The keyboard layout for typing in WebDE itself. Apps use `keyboard.*`. |
| `kiosk.keyboard.repeat_delay`, `kiosk.keyboard.repeat_rate` | `400`, `30` | How many milliseconds a key is held before it repeats, and how many times a second it then repeats. |
| `[[kiosk.outputs]]` | none | One entry for each screen that shouldn't use its preferred mode: `name` (`HDMI-A-1`), `mode` (`1920x1080@60Hz`), `scale`, `adaptive_sync` and `enabled`. |
| `[[kiosk.shortcuts]]` | Ctrl+Alt+BackSpace logs out | One entry for each shortcut: `keys` (in sway's format), `action` (`logout`, `screen_off` or `command`) and `command`. |
| `kiosk.browser`<br>`WEBDE_KIOSK_BROWSER` | the first Chromium-based browser found | The browser that shows the kiosk, by its program's name. Applies at the next login. |
| `kiosk.headless`<br>`WEBDE_HEADLESS` (`1` means `true`) | `false` | Runs the login screen's session without showing WebDE. Applies at the next login. |

## Logs

| Setting | Default | What it does |
|---|---|---|
| `log_level`<br>`--log-level error\|warn\|info\|debug\|trace`<br>`WEBDE_LOG` | `info` | How detailed the [logs](logs.md) are. `RUST_LOG` replaces this with a full filter. |
| `WEBDE_LOG_DIR` | `$XDG_STATE_HOME/webde/logs` | The folder for the logs. |

## Commands

Each of these does one thing and then exits.

| Command | What it does |
|---|---|
| `webde --login-link` | Prints a one-time login link for a browser on the server. With `--device NAME`, prints a link and a pairing code for another device. See [Logging in](logging-in.md). |
| `webde --pair` | Prints a code for pairing a login service. See [Login services](logging-in.md#login-services). |
| `webde --menuconfig` | Opens [the setup menu](install.md#the-setup-menu) in the terminal, for these settings and for how WebDE starts. |
| `webde --set-password` | Asks for a new WebDE password and sets it. |
| `webde --hash-password` | Asks for a password and prints its hash, for `password_hash`. |
| `webde --print-config` | Prints the settings in effect, in the format of `config.toml`. |
| `webde --man` | Prints the manual page, which the packages install. To read it from your own build, run `webde --man \| man -l -`. |
| `webde --licences` | Prints the libraries included in WebDE, and their licences. |
| `webde --report` | Prints a [bug report](logs.md#bug-reports). |
