# WebDE

**A Linux desktop you use in a web browser.**

[Website](https://presi300.github.io/WebDE/) | [Get started](https://presi300.github.io/WebDE/docs/start/setup.html) | [Manual](https://presi300.github.io/WebDE/docs/) | [Releases](https://github.com/presi300/WebDE/releases)

[![Checks](https://github.com/presi300/WebDE/actions/workflows/checks.yml/badge.svg?branch=master)](https://github.com/presi300/WebDE/actions/workflows/checks.yml)

Your apps run on one computer, the **server**. You open them in a browser tab on a laptop, a tablet
or a phone, and find everything as you left it.

![A WebDE desktop with a file manager, a text editor and a calculator](manual/images/desktop.webp)

> [!NOTE]
> WebDE is a working proof of concept, so expect rough edges.

## What you get

- **A full desktop:** windows that snap, a taskbar, notifications, widgets and themes.
- **Your own apps:** GTK, Qt, Electron and X11 apps, Flatpaks and Steam.
- **Games and video:** streamed as video from the server's graphics card, with controllers.
- **Sound, clipboard and files** in both directions, and your camera and microphone in meetings.
- **Several desktops** that keep running when you close the tab, and continue on any device.
- **A layout for phones,** with one app at a time and an on-screen keyboard.

<p align="center">
  <img src="manual/images/phone.webp" width="22%" alt="A mobile session on a phone, with its home screen">
  &nbsp;
  <img src="manual/images/game-settings.webp" width="70%" alt="Game settings over a full-screen game of patience">
</p>

## Install

Install WebDE on the computer that has your apps and files. You need a 64-bit PC, and a graphics
card for smooth video: AMD and Intel work best, and NVIDIA is
[untested](docs/guide/limitations.md#gpus). 64-bit ARM computers work too, but
[support for them is experimental](docs/guide/limitations.md#arm). Choose your system:

<details>
<summary><b>Debian 13 or Ubuntu 26.04</b></summary>

1. Download the `.deb` for your system from the
   [releases](https://github.com/presi300/WebDE/releases). `amd64` is for PCs, and `arm64` for
   computers with an ARM processor.
2. In the folder you saved it in, run:

   ```sh
   sudo apt install ./webde-*.deb
   webde
   ```

3. Open the link that `webde` prints, in a browser on the same computer, and set a password.

**WebDE** is now also a choice on the login screen, to use it in full screen on that computer.

</details>

<details>
<summary><b>Arch Linux</b></summary>

1. Download the file that starts with `webde-bin` from the
   [releases](https://github.com/presi300/WebDE/releases). It's for 64-bit PCs. On ARM, [compile WebDE
   instead](docs/guide/install.md#compile-it-on-arch).
2. In the folder you saved it in, run:

   ```sh
   sudo pacman -U ./webde-bin-*.pkg.tar.zst
   webde
   ```

3. Open the link that `webde` prints, in a browser on the same computer, and set a password.

</details>

<details>
<summary><b>NixOS</b></summary>

1. In your `flake.nix`, add WebDE to the `inputs`, and `webde` to the arguments of `outputs`:

   ```nix
   webde.url = "github:presi300/WebDE";
   ```

2. Add these two lines to your machine's `modules`:

   ```nix
   webde.nixosModules.default
   { services.webde.enable = true; }
   ```

3. Rebuild your system, and log out.
4. On the login screen, choose **WebDE** where you'd choose another desktop, log in, and set a
   password.

</details>

<details>
<summary><b>Docker</b></summary>

Apps run inside the container here, apart from the computer's own.

1. In a new folder, run these commands, with a password of your own:

   ```sh
   curl -LO https://raw.githubusercontent.com/presi300/WebDE/master/contrib/docker/compose.yaml
   echo "RENDER_GID=$(stat -c %g /dev/dri/renderD128)" > .env
   echo "WEBDE_PASSWORD='at least 8 characters'" >> .env
   docker compose up -d
   ```

2. Get a pairing code for your browser:

   ```sh
   docker compose exec webde webde --login-link --device "My laptop"
   ```

3. Open `https://localhost:8080`. The browser warns you about the certificate, because WebDE made it
   itself. Continue, and enter the code under **Have a pairing code?**.

No graphics card? Leave out the `RENDER_GID` line, and delete `devices` and `group_add` from
`compose.yaml`.

</details>

<details>
<summary><b>Another Linux, with Nix</b></summary>

1. Run:

   ```sh
   nix run github:presi300/WebDE
   ```

2. Open the link it prints, in a browser on the same computer, and set a password.

</details>

<details>
<summary><b>Fedora, openSUSE or another Linux, from source</b></summary>

1. [Install what the build needs](docs/guide/install.md#from-source-without-nix). There are commands
   for Fedora and openSUSE Tumbleweed.
2. Build WebDE, install it and start it:

   ```sh
   git clone https://github.com/presi300/WebDE.git && cd WebDE
   cargo build --release --locked
   sudo contrib/install.sh target/release/webde /
   webde
   ```

3. Open the link it prints, in a browser on the same computer, and set a password.

</details>

Then click **New session**, and start an app from **Apps** in the bottom left corner.

At first, only the server itself can open WebDE, except in Docker. For your phone or laptop,
[let it in](https://presi300.github.io/WebDE/docs/start/setup.html#4-let-your-phone-or-laptop-in).

## Security

> [!WARNING]
> Anyone who logs in can use your apps and files. Only open WebDE to networks you trust, and never to
> the internet. Away from home, use [a VPN such as Tailscale](https://presi300.github.io/WebDE/docs/start/setup.html#6-use-webde-away-from-home).

Each device logs in once, with a link that works one time. Connections from other devices are
encrypted unless you turn that off. [More about logging in](https://presi300.github.io/WebDE/docs/devices/logging-in.html).

## Learn more

**[The manual](https://presi300.github.io/WebDE/docs/)** has pictures, and explains everything step by step:

- [Your first minutes](https://presi300.github.io/WebDE/docs/start/desktop.html)
- [Use WebDE on a phone](https://presi300.github.io/WebDE/docs/devices/phone.html) or [play games](https://presi300.github.io/WebDE/docs/games/play.html)
- [Installation and setup](https://presi300.github.io/WebDE/docs/start/setup.html), also how to update, start at boot or remove WebDE
- [Fix a problem](https://presi300.github.io/WebDE/docs/help/problems.html), and [what doesn't work yet](https://presi300.github.io/WebDE/docs/help/limits.html)

**For developers and coding agents:**

- [The documentation in detail](docs/README.md)
- [Change WebDE's code](CONTRIBUTING.md)

## Licence

WebDE is free software under the [GNU AGPL](LICENSE), version 3 or later. If you change it and let
others use it, even over a network, they must be able to get your source. Apps you run in WebDE
aren't affected. Smithay, in `vendor/smithay`, has [its own licence](vendor/smithay/LICENSE.txt)
(MIT).
