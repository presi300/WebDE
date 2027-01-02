<!-- covers: docs/guide/install.md, docs/guide/nixos.md, docs/guide/options.md -->

# Use WebDE on the server's own screen

The server can show WebDE on its own screen, as its desktop. This is called **the kiosk**. Your other devices can use WebDE
at the same time.

## Start it

On the login screen, choose **WebDE** where you'd choose another desktop, and log in. In GNOME's login screen, use the cog in
the corner after you choose your name. WebDE then fills the screen.

**Log out**, in the quick settings, brings you back to the login screen. That also closes your apps.

On Debian, Ubuntu and NixOS, everything this needs is installed with WebDE. On other systems, install `sway`, a browser such
as Chromium, and `grim` for screenshots.

## Set up the mouse, the keyboard and the screens

In the kiosk, Settings has some more to offer:

- **Settings → Displays & input:** the speed of the mouse and the touchpad, the direction of scrolling, the keyboard layout,
  and for each screen its resolution, scale and refresh rate.
- **Settings → Keyboard shortcuts → Kiosk shortcuts:** keys that work before WebDE gets them. They can log out, turn the screen
  off or run a command. **Ctrl+Alt+Backspace** logs out.

## What's different there

- All keys reach your apps, in full screen.
- Controllers connected to the server work directly.
- It asks for your WebDE password when it starts, and after 10 minutes without you. Change that under **Settings → Devices &
  login → Lock the kiosk after**.
- There are no browser tabs, so a window can't have one of its own.

<details>
<summary>Use another browser for it</summary>

WebDE takes the first one it finds of Chromium, Chrome, Brave, Edge and Vivaldi. To choose, run `webde --menuconfig` in a
terminal, or set `services.webde.kiosk.browser` on NixOS. Then log in again. Firefox can't be used for this.

</details>

<details>
<summary>Log in on the server without showing WebDE there</summary>

WebDE then only runs for your other devices. Turn this on with `webde --menuconfig`, or with `services.webde.headless = true;`
on NixOS.

</details>

<details>
<summary>I come straight back to the login screen</summary>

Something is missing. This shows what:

```sh
journalctl -b | grep webde-session
```

</details>

<details>
<summary>The screen stays black in a virtual machine</summary>

Turn on 3D acceleration in the machine's settings.

</details>

<details>
<summary>Add it to the login screen yourself</summary>

The packages and the build from source do this for you. Otherwise, put `webde` and
[webde-session](../../contrib/webde-session) into a folder of your `PATH`, and
[webde.desktop](../../contrib/webde.desktop) into `/usr/share/wayland-sessions`.

</details>

On Debian and Ubuntu, this has only been tried in virtual machines so far.
