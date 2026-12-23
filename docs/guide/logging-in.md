# Logging in

One-time links and pairing codes, the password that unlocks a device, login services, and what
protects all of it.

## One-time links and pairing codes

Every browser logs in once, with a **one-time link**, and then stays logged in (a cookie, kept for a
year after its last use). The page itself loads without a login; everything it does (the sessions,
the API) needs one.

- **On the server:** `webde --login-link` prints a link; open it in a browser here. When WebDE is
  started from a terminal, it prints one too.
- **Other devices:** on a device that's logged in, Settings → Devices & sign-in → Add a device gives
  a link, its QR code, and a **pairing code** (`K7QM-4XPA-9TZC`); open the link on the new device,
  or type the code on its login page ("Have a pairing code?"). Or on the server:
  `webde --login-link --device "Phone"` prints both. The link lists the server's addresses:
  Tailscale's `.ts.net` name first when it has a real certificate, then Tailscale's address. The
  pairing code is the link's secret: 12 characters, without 0/O or 1/I/L, case, spaces and dashes
  ignored; one use between the two. It's about 2^59 codes, and failed logins are held to 30 a
  minute from each address.
- **The kiosk** (the login screen's WebDE session) logs itself in.
- A link works once, for 10 minutes. Links are files in the runtime directory, only readable by you,
  so other users of the machine can't make one.
- **Already logged in at another address of the server?** A login belongs to one address
  (`nixos:8080`, `192.168.1.5:8080` and `localhost:8080` are separate to a browser). The login
  screen at a new address offers "From `<the other address>`": that address asks you to confirm,
  then logs this browser in at the new one. Only the server's own names and addresses, and ones
  devices logged in at, are accepted.
- Logins from the server (the terminal's link, the kiosk) only work on requests from the server
  itself: from loopback, to a loopback name, with no proxy headers (`Forwarded`, `X-Forwarded-*`,
  `X-Real-IP`, `CF-Connecting-IP`…). Anything arriving through a proxy or tunnel counts as another
  device.
- Settings → Devices & sign-in lists the logged-in browsers. Logging one out closes the sessions it
  has open at once (they keep running) and it needs a new link to come back.
- **The cookie is renewed** about once a day while the browser is in use, so that a stolen copy of it
  goes stale: the one before works for another hour, and used after that it logs the device out
  (WebDE takes it for a copy, says so in its log, and the device needs a new link). A browser
  profile restored from an old backup looks the same. A copy that someone keeps using from the
  start isn't noticed this way: log out a device you don't trust.
- Logins are kept in `devices.json` next to `config.toml` (mode 0600; only hashes of the cookies).
  Deleting the file logs every browser out.

## The password

WebDE needs a password before other devices can be paired, but **the password never logs a new
browser in**: pairing always takes a link or QR code. It **unlocks** a paired device that locked:

- unused for its lock time (14 days by default, `lock_after_days`); an open session counts as use;
- the kiosk: at each start, and after 10 minutes without input (`kiosk_lock_minutes`); its sessions
  keep running underneath;
- after the password changed.

Each device's lock time can be changed in Settings → Devices & sign-in (5 minutes to 90 days); that
needs the password, so a stolen, unlocked device can't keep itself unlocked. A locked device's
connections close; it stays paired. After 5 wrong passwords a device is logged out (it needs a new
link); the kiosk is never logged out, it waits longer after each wrong one. Wrong passwords on all
devices together are limited too, and they're tried one at a time, so sending many at once gets no
extra tries. Devices logged in through a login service don't lock (the service
logs them in again).

Setting it, first match wins:

1. the config: `password_file` (a file holding it, e.g. a secret from agenix or sops; the NixOS
   module's `services.webde.passwordFile`), `password_hash` (from `webde --hash-password`), or
   `WEBDE_PASSWORD` (WebDE takes it out of its environment at start, so apps don't inherit it).
   Settings can't change these; changing one locks every device.
2. set in WebDE: on the kiosk's first start (it asks before showing the desktop), on any paired
   device the first time (it asks too), with `webde --set-password`, or in Settings → Devices &
   sign-in → WebDE password (needs the current one). Kept as an Argon2id hash in `password.json`
   next to `config.toml` (mode 0600). Changing it locks every other device, the kiosk included; they
   stay paired.

The password guards against other devices and people, not against apps you run: they run as you and
can read WebDE's files.

## Login services

A **login service** (WebDE-auth, not made yet) logs people in with passkeys, or a password and a
one-time code, and sends them to WebDE logged in. WebDE and the service are **paired** once:

1. Get a code: Settings → Devices & sign-in → Pair a login service, or `webde --pair` on the server.
   It works once, for 10 minutes (case, dashes and spaces don't matter; I and L read as 1, O as 0).
2. Enter it in the login service. The service sends WebDE its public key, signed with the code;
   WebDE answers with its id, also signed with the code, so each side knows the other had it. After
   10 wrong attempts every pending code is thrown away.

From then on, a browser that isn't logged in shows "Log in with …" for each paired service. The
service logs the person in and sends the browser back with a **ticket**: signed by the service, for
this WebDE only, valid for a few minutes, usable once (and not after WebDE restarts: which were used
isn't kept). The browser gets a login cookie for
`ticket_hours` (12 by default), then logs in again. Settings → Devices & sign-in shows who each such
browser logged in as, and how. The service can also log a device out at once. **Unpair** a service
in Settings → Devices & sign-in: it can't log anyone in any more, and the browsers it logged in are
logged out.

The services are kept in `auth.json` next to `config.toml` (mode 0600; only their public keys). With
`device_links = false`, other devices can only log in through a login service (links made on the
server and the kiosk keep working).

Until a login service is set up, keep WebDE on a network you trust (your LAN, or a VPN such as
Tailscale), not on the open internet.

## Protections

- **The cookie** is `__Host-webde_<port>` over HTTPS: browsers take a `__Host-` cookie only from
  HTTPS, with no domain, so nothing on another port or a sibling name can set or replace it. Over
  plain HTTP (on the server itself) it's `webde_<port>`. Browsers logged in before the prefix
  existed keep their old cookie, which still works. It's HttpOnly and SameSite=Strict. Cookies don't
  tell ports apart, so other services on the same host name receive it: give WebDE a host name of
  its own if others run there.
- **Headers:** every answer carries a Content-Security-Policy (the page runs only its own scripts,
  loads images from anywhere for wallpapers and cover art, asks only the server and, for the weather
  widget, Open-Meteo, and can't be framed by other sites),
  `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin` (a login link's token never goes
  to another site), `X-Frame-Options: DENY` and `Cross-Origin-Resource-Policy: same-origin` (other
  sites can't load anything from here). With a certificate of your own (`tls_cert`), the
  page also sets HSTS for 180 days: browsers then use only HTTPS for that host name, every port of
  it. (They ignore HSTS from a self-signed certificate.)
- **Connections:** at most 256 open at once from one address and 2048 in all; more are closed at
  once (logged, at most once a minute). Loopback isn't limited: the kiosk, and proxies and tunnels,
  whose users all arrive from there. Without a login, a request's body can be 8 KB and has 10
  seconds to arrive.
- **Files:** the runtime folder has to be yours (WebDE doesn't start with someone else's, which
  matters without `XDG_RUNTIME_DIR`: it's in `/tmp` then) and is closed to other users, as are the
  logs, `config.toml` once Settings has written it, and the files with logins and keys.
- **This browser's connection:** Settings → Remote access says when the browser can't check that it's
  really your server (WebDE's self-signed certificate) or when nothing is encrypted.
- **Tested:** the request parser has a fuzz target (`fuzz/`, see
  [Development](../reference/development.md#fuzz-targets)), and the wire tests send 1500 mangled
  requests to everything reachable without a login. `tests/wire/server/test_attacks.py` tries what
  someone who shouldn't get in would: every endpoint in the [API's docs](../reference/http-api.md)
  without a login, from a locked device and from another website, guessing passwords, using old
  cookies, reading the files as another user. The dependencies are checked for known holes every
  week.
