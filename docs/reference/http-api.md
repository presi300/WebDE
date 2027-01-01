# HTTP API

The server's JSON API under `/api/`: versions, what a request needs, and every endpoint by topic.
The session's WebSocket has [a page of its own](wire-protocol.md). Shells use the client library
(`@webde/client`) rather than the API directly: see [SHELLS.md](../SHELLS.md).

## Versions

The API and the [wire protocol](wire-protocol.md) have one version number, `protocol` (`/api/ping`
and each session's `hello` report it; now 1). It goes up only for a change that breaks something
existing: a message, field or endpoint removed, renamed or given another meaning. Adding one doesn't
change it, so a shell ignores what it doesn't know. The client library (`@webde/client`) checks the
version against the server and each session and says when one is older; shells use the library
rather than the protocol directly (see [SHELLS.md](../SHELLS.md)). Not for shells: the login
service's calls (`/api/pair`, `/api/auth/drop`) and the server's own pages (`/login`, `/handoff`).

## What a request needs

- **A login cookie** (see [Logging in](../guide/logging-in.md)), but for the
  [requests without a login](#without-a-login). `GET /api/me` and `GET /api/sessions` answer with a
  new one (`Set-Cookie`) when it's over a day old; the old one works for an hour after the new one
  is first used, and later logs the device out.
- **For a request that changes something, and all of `/api/auth/`:** the header `X-WebDE: 1` and a
  same-origin `Origin` (otherwise `403 {error: "forbidden"}`).
- **On a loopback address:** a loopback host name (against DNS rebinding).

| Answer | When |
|---|---|
| `401 {error: "login", local, services: [{name, url, instance}], origins}` | no login. `services`: where to log in; `origins`: addresses to hand off from |
| `401 {error: "locked" \| "setup"}` | a locked device, or any before there's a password: for everything but `me`, `unlock` and `password`; a locked one may also ask for `login-screen`, and for that screen's picture from `wallpaper` or its shader (with its pictures) from `shaders/<file>` |

## Without a login

| Request | What it does |
|---|---|
| `GET /api/ping` | `{ok, protocol}`: is WebDE up, and which protocol version |
| `GET /login?t=<token>[&to=kiosk]` | use a login link: sets the cookie and goes to the page |
| `GET /login?ticket=<ticket>` | the same with a login service's ticket |
| `GET\|POST /handoff?to=<origin>` | the hand-off between addresses |
| `POST /api/pair` | from a login service: a pairing request, made with the code: `{key, name, url, mac}`; answers `{instance, mac}` |
| `POST /api/auth/drop {token}` | from a login service: a signed message that logs one of its devices out; answers `{dropped}` |

The formats of a login service's messages are in `crates/webde-ticket`
(`cargo run -p webde-ticket --example fake_auth` plays a login service for testing).

## This browser's login

| Request | What it does |
|---|---|
| `GET /api/me` | `{device, local, state, password, retry_at, min_password}`: this browser's login, and whether the request counts as local. `state`: `ok`, `locked`, `setup`; `password`: `none`, `stored`, `config` |
| `POST /api/unlock {password}` | unlock this device (503 when the server can't read its password) |
| `POST /api/password {new, current?}` | set the first password, or change it |
| `POST /api/active` | the kiosk had input |
| `POST /api/logout` | end the login WebDE is the desktop of (only when started from the login screen, `webde-session`) |

Wrong passwords answer `403 {error, left}` (`{unpaired: true}` the last time) or, on the kiosk,
`{retry_at}`.

## Devices and login services

| Request | What it does |
|---|---|
| `GET /api/devices` | the logged-in browsers (below) |
| `POST /api/devices {name}` | a one-time link for another device: `{urls, qr, code, expires, reachable}`. `qr`: an SVG; `code`: the same login as a pairing code to type |
| `POST /api/devices/<id> {name}` | rename it |
| `POST /api/devices/<id> {lock_after, password}` | its lock time (seconds) |
| `DELETE /api/devices/<id>` | log it out (and close its open sessions) |
| `POST /api/login-services` | a pairing code for a login service: `{code, instance, expires}` |
| `DELETE /api/login-services/<id>` | unpair it (and log out the browsers it logged in) |

`GET /api/devices` answers `{devices, reachable, services, device_links, password, lock_defaults}`:

- `devices`: each
  `{id, name, kind, browser, created, last_seen, current, open, state, lock_after, lock_custom, active, tailnet}`.
  `kind`: `local`, `kiosk`, `device`; `lock_after`: 0 doesn't lock; `tailnet`: `{user, device}`
  (from `tailscale whois`) if it connected over Tailscale, otherwise `null`. Those logged in through
  a login service also have `user`, `method`, `service` and `expires`.
- `services`: `[{id, name, url, paired}]`.
- `lock_defaults`: `{device, kiosk}`.

## AI assistants

| Request | What it does |
|---|---|
| `GET /api/assistants` | the assistants that may use WebDE: `{assistants, addresses, password}` |
| `POST /api/assistants {name, password}` | add one: `{id, name, key, addresses}`. `key`: what it logs in with, only said here. A wrong password answers as for `unlock` |
| `POST /api/assistants/<id> {name?, user_sessions?}` | rename it; whether it may ask to use the user's own sessions |
| `DELETE /api/assistants/<id>` | remove it: its key opens nothing any more |
| `GET /api/assistants/programs` | the agent programs [the chat](../guide/assistants.md#chat-with-one-in-webde) knows that are on the server: `{found: [{name, command, login, installed}], missing: [{name, needs}], install, terminal}` |
| `GET /api/assistants/programs/offers` | those that can be installed: `{offers: [{id, name, version, by, license, license_url, size, npm, problem, installed, elsewhere}]}`. Loads the registry's list over the network (at most every 5 minutes); 502 if that fails |
| `POST /api/assistants/programs {id, version, password}` | begin installing one, or updating it; `version`: the one that was offered. 403 with a wrong password or before one is set; 409 `{error}` if there's another version by now, or another is being installed |
| `DELETE /api/assistants/programs/<id>` | remove one that WebDE installed, or stop installing it; 404 if there's neither |

- `assistants`: each `{id, name, created, used, expires, working, user_sessions}`, the times in
  seconds since 1970. `expires`: when its key ends if it isn't used again; `working`: it asked for
  something within the last minute.
- `addresses`: where it connects, `{here, there}`: on this machine, and a list for other devices.
- `password`: as in `GET /api/me` (without one, none can be added).
- `programs`: `login`: the command that logs in to it, for a terminal, or `null`; `installed`: `{id,
  version}` if WebDE installed it. `missing`: it's there, but not `needs`, the program that speaks for it.
- `terminal`: as in `GET /api/apps`.
- `install`: the installation that runs, or the last one that did, `{id, name, command, step, done, size,
  ended, error}`, or `null`. `step`: `download`, `unpack`, `npm`, `wait` (for the chat to finish with the
  version before); `done` and `size` in bytes, `size` `null` if it isn't known.
- `offers`: `size`: the download's in bytes, or `null`; `npm`: it comes from there; `problem`: why it can't
  be installed on this server; `installed`: the version WebDE installed; `elsewhere`: it's on the server,
  but not from WebDE.

They connect to `/mcp`, which isn't part of this API: the
[Model Context Protocol](https://modelcontextprotocol.io) over HTTP, versions 2026-07-28 and
2025-03-26 to 2025-11-25. Each request is a `POST` with `Authorization: Bearer <key>`, and gets one
JSON answer. The key is good for nothing else, and a login cookie doesn't open `/mcp`. It answers
404 while `assistants.enabled` is off, 401 without a key, 403 to a website or over plain HTTP from
another device.

## Sessions

| Request | What it does |
|---|---|
| `GET /api/sessions` | the sessions (below) |
| `POST /api/sessions {name?, mobile?}` | start one |
| `POST /api/sessions/<id> {name}` | rename it |
| `DELETE /api/sessions/<id>` | end it |
| `POST /api/sessions/<id>/restore` | start a stopped one again from its layout (409 while it runs) |
| `DELETE /api/sessions/<id>/layout` | forget a saved layout |
| `POST /api/sessions/<id>/close-apps {names}` | close those apps there |
| `POST /api/sessions/<id>/preview` | a still of its desktop (a WebP, PNG or JPEG image, at most 256 KB), from the page showing it: every 30 s, and when it stops showing it. Kept in memory until the session ends |
| `GET /api/sessions/<id>/preview` | that still (404 without one) |
| `GET /api/sessions/usage` | `{usage: {<id>: {rss_kb, cpu, processes}}}`: what each session's compositor and apps use together. `cpu`: % of the whole machine since the last time it was asked, within 30 s; null otherwise. It reads every process, so the Sessions list asks for it only while it's open |
| `GET /api/downloads/<id>` | files an app copied or drags, by the `id` the session gave the page ([`clipboard`, `dnd_files`](wire-protocol.md#pointer-text-and-clipboard)): one as it is, several or a folder as a zip. Works once, for ten minutes (404 after) |
| `POST /api/shared-devices/<id>/use {session, microphone, speakers, camera}` | use another device's [microphone, speakers and camera](sound.md#from-another-device) in a session, each true or false; none: stop using it. 409 when it isn't shared (any more) or another session uses it, 404 without the session |
| `POST /api/host-apps/close {names}` | ask single-instance apps outside WebDE to quit (`GET /api/sessions` lists them as `host_apps`) |

`GET /api/sessions` answers
`{sessions, restorable, build, host_apps, single_instance_apps, shared_devices, server_start, chat}`:

- `sessions`: each
  `{id, name, created, state, responding, pid, start, wayland_display, x_display, build, attached, viewers, mobile, apps, app_groups, preview_at, assistant_name}`:
  - `apps`: names of its running apps
  - `responding`: false while it's stuck
  - `start`: when its process started, in the kernel's ticks since boot (0 in a session from an older
    version)
  - `viewers`: one per open tab, `{device, name, kind, this_device, since, addr, tailnet}`.
    `this_device`: it's the asking browser's; `addr`: null from the server itself; `tailnet`:
    `{user, device, relay}` over Tailscale
  - `preview_at`: when its still was sent, or null
  - `assistant_name`: the AI assistant whose own session it is, or null
- `restorable`: stopped sessions with a saved layout, newest first:
  `{id, name, saved, mobile, apps}`.
- `build`: the server's [build ID](../guide/logs.md#which-build).
- `shared_devices`: devices sharing their microphone, speakers or camera now:
  `{id, name, this_device, microphone, speakers, camera, used_by}`. `used_by`: the session using it,
  `{id, name}`, or null.
- `server_start`: different each time the server starts.
- `chat`: whether [the chat](wire-protocol.md#the-chat) is on.
- `shell_saved`: `saved` of `GET /api/shell`, for a page to hear that another one changed the
  desktop's settings.

The session's desktop is the WebSocket `/s/<session id>`, proxied to the session's socket: see
[Wire protocol](wire-protocol.md). The WebSocket `/share` is for a device that shares its microphone,
speakers or camera: see [its messages](wire-protocol.md#a-device-that-shares-its-own). `/chat` is for
[the chat with an assistant](wire-protocol.md#the-chat), 404 while it's off. `/` connects to the oldest session. The server's own requests to
a session use its socket's `/.webde-control` WebSocket (closing apps) and `/.webde-ask` (what an AI
assistant asks for), which pages can't reach.

## Settings

| Request | What it does |
|---|---|
| `GET /api/config` | the server's settings (below) |
| `PATCH /api/config` | change your choices: a JSON merge patch (only what changes, `null` back to the default); 409 for a locked setting |
| `GET /api/shell` | `{defaults, user, saved}`: the system's `[shell]`, and shell.json. `saved`: different after each change to shell.json |
| `PATCH /api/shell` | change shell.json, which only has what differs from the defaults: a JSON merge patch, so what another page changed meanwhile stays. Answers `{user, saved}`, all of it as it is now |
| `PUT /api/shell` | replace all of shell.json |
| `GET /api/login-screen` | how the login screen looks, also for a locked device: of the default shell's settings (the system's and shell.json together) `login`, and of `theme` the wallpaper (unless `login` has one), colours (with the scheme), font and clock format, and an animated one's speed (`wallpapers`, with only that one, unnamed). Only what's set, without the shell's built-in defaults |
| `GET\|PATCH\|PUT /api/shell/<id>` | the same for another shell (`[shells.<id>]`, `shell-<id>.json`). An id is small letters, digits, `-` and `_`, up to 40, starting with a letter (400 otherwise) |
| `GET /api/kiosk` | the kiosk: `{available, outputs, inputs, settings}`. `available`: it runs (otherwise without `outputs` and `inputs`); `outputs`: its screens, with their `modes`; `settings`: config.toml's `[kiosk]` |
| `PUT /api/kiosk` | save all of the kiosk's settings (an object like `settings` above), and apply them |
| `POST /api/restart` | restart the server |

`GET /api/config` answers
`{path, defaults_file, user, effective, defaults, sources, locked, version, build, runtime_dir, logout, kiosk}`:

- `user`: config.toml; `defaults`: the system's, what Reset goes back to
- `sources`: per setting name, `builtin`, `defaults`, `env`, `user` or `flag`
- `locked`: deployment settings the system sets
- `logout`: started from the login screen, so it can log out

## Networks and VPNs

| Request | What it does |
|---|---|
| `GET /api/networks` | the machine's networks but loopback: `{networks: [{name, addrs, kind}], here, listen, certificate}`. `kind`: `tailscale`, `wireguard`, `network`, `virtual`; `here`: the one this request came by (by its Host); `listen`: whether `listen` covers every address; `certificate`: what this browser knows the server by: `tailscale`, `own` (`tls_cert`), `self-signed`, `proxy` (a proxy's), `none` (plain HTTP), or `local` (it's on the server) |
| `GET /api/tailscale` | Tailscale's state (below) |
| `POST /api/tailscale/allow` | make WebDE's user tailscaled's operator, through pkexec (waits for the password prompt to be answered) |
| `POST /api/tailscale/login` | start `tailscale login`; `{url}` is Tailscale's login page (`""` when already logged in) |
| `GET /api/vpns` | NetworkManager's VPN connections: `{vpns: [{name, uuid, kind, interface, state}]}`, or `{vpns: null, error}` without NetworkManager; `409` with `network_manager` off. `kind`: `wireguard`, `vpn`; `state`: `activated`, `activating`, `deactivating`, `""` |
| `POST /api/vpns/<uuid>/up`, `…/down` | connect it, disconnect it |
| `DELETE /api/vpns/<uuid>` | remove it |
| `POST /api/vpns/import {name, conf}` | import a WireGuard file: `{uuid}` |

`GET /api/tailscale` answers
`{state, version, name, addrs, tailnet, magic_dns, https, login_url, operator, cert, cert_error, error, served, user}`:

- `state`: `off` (the `tailscale` setting), `missing` (not installed), `down` (tailscaled isn't
  running), or tailscaled's own: `running`, `needslogin`, `needsmachineauth`, `stopped`, `starting`
- `cert`: `none`, `getting`, `ok` or `failed` (`cert_error` says why)
- `served`: the names that reach WebDE with Tailscale's certificate
- `user`: WebDE's user

## Apps, icons, cursors and wallpapers

| Request | What it does |
|---|---|
| `GET /api/apps` | installed apps: `id`, `name`, `exec`, `icon`, `comment`, `generic_name`, `keywords`, `categories`, `terminal`, `actions` (its own, each `name` and `exec`). Next to the list, `terminal`: what goes before a command to run it in a terminal, as the `exec` of an app with `terminal` needs, or `null` if there's none |
| `GET /api/icon/<name or app id>?theme=<icon theme>&size=<pixels>` | an icon, from that theme if it has one (left out: from the usual ones). With `size`, how big it's shown, a bigger picture comes as a WebP of 96 or 192 pixels; an SVG comes as it is |
| `GET /api/icon-themes` | the icon themes |
| `GET /api/fonts` | the families of the fonts installed on the server |
| `GET /api/cursor-themes` | the cursor themes |
| `GET /api/cursor/<theme>/<size>/<css name>` | one cursor: `{png, x, y}` |
| `GET /api/wallpapers` | the wallpapers installed on the server: `name`, `path` |
| `GET /api/wallpaper?path=<path>&size=<pixels>` | a picture on the server, its longest side `size` at most (64 to 3840, the default): the file itself when it's SVG or AVIF, or when a JPEG of that size wouldn't be much smaller, otherwise a JPEG. The server keeps the last ones it made. 404 for anything that isn't a picture |

## Shaders

The user's own animated wallpapers, as files in `~/.local/share/webde/shaders/` (`$XDG_DATA_HOME`):
`.glsl`, `.frag`, `.fs` or `.h`, 256 KB each at most, and pictures (`.png`, `.jpg`, `.jpeg`, `.webp`). The
server only keeps them; the browser draws them. `<file>` is a path under that folder.

| Request | What it does |
|---|---|
| `GET /api/shaders` | those there are, also one folder down: `name`, `file`. Not files that are only parts of others |
| `POST /api/shaders` | `{name, code, parts, pictures}`: a new one: `{file}`. It's named after it, with a number if there is one. `parts` (optional): its other files, `{file: code}`, as seen from it; `pictures: true`: some follow. With either it gets a folder of its own |
| `GET /api/shaders/<file>` | `{code, parts, pictures}`: with the files it takes in (`#include`, `#iChannel0`), and where its pictures are; 404 when there's none |
| `GET /api/shaders/<picture>` | the picture; a JPEG instead when it's big |
| `PUT /api/shaders/<file>` | `{code, parts}`: change one that's there, and the `parts` given (400 otherwise) |
| `PUT /api/shaders/<picture>` | the body is the picture; its folder has to be there |

## Files and screenshots

| Request | What it does |
|---|---|
| `POST /api/upload` | save a file from the browser's device (headers `X-Dir`, `X-Name`; body: the file). An existing name gets a number; `{path}` |
| `POST /api/screenshots` | save a screenshot in `session.screenshot_dir`, the same way (header `X-Name`; body: the PNG); `{path}` |
| `POST /api/kiosk/screenshot` | a picture (`image/png`) of the kiosk's screen, taken by `grim`. Only for the kiosk's own browser (403 for other devices) |

## System monitor

| Request | What it does |
|---|---|
| `GET /api/monitor` | its numbers (rates since the last call; below) |
| `POST /api/monitor/end {pid, start, kill?}` | end a process (SIGTERM; `kill`: SIGKILL). Only WebDE's user's, the one started at `start`, and not the server or a session's compositor |

`GET /api/monitor` has the machine (CPU, memory, GPU, network, temperatures, each disk with its
activity and filesystems), WebDE's server, each session (traffic, compositor, apps, `viewers` as in
[Sessions](#sessions)), and every process (`pid`, `start`, `name`, `cmd`, `cpu`, `rss_kb`, `io_bps`,
`mine`, `session`, `app`, `role`).

## Password prompts

| Request | What it does |
|---|---|
| `GET /api/auth/wait/<version>` | [authentication prompts](polkit.md) (a long poll) |
| `POST /api/auth/<id> {response \| user \| cancel}` | answer one |

## Logs

| Request | What it does |
|---|---|
| `GET /api/logs` | `{dir, logs: [{name, size, modified}], crashes: [{name, size, modified, session?, summary, reason}]}` |
| `GET /api/logs/<name>`, `GET /api/logs/crashes/<name>` | one as plain text (big logs: their end) |
| `GET /api/report` | a [bug report](../guide/logs.md#bug-reports) (plain text) |
| `GET /api/licences` | the libraries built into WebDE, and their licences (plain text), as `webde --licences` prints |
| `POST /api/client-log {source, msg, stack?}` | log an error from the page |
