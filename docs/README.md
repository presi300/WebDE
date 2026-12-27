# WebDE's documentation

WebDE is a Linux desktop used from a web browser: the apps run on one machine, the windows and the
desktop around them are drawn by a web page.

**New here?** [Get started](start/get-started.md), and then [find your way around the
desktop](start/desktop.md). What WebDE offers is in [the project's README](../README.md).

The other pages are for looking things up. Each page covers one topic and begins by saying which. To find something, search these files for the
name of the option, message or feature: each is described in one place, under a heading of its own
or in a table row.

## Where to look

| You want | Read |
|---|---|
| an option, its variable or its default | [Options](guide/options.md) |
| an option of the NixOS module | [WebDE on NixOS](guide/nixos.md#options-of-the-nixos-module) |
| to reach WebDE from outside your home | [Tailscale and other VPNs](guide/vpn.md) |
| a browser to get in, or to stay out | [Logging in](guide/logging-in.md) |
| what a key does | [Keyboard, mouse and shortcuts](guide/shortcuts.md) |
| a laptop's camera or microphone in a meeting on the desktop, or a camera in an app | [Meetings](guide/meetings.md) |
| an AI assistant such as Claude Code to use apps in WebDE | [AI assistants](guide/assistants.md) |
| to share your screen in a meeting | [Share your screen](guide/meetings.md#share-your-screen) |
| to know why something is slow or soft | [Streaming](reference/streaming.md) |
| to know whether something is meant to work | [Known limitations](guide/limitations.md) |
| to help with WebDE | [CONTRIBUTING.md](../CONTRIBUTING.md) |
| to make a release, or know what CI does | [CI and releases](RELEASING.md) |
| the logs, or to report a bug | [Logs, bug reports and builds](guide/logs.md) |
| an API request | [HTTP API](reference/http-api.md) |
| a message between the page and a session | [Wire protocol](reference/wire-protocol.md) |
| where something is in the code | [ARCHITECTURE.md](ARCHITECTURE.md#where-things-live) |

## Start here

- [Get started](start/get-started.md): install WebDE, open it, and add your other devices
- [Find your way around the desktop](start/desktop.md): the bar, windows, and coming back later
- [Use WebDE on all your devices](start/devices.md): away from home, as an app, moving files, a lost device
- [Use WebDE on a phone](start/phone.md): the layout for phones, and getting around in it
- [Play games](start/games.md): full screen, controllers, and settings while you play
- [Keep several desktops](start/sessions.md): switching, continuing elsewhere, and after a crash
- [Keep WebDE running and up to date](start/upkeep.md): starting with the computer, updating, removing
- [Fix a problem](start/problems.md): no picture, no sound, no login, and what to send us

## Guide: everything about each part

- [Installing WebDE](guide/install.md): with Nix, Debian and Ubuntu, the kiosk, from source
- [WebDE on NixOS](guide/nixos.md): step by step, the login screen, servers, Stylix, the module's options
- [WebDE in Docker](guide/docker.md): a desktop in a container, and adding apps to it
- [Options](guide/options.md): every setting, launch option and environment variable
- [Using WebDE from other devices](guide/other-devices.md): HTTPS and certificates, installing WebDE
  as an app, how connections are kept
- [Tailscale and other VPNs](guide/vpn.md): WebDE from away from home
- [Logging in](guide/logging-in.md): links and pairing codes, the password, login services,
  protections
- [The desktop](guide/desktop.md): bars, launcher, quick settings, notifications, system monitor,
  appearance, touch screens
- [Windows](guide/windows.md): snapping, full screen, virtual desktops, a window in its own browser
  tab
- [Keyboard, mouse and shortcuts](guide/shortcuts.md): the defaults, your own, Mac keyboards
- [Screenshots](guide/screenshots.md): taking them, and the editor
- [Sessions](guide/sessions.md): several desktops, lost connections, restoring after a crash, phone
  sessions
- [AI assistants](guide/assistants.md): adding one (MCP), watching it, and stopping it
- [Meetings](guide/meetings.md): another device's camera, microphone and speakers in a session,
  what apps need to see a camera, and sharing your screen
- [Game controllers](guide/controllers.md): and the access they need
- [Logs, bug reports and builds](guide/logs.md)
- [Known limitations](guide/limitations.md)

## Reference: how it behaves in detail

- [Streaming](reference/streaming.md): codecs, quality, resolution, flow control
- [Wayland support](reference/protocols.md): every protocol, frame timing, activation, scale
- [X11 apps](reference/x11.md): Xwayland, and sharp X11 apps on high-DPI screens
- [Input and clipboard](reference/input.md): keyboard layout, input methods, pens, pointer lock,
  drag and drop
- [Sound](reference/sound.md): the session's devices, how sound is sent, sound from
  and to another device
- [Camera and screen sharing](reference/camera.md): how a browser's pictures get to the session's apps
- [D-Bus and portals](reference/dbus.md): the private bus, file dialogs, global shortcuts
- [Password prompts (polkit)](reference/polkit.md)
- [HTTP API](reference/http-api.md)
- [Wire protocol](reference/wire-protocol.md)

## Building on WebDE, and changing it

- [CONTRIBUTING.md](../CONTRIBUTING.md): helping with WebDE: reports, setting up, sending a change
- [SHELLS.md](SHELLS.md): building a shell of your own on the client library
- [APPS.md](APPS.md): making apps fit in well
- [Development](reference/development.md): hot reload, builds, checks, fuzz targets
- [The website](reference/website.md): WebDE’s showcase website, a WebDE desktop without a server
- [RELEASING.md](RELEASING.md): what CI does, making a release, the packages and the website
- [ARCHITECTURE.md](ARCHITECTURE.md): how the parts fit, and where things live
- [CONVENTIONS.md](CONVENTIONS.md): the rules for new code
- [WRITING.md](WRITING.md): how to write documentation that people want to read
- [PRODUCT.md](PRODUCT.md): what WebDE is and who it's for, for designing its UI
- [DESIGN.md](DESIGN.md): how the default shell looks, behaves and reads
- [COMPONENTS.md](COMPONENTS.md): the components the default shell is made of
