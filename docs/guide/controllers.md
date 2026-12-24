# Game controllers

This page explains how controllers connected to your device reach games, and the access that WebDE
needs for this (`/dev/uinput`).

## How it works

You can use a game controller that's connected to the device you browse from. WebDE creates a
matching virtual controller on the server for the current session. Linux sees it as an Xbox 360
controller, so SDL, Steam, Wine, Proton and most games recognize it without any setup.

- **Connecting:** press a button on the controller while the page has focus. Browsers only reveal
  controllers after that, and only on a secure page (HTTPS or `localhost`). A notice tells you when
  a controller connects.
- **Rumble:** games can make the controller rumble if the browser supports it. Chromium-based
  browsers do.
- **Several sessions:** the controllers follow you when you switch sessions.
- **Button layout:** controllers that the browser reports with the *standard* layout, which most
  are, map exactly. For others, the first buttons and axes are mapped in order.

## Access to /dev/uinput

To create virtual controllers, WebDE needs write access to `/dev/uinput`. Without it, a notice tells
you that controllers can't reach apps.

If Steam is installed on the server, its udev rule already grants access to whoever is logged in at
the machine. If WebDE runs in a login session of its own, or on a server without a screen, grant the
access permanently.

On NixOS, the module does this unless `services.webde.controllers.enable` is `false`:

```nix
hardware.uinput.enable = true;
users.users.you.extraGroups = [ "uinput" ];
```

On other systems, add a udev rule and then log in again. The `.deb` includes this rule:

```sh
echo 'KERNEL=="uinput", GROUP="input", MODE="0660", OPTIONS+="static_node=uinput"' | sudo tee /etc/udev/rules.d/60-webde-uinput.rules
sudo usermod -aG input "$USER"
```

## Who sees them

Virtual controllers are available to the whole system, because uinput has no concept of sessions.
Steam and games outside the session, including those in other sessions, see them too. They're named
`Microsoft X-Box 360 pad (WebDE <session>)`.
