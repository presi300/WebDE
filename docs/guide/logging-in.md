# Logging in

This page covers how browsers get access to WebDE with one-time links and pairing codes, the
password that unlocks a device, login services, and the protections around all of this.

## One-time links and pairing codes

Each browser logs in once, with a **one-time link** or a pairing code, and then stays logged in. The
login is stored in a cookie that lasts for a year after its last use. The page itself loads without
a login, but everything it does, including the sessions and the API, requires one.

### On the server

Run `webde --login-link` and open the link it prints in a browser on the server. If you start WebDE
from a terminal, it prints a link too.

The kiosk (the WebDE session on the login screen) logs itself in.

### On another device

On a device that's already logged in, go to Settings → Devices & login → Add a device and create a
link. WebDE shows the link, its QR code and a **pairing code**, such as `K7QM-4XPA-9TZC`. On the new
device, open the link, or enter the code on the login page under **Have a pairing code?**.

You can also create both on the server, with `webde --login-link --device "Phone"`.

- A link and its code can be used once between them, and expire after 10 minutes.
- The code has 12 characters and doesn't use 0, O, 1, I or L. Upper and lower case, spaces and
  dashes don't matter. There are about 2^59 possible codes, and each address is limited to 30 failed
  logins a minute.
- The link is given for each of the server's addresses. Tailscale's `.ts.net` name comes first if it
  has a trusted certificate, followed by Tailscale's address.
- Links are stored as files in the runtime directory that only you can read, so other users of the
  machine can't create one.

### At another address of the same server

To a browser, `nixos:8080`, `192.168.1.5:8080` and `localhost:8080` are separate sites, and a login
only applies to one of them. If you're already logged in at one address, the login page at a new
address offers to log you in from there. You confirm this at the old address, and the browser is
then logged in at the new one. WebDE only accepts the server's own names and addresses, and those
where devices have logged in before.

### Logged-in devices

Settings → Devices & login lists the browsers that are logged in. When you log one out, its sessions
close there immediately but keep running on the server. The browser needs a new link to return.

Logins are stored in `devices.json` next to `config.toml`. Only you can read the file (mode 0600),
and it only contains hashes of the cookies. If you delete it, every browser is logged out.

### Security details

- **Logins from the server:** the link from a terminal and the kiosk's login only work for requests
  from the server itself. They must come from the loopback address, to a loopback name, without
  proxy headers (`Forwarded`, `X-Forwarded-*`, `X-Real-IP`, `CF-Connecting-IP` and others). Anything
  that arrives through a proxy or tunnel counts as another device.
- **Cookie renewal:** while a browser is in use, its cookie is renewed about once a day, so that a
  stolen copy stops working. The previous cookie works for one more hour. If it's used after that,
  WebDE assumes it's a copy, logs the device out and records this in its log. The device then needs
  a new link. This also happens if you restore a browser profile from an old backup.
- **What renewal can't detect:** a copy that's been in constant use since it was made. If you no
  longer trust a device, log it out.

## The password

You need to set a WebDE password before you can pair other devices. The password **never logs in a
new browser**: pairing always requires a link, a QR code or a pairing code. It only **unlocks** a
paired device that's locked. Devices lock:

- when they haven't been used for a certain time, 14 days by default (`lock_after_days`). An open
  session counts as use;
- when the password changes;
- in the case of the kiosk, each time it starts and after 10 minutes without input
  (`kiosk_lock_minutes`). Its sessions keep running in the background.

A locked device is disconnected but stays paired.

To change when a device locks, choose **Edit** next to it in Settings → Devices & login. You can
choose between 5 minutes and 90 days. This requires the password, so that somebody who steals an
unlocked device can't keep it unlocked. Devices that logged in through a login service don't lock,
because the service logs them in again.

### Incorrect passwords

After 5 incorrect passwords, a device is logged out and needs a new link. The kiosk is never logged
out, but has to wait longer after each incorrect password. Attempts from all devices together are
also limited, and are checked one at a time, so sending many at once gives no advantage.

### Setting the password

If the password is set in the configuration, that one is used. Settings can't change it, and
changing it in the configuration locks every device. There are three ways:

- `password_file`: a file that contains the password, such as a secret from agenix or sops. On
  NixOS, use `services.webde.passwordFile`.
- `password_hash`: a hash created with `webde --hash-password`.
- `WEBDE_PASSWORD`: an environment variable. WebDE removes it from its environment when it starts,
  so that apps don't inherit it.

If WebDE can't read this password, for example because the file is missing, devices stay as they are
and locked ones can't be unlocked until you fix it. The server's log says what's wrong. It never falls
back to another password.

Otherwise, you set the password in WebDE:

