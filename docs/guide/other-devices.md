# Using WebDE from other devices

HTTPS and its certificates, installing WebDE as an app, getting files to and from apps, and how connections are kept. To reach WebDE
from away from home, see [Tailscale and other VPNs](vpn.md); to let a device in, see
[Logging in](logging-in.md).

## HTTPS

To use WebDE from another device (`--listen 0.0.0.0:8080`), open it over **HTTPS**:
`https://<server>:8080`. Browsers give a page what WebDE needs (WebCodecs video, AudioWorklet sound,
the microphone, the clipboard) only in a secure context: HTTPS, or `localhost`. Over plain HTTP from
another device, busy windows come as still images and there's no microphone.

The server takes HTTP and HTTPS on the same port. Plain page loads from other hosts are redirected
to HTTPS; `localhost` keeps working over HTTP. Without `tls_cert`/`tls_key`, a self-signed
certificate is made for the server's host name (and `.local` name) and addresses, and remade when it
gains new ones (in `tls/` next to `config.toml`). The browser warns about it once per device; accept
it (or install `tls/cert.pem` as trusted on the device). With TLS off and an insecure page, a notice
says what's missing, and sound still plays through a fallback player (no microphone).

## Installing WebDE as an app

Browsers can install WebDE as an app: a window of its own, without the address bar and tabs, and an
icon among the device's apps. **Settings → System → Install WebDE as an app** asks the browser, or
says how it's done there:

- **Chrome, Edge and other Chromium browsers:** that button, or the icon in the address bar. They
  need a certificate they trust ([Tailscale's](vpn.md#the-certificate), or one of your own) or the
  server's own `127.0.0.1`; with the self-signed one they only offer a plain shortcut.
- **Safari on a Mac:** File → Add to Dock.
- **iPhones and iPads:** Share → Add to Home Screen. Its logins are apart from Safari's, so it asks
  for one once more (a pairing code works).
- **Firefox** doesn't install web apps.

In Chromium the arrow in the app's title bar hides that bar's own line, and WebDE draws there
(Window Controls Overlay): a bar at the top of the screen moves up into it, beside the window's
buttons; without one, a strip shows the session's name. Its empty parts move the window. As in a
tab, keys such as Ctrl+W reach apps only in full screen.

When the server doesn't answer, the app opens anyway, says so, and goes on by itself once it does.
For that the browser keeps the shell's own files (a service worker,
`web/packages/shell/public/sw.js`); it never handles the API, logins or the stream. Browsers allow
this only with a trusted certificate too, and the kiosk doesn't use it.

## Files between the device and apps

- **To apps:** copy files on your device and paste them into an app, or drag them onto its window. They're
  saved on the server first, in the drop folder ([`--drop-dir`](options.md)).
- **From apps:** copy files in an app, and WebDE offers to **Download** them to this device. Or drag them
  onto **Download to this device**, which shows at the edge of the desktop while an app drags files.
  Several files, or a folder, come as one zip. An offer lasts ten minutes and works once; after that, copy
  the files again. The kiosk offers neither: it's the machine the files are on.

## Connections

A connection that sends no request within 30 s is closed (browsers open spare ones). A device that
disappears without closing its connections (sleep, a lost network, a dropped VPN) is noticed within
about two minutes, by TCP keepalive. The system holds at most 128 KiB not yet sent per connection
(`TCP_NOTSENT_LOWAT`), so less waits behind a lost packet. The server raises its own open-file limit
to the system's maximum, as every connection uses a few; sessions, and the apps in them, keep the
usual limit.
