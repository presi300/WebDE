# Using WebDE from other devices

This page covers HTTPS and certificates, installing WebDE as an app, moving files between your
device and apps, and how connections are kept. To reach WebDE when you're away from home, see
[Tailscale and other VPNs](vpn.md). To give a device access, see [Logging in](logging-in.md).

## HTTPS

To use WebDE from another device, make it available on your network (`--listen 0.0.0.0:8080`) and
open it over **HTTPS**: `https://<server>:8080`.

Browsers only provide what WebDE needs (WebCodecs video, AudioWorklet sound, the microphone and the
clipboard) on a secure page, which means HTTPS or `localhost`. If you open WebDE from another device
over plain HTTP, busy windows are sent as still images and the microphone isn't available. If TLS is
turned off, a notice says what's missing. Sound still plays, through a simpler player.

The server accepts HTTP and HTTPS on the same port. It redirects pages opened from other devices to
HTTPS, while `localhost` keeps working over HTTP.

### The certificate

Unless you set `tls_cert` and `tls_key`, WebDE creates a self-signed certificate for the server's
host name, its `.local` name and its addresses. It's stored in `tls/` next to `config.toml`, and is
created again when the server gets a new name or address.

Your browser warns you about this certificate once on each device. Accept it, or install
`tls/cert.pem` as a trusted certificate on the device.

## Installing WebDE as an app

You can install WebDE as an app, with its own window and an icon next to your other apps. The window
has no address bar or tabs. **Settings → System → Install WebDE as an app** starts the installation,
or explains how to do it in your browser:

- **Chrome, Edge and other Chromium-based browsers:** use the button in Settings or the icon in the
  address bar. This requires a certificate that the browser trusts, such as
  [Tailscale's](vpn.md#the-certificate) or your own, or the server's own `127.0.0.1`. With the
  self-signed certificate, these browsers only offer a plain shortcut.
- **Safari on a Mac:** choose File, and then Add to Dock.
- **iPhone and iPad:** tap Share, and then Add to Home Screen. The app doesn't share its login with
  Safari, so you need to log in once more. A pairing code works.
- **Firefox:** doesn't support installing web apps.

In Chromium-based browsers, the arrow in the app's title bar hides the title bar so that WebDE can
use its space (Window Controls Overlay). A bar at the top of the screen moves up next to the
window's buttons. If there's no such bar, a strip shows the session's name. Drag an empty part to
move the window. As in a tab, shortcuts such as Ctrl+W only reach apps in full screen.

If the server isn't responding, the app still opens, tells you so, and continues when the server is
back. For this, the browser keeps a copy of WebDE's own files, using a service worker
(`web/packages/shell/public/sw.js`). The service worker never handles the API, logins or the stream.
It also requires a trusted certificate, and the kiosk doesn't use it.

## Files between the device and apps

- **To apps:** copy files on your device and paste them into an app, or drag them onto its window.
  They're first saved on the server, in the folder for dropped files ([`--drop-dir`](options.md)).
- **From apps:** copy files in an app, and WebDE offers to **Download** them to your device. You can
  also drag them onto **Download to this device**, which appears at the edge of the desktop while
  you drag files from an app.

Several files, or a folder, are downloaded as one zip file. Each offer can be used once, within ten
minutes. After that, copy the files again. The kiosk doesn't offer downloads, because the files are
already on that machine.

## Connections

- **Unused connections:** browsers open spare connections. The server closes any that sends no
  request within 30 seconds.
- **Devices that disappear:** if a device goes to sleep or loses its network or VPN without closing
  its connections, the server notices within about two minutes, using TCP keepalive.
- **Unsent data:** the system holds at most 128 KiB of unsent data for each connection
  (`TCP_NOTSENT_LOWAT`), so that less data waits behind a lost packet.
- **Open files:** every connection uses a few open files, so the server raises its own limit to the
  system's maximum. Sessions and their apps keep the usual limit.
