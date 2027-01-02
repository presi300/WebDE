<!-- covers: docs/guide/problems.md, docs/guide/logging-in.md, docs/guide/logs.md, docs/guide/sessions.md, docs/guide/shortcuts.md -->

# Fix a problem

Find what you see, and try the steps in order.

## WebDE doesn't open on another device

1. Check that the address begins with `https://` and ends with `:8080`.
2. Check that both devices are on the same network, or both connected to the VPN. Guest Wi-Fi is often kept apart.
3. On the server, go to **Settings → Remote access**, and check that your network is turned on under **Serve WebDE on**.
4. Let WebDE through the server's firewall:
   - **With `ufw`,** as on Ubuntu: `sudo ufw allow 8080/tcp`
   - **With `firewalld`,** as on Fedora and openSUSE: `sudo firewall-cmd --permanent --add-port=8080/tcp`, and then
     `sudo firewall-cmd --reload`
   - **On NixOS:** `services.webde.openFirewall = true;`

## I can't log in

- **You forgot the password:** set a new one on the server with `webde --set-password`. In Docker, change `WEBDE_PASSWORD` in
  `.env`, and run `docker compose up -d`. That closes all apps in WebDE.
- **It wants a link or a code:** create one on a device that's logged in, under **Settings → Devices & login → Add a device**.
- **No device is logged in any more:** on the server, run `webde --login-link --device "My laptop"`. In Docker, put
  `docker compose exec webde` in front.

## The picture stutters or is blurry

1. Move closer to the router, or use a cable.
2. Open **Quick settings** in the bar. Under **Streaming quality**, choose a lower level if it stutters, or a higher one if it's
   blurry.
3. Still slow? Under **Settings → Streaming**, lower **Resolution**.

**Performance**, at the top of that page, says what's slowing WebDE down. There's more on [a page of its
own](../devices/speed.md).

## There's no sound

1. Click anywhere in the page.
2. Open **Quick settings**. Check that **Sound** is on, and the volume is up.
3. Check that the browser hasn't muted the tab.

## A key does something else

Your own computer or browser took it. Turn on **Full screen** in the quick settings: Chrome and Edge then pass nearly all keys
to WebDE.

If letters are in the wrong places, set **Keyboard layout for apps** under **Settings → Displays & input**, and start a new
session.

## An app opens on the server's own screen

It's running there already, and can only run once. Browsers, VS Code and Steam do this. Start the app from **Apps** in WebDE: it
offers to close the other one and open it here.

## Windows that ask for a password appear on the server's own screen

This happens when you start WebDE from a desktop on the server. Log out there, and choose **WebDE** on the login screen, or
[start WebDE with the computer](../start/setup.md#5-start-webde-with-the-computer).

## An app is stuck

Open the **System monitor** from **Apps**, choose the app, and click **End task**. If that doesn't help, right-click it, and
choose **Force quit**. Its unsaved work is lost, but other apps aren't affected.

## A session has crashed

WebDE says so, and offers to **Restore** it. Your apps start again in their old places. If it keeps happening, please [tell
us](report.md).

## Nothing helps

It may not be meant to work yet: see [what doesn't work yet](limits.md). If it isn't there, [report it](report.md).
