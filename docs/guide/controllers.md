# Game controllers

How controllers on your device reach games, and the access they need (`/dev/uinput`).

## How it works

Game controllers connected to the device the browser runs on reach the session in front: each
becomes a virtual controller on the host (uinput) that looks exactly like an Xbox 360 pad to Linux's
xpad driver, so SDL, Steam, Wine/Proton and most games map it by themselves. Rumble a game plays
goes back to the real controller (where the browser supports it: Chromium-based browsers). Switching
sessions moves the controllers along.

- The browser shows a page its controllers only after a button is pressed while the page has focus
  (a notice says so when one connects), and only on a secure page (HTTPS or localhost).
- Controllers the browser reports with the *standard* layout (most do) map exactly; others map their
  first buttons and axes in order.

## Access to /dev/uinput

Creating a virtual controller needs write access to `/dev/uinput`. On a desktop with Steam
installed, Steam's udev rule gives it to whoever is logged in at the machine; for WebDE in a login
session of its own, or a headless server, give it for good:

```nix
# NixOS (the module does this unless services.webde.controllers.enable = false)
hardware.uinput.enable = true;
users.users.you.extraGroups = [ "uinput" ];
```

```sh
# elsewhere: a udev rule (the .deb brings one), then log in again
echo 'KERNEL=="uinput", GROUP="input", MODE="0660", OPTIONS+="static_node=uinput"' | sudo tee /etc/udev/rules.d/60-webde-uinput.rules
sudo usermod -aG input "$USER"
```

Without it, a notice says that controllers can't reach apps.

## Who sees them

Virtual controllers are system-wide (uinput has no sessions): programs outside the session, Steam
and games on the host or in other sessions, see them too. They're named
`Microsoft X-Box 360 pad (WebDE <session>)`.