- in the kiosk, when it starts for the first time. It asks before it shows the desktop;
- on any paired device, which also asks the first time;
- with `webde --set-password`;
- in Settings → Devices & login → WebDE password. To change an existing password, you need the
  current one.

This password is stored as an Argon2id hash in `password.json` next to `config.toml` (mode 0600).
Changing it locks all other devices, including the kiosk. They stay paired.

The password protects WebDE from other people and devices, not from the apps you run. Apps run as
your user and can read WebDE's files.

## Login services

A **login service** logs people in with passkeys, or with a password and a one-time code, and then
sends them to WebDE. The service planned for this, WebDE-auth, isn't available yet. Until you use
one, keep WebDE on a network you trust, such as your LAN or a VPN like Tailscale, and off the open
internet.

### Pairing a service

1. Get a code: choose **Pair a login service** in Settings → Devices & login, or run `webde --pair`
   on the server. The code works once and expires after 10 minutes. Case, dashes and spaces don't
   matter, I and L are read as 1, and O as 0.
2. Enter the code in the login service.

The service sends WebDE its public key, signed with the code. WebDE answers with its ID, also signed
with the code, so that each side knows that the other has it. After 10 incorrect attempts, all
pending codes are discarded.

### Logging in through a service

A browser that isn't logged in then shows a "Log in with …" button for each paired service. The
service logs the person in and sends the browser back with a **ticket**. The service signs each
ticket for this WebDE only. A ticket is valid for a few minutes and can be used once. It's no longer
valid after WebDE restarts, because WebDE doesn't keep a record of used tickets.

The browser receives a login cookie for 12 hours by default (`ticket_hours`), and then has to log in
again. Settings → Devices & login shows who logged in on each browser, and how.

### Managing services

- The service can log a device out immediately.
- To stop using a service, choose **Unpair** in Settings → Devices & login. It can no longer log
  anyone in, and browsers that logged in through it are logged out.
- To only allow logins through a service, set `device_links = false`. Links created on the server
  and the kiosk's login still work.
- Paired services are stored in `auth.json` next to `config.toml` (mode 0600), which only contains
  their public keys.

## Protections

### The cookie

Over HTTPS, the cookie is named `__Host-webde_<port>`. Browsers only accept a `__Host-` cookie over
HTTPS and without a domain, so nothing on another port or a related host name can set or replace it.
Over plain HTTP, on the server itself, it's named `webde_<port>`. Browsers that logged in before the
prefix was introduced keep their old cookie, which still works.

The cookie is HttpOnly and SameSite=Strict. Browsers don't separate cookies by port, so other
services on the same host name receive it too. If you run other services there, give WebDE a host
name of its own.

### Headers

Every response includes these headers:

| Header | What it does |
|---|---|
| `Content-Security-Policy` | The page only runs its own scripts and can't be embedded in other sites. It can load images from anywhere, for wallpapers and cover art. Otherwise, it only contacts the server and, for the weather widget, Open-Meteo. |
| `X-Content-Type-Options: nosniff` | Browsers don't guess the type of a file. |
| `Referrer-Policy: same-origin` | The token in a login link is never sent to another site. |
| `X-Frame-Options: DENY` | Other sites can't embed the page. |
| `Cross-Origin-Resource-Policy: same-origin` | Other sites can't load anything from WebDE. |

If you use your own certificate (`tls_cert`), the page also sets HSTS for 180 days. Browsers then
only use HTTPS for that host name, on every port. They ignore HSTS with a self-signed certificate.

### Connections and requests

- Up to 256 connections can be open from one address, and 2048 in total. WebDE closes any more
  immediately and logs this at most once a minute. The loopback address isn't limited, because the
  kiosk and all users of a proxy or tunnel connect from there.
- Without a login, the body of a request can be up to 8 KB and must arrive within 10 seconds.

### Files

- The runtime directory must belong to you, and other users can't open it. WebDE doesn't start if it
  belongs to someone else. This matters if `XDG_RUNTIME_DIR` isn't set, because the directory is
  then in `/tmp`.
- Other users also can't read the logs, the files that contain logins and keys, or `config.toml`
  once Settings has saved it.

### This browser's connection

Settings → Remote access tells you if the browser can't verify that it's connected to your server,
which is the case with WebDE's self-signed certificate, or if the connection isn't encrypted.

### How this is tested

- The request parser has a fuzz target in `fuzz/` (see
  [Development](../reference/development.md#fuzz-targets)). The wire tests also send 1500 malformed
  requests to everything that can be reached without a login.
- `tests/wire/server/test_attacks.py` tries what an attacker would. It calls every endpoint in the
  [API's docs](../reference/http-api.md) without a login, from a locked device and from another
  website. It also guesses passwords, uses old cookies and reads WebDE's files as another user.
- The dependencies are checked for known vulnerabilities every week.
