# Common problems

This page lists what people run into most often, by what they see, and what to check. What doesn't work
yet is in the [known limitations](limitations.md), and how to get more details in
[Logs](logs.md).

## WebDE doesn't open on another device

1. Check that the address begins with `https://` and ends with `:8080`.
2. Check that both devices are on the same network, or both connected to the VPN. Guest Wi-Fi is often kept apart.
3. On the server, go to **Settings → Remote access**, and check that your network is turned on under
   **Serve WebDE on**.
4. Let WebDE through the server's firewall:

   - `ufw`: `sudo ufw allow 8080/tcp`
   - `firewalld`: `sudo firewall-cmd --permanent --add-port=8080/tcp && sudo firewall-cmd --reload`
   - NixOS: `services.webde.openFirewall = true;`

## I can't log in

- **The device asks for a password you forgot:** set a new one on the server with
  `webde --set-password`. In Docker, change `WEBDE_PASSWORD` in `.env` and run
  `docker compose up -d`, which closes all apps in WebDE.
- **The device wants a link or a code:** create one on a device that's logged in, under **Settings →
  Devices & login → Add a device**.
- **No device is logged in any more:** on the server, run
  `webde --login-link --device "My laptop"`. In Docker, put `docker compose exec webde` in front.

## The picture stutters or is blurry

1. Move closer to the router, or use a cable.
2. Open quick settings in the bar, and choose a lower **Streaming quality** if it stutters, or a
   higher one if it's blurry.
3. Still slow? In **Settings → Streaming**, lower **Resolution**. At 50 %, WebDE sends about a
   quarter of the data.

**Performance**, at the top of that page, says what's slowing WebDE down.

## There's no sound

1. Click anywhere in the page.
2. Open quick settings in the bar. Check that **Sound** is on and the volume is up.
3. Check that the browser hasn't muted the tab.

## A key does something else

Your own computer or browser took it. Turn on **Full screen** in quick settings: Chrome and Edge
then pass nearly all keys to WebDE. In **Settings → Displays & input**, the **Key test** shows which
keys arrive.

If letters are in the wrong places, set **Keyboard layout for apps** on the same page to your
keyboard's layout, such as `de`, and start a new session.

## An app opens on the server's own screen

It's already running there, and can only run once. Browsers, VS Code and Steam do this. Start the app
from **Apps** in WebDE: it offers to close the other one and open it here.

## Password prompts appear on the server's own screen

This happens when you start WebDE from a desktop on the server. Log out there, and choose **WebDE** on
the login screen, or start WebDE with the computer (on [Debian, Ubuntu and Arch Linux](install.md#on-debian-and-ubuntu), or on
[NixOS](nixos.md#how-webde-starts)).

## An app is stuck

Open the **System monitor** from the Apps menu, choose the app, and click **End task**. If that
doesn't help, right-click it and choose **Force quit**. Its unsaved work is lost, but other apps
aren't affected.

## Nothing helps

Go to **Settings → About**, and click **Bug report** under **Logs and bug reports**. It makes a text file with what's needed to find
the cause. Read it before you share it, because it contains file names and window titles. Then
[tell us what happened](https://github.com/presi300/WebDE/issues).

What isn't meant to work yet is in the [known limitations](limitations.md).
