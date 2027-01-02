<!-- covers: docs/guide/options.md -->

# Every option of the server

You can change nearly all of these in [Settings](overview.md). This page is for those who'd rather write them into a file, or set
them when WebDE starts.

## Three ways to set one

Here, each of them limits WebDE to 30 frames a second.

**In the file** `~/.config/webde/config.toml`. Settings writes to the same one. A dot in a name separates the table from the
setting:

```toml
[stream]
max_fps = 30
```

**As a variable:** capital letters, with two underscores in place of each dot.

```sh
WEBDE__STREAM__MAX_FPS=30 webde
```

**When you start WebDE:**

```sh
webde --set stream.max_fps=30
```

This works for every name on this page. Many have a shorter form too, which is in the tables. On NixOS, use
[`services.webde.settings`](../server/nixos.md#choose-settings-for-webde).

To see what's in effect, run `webde --print-config`.

<details>
<summary>Which one wins?</summary>

Each of these wins over the ones above it:

1. what's built in
2. the system's defaults: a file named by `--defaults`, then variables
3. `config.toml`, and so what you choose in Settings
4. options when you start WebDE

For a few that the login depends on, the system's defaults always win: `listen`, `tls`, `tls_cert`, `tls_key`, `password_file`,
`password_hash` and `shell_dir`. The same goes for `networks`.

</details>

<details>
<summary>What if I make a mistake in the file?</summary>

While WebDE runs, it goes on with the last settings it could read. The log says what's wrong. But it won't start with a file that
it can't read. A name that doesn't exist is ignored, with a warning.

</details>

<details>
<summary>I have a file from an older version</summary>

WebDE converts it once, and keeps the original as `config.toml.bak`.

</details>

## Server and network

| Name | At first | What it does |
|---|---|---|
| **Listen address**<br>`listen`<br>`--listen`, `WEBDE_LISTEN` | `127.0.0.1:8080` | The address and port. Counts after a restart. |
| **Serve WebDE on**<br>`networks`<br>`--networks`, `WEBDE_NETWORKS` | none | The networks that can reach WebDE, such as `tailscale0`. `*` means all. |
| **HTTPS**<br>`tls`<br>`--tls`, `WEBDE_TLS` | `true` | Encrypts the connection. |
| **Certificate**<br>`tls_cert`, `tls_key`<br>`--tls-cert`, `--tls-key` | WebDE's own | The files of your own certificate. |
| **Manage VPNs**<br>`network_manager`<br>`--network-manager` | `true` | Lets Settings show and change the server's VPNs. |
| **Use Tailscale**<br>`tailscale`<br>`--tailscale` | `true` | Uses Tailscale if it's installed. |
| **Allowed tailnet users**<br>`tailnet_users`<br>`--tailnet-users` | everyone | Who may open WebDE over Tailscale, such as `name@github`. |
| `shell_dir`<br>`--shell-dir` | built in | The folder of [another shell](../build/shell.md). |
| `--runtime-dir` | the system's | Where WebDE keeps files that it only needs while it runs. |
| `--config` | `~/.config/webde/config.toml` | Another file for your settings. |
| `--defaults` | none | A file with the system's defaults. |
| `--set` | | Sets any option by its name. |

## Logging in

| Name | At first | What it does |
|---|---|---|
| `password_file`<br>`--password-file` | none | A file that contains the password. The variable `WEBDE_PASSWORD` can hold the password itself. |
| `password_hash`<br>`--password-hash` | none | The password in a form that can't be read back. `webde --hash-password` makes it. |
| **Lock new devices after**<br>`lock_after_days` | `14` | Days without use until a device asks for the password. |
| **Lock the kiosk after**<br>`kiosk_lock_minutes` | `10` | The same for the server's own screen, in minutes. |
| **Login links for other devices**<br>`device_links`<br>`--device-links` | `true` | Lets you add devices with a link. |
| **Login service session length**<br>`ticket_hours` | `12` | Hours that a login through a login service lasts, up to 720. |

## Sessions and apps

| Name | At first | What it does |
|---|---|---|
| **Apps to start**<br>`apps` | none | Apps that open in each new session, such as `["foot"]`. Or write them after `webde`. |
| **Restore sessions**<br>`session.restore` | `ask` | After a crash or shutdown: `ask`, `always` or `never`. |
| **Single-instance apps**<br>`session.single_instance_apps`<br>`--single-instance-apps` | a built-in list | Apps that can only run once. WebDE offers to close them on the server's desktop first. |
| **Dropped files folder**<br>`session.drop_dir`<br>`--drop-dir` | `~/Downloads/WebDE` | Where files go that you drop into apps. |
| **Screenshots folder**<br>`session.screenshot_dir` | `Screenshots` in your pictures | Where screenshots go. |
| **X11 apps**<br>`session.xwayland`<br>`--xwayland` | `true` | Lets older apps run. |
| **Sharp X11 apps**<br>`session.sharp_x11` | `true` | Older apps are sharp, but some are small. |
| **Sound in sessions**<br>`session.audio`<br>`--audio` | `true` | Gives each session speakers and a microphone. |
| **Camera in sessions**<br>`session.camera`<br>`--camera` | `true` | Gives apps a camera that shows yours. |
| **GPU acceleration**<br>`session.gpu`<br>`--gpu` | `true` | Uses the graphics card. |
| **GPU device**<br>`session.render_node`<br>`--render-node` | the first one | Which graphics card, such as `/dev/dri/renderD129`. |
| **Session D-Bus**<br>`session.dbus`<br>`--dbus` | `true` | Keeps the apps of each session apart, so that they open in the right one. |
| **Shared D-Bus services**<br>`session.dbus_forward` | the keyring | What sessions share with the rest of the system. |
| **Verify window updates**<br>`session.check_damage`<br>`--check-damage` | `false` | For finding mistakes in the picture. Slow. |
| **Keyboard layout for apps**<br>`keyboard.layout`, `keyboard.variant`, `keyboard.options`<br>`--xkb-layout`, `--xkb-variant`, `--xkb-options` | the system's | Such as `de`, with `nodeadkeys`. |

## Picture and sound quality

These are what new browsers start with. Each one can choose its own under **Settings → Streaming**, and that wins.

| Name | At first | What it does |
|---|---|---|
| **Quality**<br>`stream.quality`<br>`--quality` | `auto` | `auto`, `best`, `high`, `balanced` or `low`. |
| **Games and full screen**<br>`stream.games_quality`<br>`--games-quality` | `same` | The same choices for games and videos, or `same`. |
| **Resolution**<br>`stream.resolution` | `1.0` | The part of your screen's resolution that's sent, from `0.25`. |
| **Sharp upscaling**<br>`stream.sharp_upscaling` | `true` | Makes games with fewer pixels crisper. |
| **Maximum frame rate**<br>`stream.max_fps`<br>`--max-fps` | `60` | Pictures a second. |
| **Bandwidth limit**<br>`stream.max_kbps`<br>`--max-kbps` | `0` | In kbit/s. `0` means none. |
| **Motion**<br>`stream.prefer` | `balanced` | `smoothness`, `sharpness` or `balanced`. |
| **Video encoder**<br>`stream.video`<br>`--video` | `auto` | The graphics card (`vaapi`, `vulkan`), the processor (`x264`), or `off`. |
| **Video codec**<br>`stream.codec`<br>`--codec` | `auto` | `h264`, `hevc`, or `auto`, which uses HEVC for games and videos. |
| **Window resizing**<br>`stream.resize`<br>`--resize` | `auto` | When apps redraw: `live`, in a `pause`, or on `release` of the button. |
| **Sound quality**<br>`stream.sound`<br>`--sound` | `high` | `high`, `standard`, `low` or `uncompressed`. |
| **Command (⌘) key**<br>`browser.command_key` | `auto` | What it does in apps: `ctrl` or `super`. `auto` is Ctrl on a Mac. |
| **Play sound**<br>`browser.sound` | `true` | Plays sound in the browser. |
| **Echo cancellation**, **Noise suppression**, **Automatic gain**<br>`browser.echo_cancellation`, `browser.noise_suppression`, `browser.auto_gain` | `true` | How your microphone is cleaned up. |

## Assistants

| Name | At first | What it does |
|---|---|---|
| **Let assistants use WebDE**<br>`assistants.enabled` | `false` | Lets those you've added in. |
| **Pause while you work**<br>`assistants.wait_secs` | `5` | Seconds that one waits after you click or type, up to 60. |
| **Remove unused assistants after**<br>`assistants.expire_days` | `90` | Days, up to 365. |
| **Instructions**<br>`assistants.instructions` | none | What each one is told first. |
| **Preferred apps**<br>`assistants.apps.browser`, `.email`, `.files`, `.editor`, `.terminal`, `.music`, `.video`, `.pictures` | none | The app for each purpose, such as `firefox`. |
| **Chat program**<br>`assistants.chat` | none | The command of the program that answers in the chat. |
| **Chat folder**<br>`assistants.chat_folder` | your documents | The folder it works in. |

## The server's own screen

| Name | At first | What it does |
|---|---|---|
| `kiosk.mouse.speed`, `kiosk.touchpad.speed` | `0` | The speed of the pointer, from `-1` to `1`. |
| `kiosk.mouse.accel_profile`, `kiosk.touchpad.accel_profile` | `adaptive` | Faster movements go further. `flat` turns that off. |
| `kiosk.mouse.natural_scroll`, `kiosk.touchpad.natural_scroll` | mouse `false`, touchpad `true` | The page follows your fingers. |
| `kiosk.mouse.scroll_factor`, `kiosk.touchpad.scroll_factor` | `1.0` | The speed of scrolling. |
| `kiosk.mouse.left_handed`, `kiosk.touchpad.left_handed` | `false` | Swaps the buttons. |
| `kiosk.touchpad.tap` | `true` | A tap is a click. |
| `kiosk.touchpad.disable_while_typing` | `true` | Ignores the touchpad while you type. |
| `kiosk.keyboard.layout`, `kiosk.keyboard.variant`, `kiosk.keyboard.options` | the system's | The layout in WebDE itself. Apps use `keyboard.layout`. |
| `kiosk.keyboard.repeat_delay`, `kiosk.keyboard.repeat_rate` | `400`, `30` | When a held key starts to repeat, in milliseconds, and how often a second. |
| `kiosk.browser` | the first one found | The browser that shows WebDE. Counts at the next login. |
| `kiosk.headless` | `false` | Starts WebDE at login without showing it there. |

Screens and shortcuts have an entry each:

```toml
[[kiosk.outputs]]
name = "HDMI-A-1"
mode = "1920x1080@60Hz"
scale = 1.0
adaptive_sync = false
enabled = true

[[kiosk.shortcuts]]
keys = "Ctrl+Alt+BackSpace"
action = "logout"   # or "screen_off", or "command" with command = "…"
```

## Logs

| Name | At first | What it does |
|---|---|---|
| **Log level**<br>`log_level`<br>`--log-level`, `WEBDE_LOG` | `info` | `error`, `warn`, `info`, `debug` or `trace`, from little to a lot. |
| `WEBDE_LOG_DIR` | `~/.local/state/webde/logs` | Where the logs go. It's only a variable. |

## Commands

These do one thing and then end.

| Command | What it does |
|---|---|
| `webde --login-link` | Makes a link that logs you in once. With `--device "My phone"`, it's for another device. |
| `webde --pair` | Makes a code that connects a login service. |
| `webde --menuconfig` | Opens the settings in the terminal. |
| `webde --set-password` | Sets a new password. |
| `webde --hash-password` | Turns a password into a form for `password_hash`. |
| `webde --print-config` | Shows the settings in effect. |
| `webde --report` | Makes a [bug report](../help/report.md). |
| `webde --man` | Shows the manual page. |
| `webde --licences` | Lists the libraries in WebDE and their licences. |
| `webde --help`, `webde --version` | Explains all options, or shows the version. |

## The desktop's settings

Colours, bars and shortcuts are in another file, `~/.config/webde/shell.json`. Settings is the better place to change them. Their
defaults can come from the system, under `[shell]` in the defaults file.

For developers: [the options in detail](../../docs/guide/options.md).
