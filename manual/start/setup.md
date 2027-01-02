<!-- covers: docs/guide/install.md, docs/guide/nixos.md, docs/guide/docker.md, docs/guide/vpn.md -->

# Installation and setup

On this page, you install WebDE, open it, let your phone or laptop in, and reach it from anywhere. The
computer that WebDE runs on is called the **server**, but any PC will do.

<p class="systems" data-question="What does the server run?"><a href="#debian">Debian or Ubuntu</a> <a href="#arch">Arch Linux</a> <a href="#nixos">NixOS</a> <a href="#docker">Docker</a> <a href="#nix">Another Linux</a></p>

## 1. Install WebDE

<div class="on" data-on="debian" data-name="Debian and Ubuntu">

You need **Debian 13** or **Ubuntu 26.04**.

1. Download the `.deb` for your system from the
   [releases](https://github.com/presi300/WebDE/releases). Choose `amd64` for a PC, or `arm64` for a
   computer with an ARM processor.
2. Open a terminal in the folder you saved it in, and run:

   ```sh
   sudo apt install ./webde-*.deb
   ```

If `apt` ends with a notice about an unsandboxed download, ignore it. WebDE is installed.

<details>
<summary>Build it from source instead</summary>

You need Git and Docker. The package is built in a container, so nothing else is installed on your system.

```sh
git clone https://github.com/presi300/WebDE
cd WebDE
docker build -f contrib/debian/Dockerfile --build-arg BASE=debian:trixie -o dist .
sudo apt install ./dist/webde-*.deb
```

On Ubuntu, write `BASE=ubuntu:26.04`.

</details>

</div>

<div class="on" data-on="arch" data-name="Arch Linux">

1. Download the file that starts with `webde-bin` from the
   [releases](https://github.com/presi300/WebDE/releases). It's for 64-bit PCs. On ARM, build WebDE from
   source, as below.
2. Open a terminal in the folder you saved it in, and run:

   ```sh
   sudo pacman -U ./webde-bin-*.pkg.tar.zst
   ```

If you have Intel graphics, also install `intel-media-driver`, so that they can encode the video.

<details>
<summary>Build it from source instead</summary>

1. Download `webde-source.PKGBUILD` from the [releases](https://github.com/presi300/WebDE/releases) into an
   empty folder. For the newest changes, which may not be finished, take `webde-git.PKGBUILD`.
2. In that folder, run this with the file's name:

   ```sh
   sudo pacman -S --needed base-devel
   makepkg -si -p webde-source.PKGBUILD
   ```

</details>

</div>

<div class="on" data-on="nixos" data-name="NixOS">

Your configuration has to be a [flake](https://wiki.nixos.org/wiki/Flakes).

1. To download WebDE instead of compiling it, add its cache to your configuration, and rebuild once:

   ```nix
   nix.settings = {
     extra-substituters = [ "https://webde.cachix.org" ];
     extra-trusted-public-keys = [ "webde.cachix.org-1:FADdyr7bGViNLDZUo6rnAEXDlGSlXSR/ayYxruooQy0=" ];
   };
   ```

2. In your `flake.nix`, add WebDE to the `inputs`, and `webde` to the arguments of `outputs`:

   ```nix
   webde.url = "github:presi300/WebDE";
   ```

3. Add these two lines to your machine's `modules`:

   ```nix
   webde.nixosModules.default
   { services.webde.enable = true; }
   ```

4. Rebuild your system.

<details>
<summary>A whole flake.nix, if you have none yet</summary>

Turn flakes on in your `configuration.nix`, and rebuild:

```nix
nix.settings.experimental-features = [ "nix-command" "flakes" ];
```

Then put this `flake.nix` next to it. Change `desk` to your machine's name, which `hostname` prints:

```nix
{
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    webde.url = "github:presi300/WebDE";
  };

  outputs = { nixpkgs, webde, ... }: {
    nixosConfigurations.desk = nixpkgs.lib.nixosSystem {
      system = "x86_64-linux";
      modules = [
        ./configuration.nix
        webde.nixosModules.default
        { services.webde.enable = true; }
      ];
    };
  };
}
```

Rebuild with `sudo nixos-rebuild switch --flake /etc/nixos#desk`.

</details>

<details>
<summary>Build it from source instead</summary>

Leave out the cache in step 1, and Nix compiles WebDE. To build your own copy of the source, use its folder
as the input:

```nix
webde.url = "git+file:///home/you/WebDE";
```

</details>

</div>

<div class="on" data-on="docker" data-name="Docker">

Apps run inside the container here, apart from the server's own apps and files.

1. In a new folder, run these commands, with a password of your own:

   ```sh
   curl -LO https://raw.githubusercontent.com/presi300/WebDE/master/contrib/docker/compose.yaml
   echo "RENDER_GID=$(stat -c %g /dev/dri/renderD128)" > .env
   echo "WEBDE_PASSWORD='at least 8 characters'" >> .env
   ```

2. Open `compose.yaml`, and list the apps you want after `WEBDE_APPS`, by the names of their Debian
   packages.
3. Start it:

   ```sh
   docker compose up -d
   ```

> [!WARNING]
> Everyone on your network can now open WebDE's login page. To keep it to the server at first, change the
> port in `compose.yaml` to `"127.0.0.1:8080:8080"`.

<details>
<summary>The server has no graphics card</summary>

Leave out the `RENDER_GID` line, and delete `devices` and `group_add` from `compose.yaml`. The processor then
draws the apps.

</details>

<details>
<summary>Build it from source instead</summary>

You need Git. In a new folder:

```sh
git clone https://github.com/presi300/WebDE
cd WebDE
docker build -f contrib/debian/Dockerfile --build-arg BASE=debian:trixie -o dist .
docker build -f contrib/docker/Dockerfile -t webde .
```

Then write `image: webde` in `compose.yaml`.

</details>

</div>

<div class="on" data-on="nix" data-name="Other Linux">

WebDE runs on any Linux with the [Nix package manager](https://nixos.org/download/). Turn flakes on for it:

```sh
mkdir -p ~/.config/nix
echo "experimental-features = nix-command flakes" >> ~/.config/nix/nix.conf
```

There's nothing to install. The next step downloads what's needed, and the first time it may compile WebDE,
which takes a while.

<details>
<summary>Build it from source instead</summary>

```sh
git clone https://github.com/presi300/WebDE
cd WebDE
```

In the next steps, run `nix run .` in this folder in place of `nix run github:presi300/WebDE`.

To work on WebDE itself, `nix develop` opens a shell with everything you need, and `cargo run --release`
builds and starts it.

</details>

<details>
<summary>If you have an NVIDIA card</summary>

WebDE runs, but without the graphics card. AMD and Intel work.

</details>

</div>

## 2. Open it

<div class="on" data-on="debian arch" data-name="Debian and Ubuntu, Arch Linux">

1. In the terminal, run:

   ```sh
   webde
   ```

2. Open the link it prints, in a browser on the same computer.
3. Choose a password. You'll need it to unlock a device that you haven't used for a while.

</div>

<div class="on" data-on="nix" data-name="Other Linux">

1. In a terminal, run:

   ```sh
   nix run github:presi300/WebDE
   ```

2. Open the link it prints, in a browser on the same computer.
3. Choose a password. You'll need it to unlock a device that you haven't used for a while.

</div>

<div class="on" data-on="nixos" data-name="NixOS">

1. Log out.
2. On the login screen, choose **WebDE** where you'd choose another desktop, and log in. WebDE fills the
   screen.
3. Choose a password. You'll need it to unlock a device that you haven't used for a while.

**Is the server somewhere without a screen?** Do step 5 first. Then run `webde --set-password` on it, and go
on with step 4.

</div>

<div class="on" data-on="debian arch nixos nix" data-name="Debian and Ubuntu, Arch Linux, NixOS, Other Linux">

![The page that asks for a new password](../images/set-password.webp)

</div>

<div class="on" data-on="docker" data-name="Docker">

1. Get a pairing code for your browser:

   ```sh
   docker compose exec webde webde --login-link --device "My laptop"
   ```

2. Open `https://localhost:8080`. The browser warns you about the certificate, because WebDE made it itself.
   Continue.
3. Enter the code under **Have a pairing code?**.

![The login page, with a pairing code typed in](../images/pairing-code.webp)

</div>

## 3. Start your first app

Click **New session** to start a desktop. A short tour shows you around, if you like. Then click **Apps** in
the bottom left corner, and choose an app.

<div class="on" data-on="debian arch docker nix" data-name="Debian and Ubuntu, Arch Linux, Docker, Other Linux">

When you're done, close the browser tab. Your apps keep running, and they're still there when you come back.

</div>

<div class="on" data-on="docker" data-name="Docker">

The apps you listed in `compose.yaml` are installed in the background, and appear here one by one.

</div>

> [!TIP]
> No sound? Click anywhere in the page. Browsers keep a page silent until you do.

## 4. Let your phone or laptop in

<div class="on" data-on="debian arch nix" data-name="Debian and Ubuntu, Arch Linux, Other Linux">

At first, only the server itself can open WebDE. Let it use your home network:

1. Go to **Settings → Remote access**, and scroll down to **Networks**.
2. Under **Serve WebDE on**, turn on your home network. Its name is often something like `enp3s0` for a cable,
   or `wlp2s0` for Wi-Fi.
3. Click **Save**.

![The home network turned on, with the Save button below](../images/networks.webp)

</div>

<div class="on" data-on="nixos" data-name="NixOS">

At first, only the server itself can open WebDE. Let it use your home network: add this to your configuration,
and rebuild.

```nix
services.webde = {
  listen = "0.0.0.0:8080";
  openFirewall = true;
};
```

</div>

<div class="on" data-on="docker" data-name="Docker">

Your network can already reach WebDE, so you only have to log the device in.

</div>

> [!WARNING]
> Anyone who logs in can use your apps and files. Only let in networks you trust, and never open WebDE to the
> internet, for example by forwarding a port in your router.

<div class="on" data-on="debian arch nixos nix" data-name="Debian and Ubuntu, Arch Linux, NixOS, Other Linux">

Then add the device:

{{#include ../parts/add-device.md}}

</div>

<div class="on" data-on="docker" data-name="Docker">

1. Get a code for it, as in step 2:

   ```sh
   docker compose exec webde webde --login-link --device "My phone"
   ```

2. On the device, open `https://`, your server's address and `:8080`, such as `https://192.168.1.20:8080`.
   Continue past the warning about the certificate.
3. Enter the code there. Ignore the links that the command prints: they only work inside the container.

</div>

## 5. Start WebDE with the computer

<div class="on" data-on="debian arch" data-name="Debian and Ubuntu, Arch Linux">

So far, WebDE runs in your terminal. To have it always ready, even before anyone logs in on the server:

1. In the terminal, stop WebDE with **Ctrl+C**. Your apps keep running.
2. Run:

   ```sh
   sudo systemctl enable --now webde@$USER
   ```

3. Reload WebDE in your browser. Your desktop is back.

</div>

<div class="on" data-on="debian" data-name="Debian and Ubuntu">

<details>
<summary>Show WebDE on the server's own screen</summary>

Choose **WebDE** on the login screen before you enter your password. In GNOME's, use the cog in the corner
after you choose your name. WebDE then fills the screen, and your other devices can still connect.

</details>

</div>

<div class="on" data-on="arch" data-name="Arch Linux">

<details>
<summary>Show WebDE on the server's own screen</summary>

Install what it needs:

```sh
sudo pacman -S sway chromium grim
```

Then choose **WebDE** on the login screen before you enter your password. WebDE fills the screen, and your
other devices can still connect.

</details>

</div>

<div class="on" data-on="nixos" data-name="NixOS">

So far, WebDE starts when you choose it on the login screen. To have it always ready, even before anyone logs
in, add this with your user name, and rebuild:

```nix
services.webde = {
  mode = "session";
  user = "you";
};
```

WebDE is then no longer on the login screen, and the server's own screen doesn't show it. To use it next to
another desktop instead, write `mode = "user"`.

</div>

<div class="on" data-on="docker" data-name="Docker">

There's nothing to do. The container starts with the computer, unless you stopped it.

</div>

<div class="on" data-on="nix" data-name="Other Linux">

So far, WebDE runs in your terminal. To have it always ready, make it a service of your user:

1. In the terminal, stop WebDE with **Ctrl+C**. Your apps keep running.
2. Create the file `~/.config/systemd/user/webde.service` with this in it:

   ```ini
   [Unit]
   Description=WebDE

   [Service]
   ExecStart=/bin/sh -lc 'exec nix run github:presi300/WebDE'
   Restart=on-failure
   KillMode=process

   [Install]
   WantedBy=default.target
   ```

3. Start it, and let it run without anyone logged in:

   ```sh
   systemctl --user enable --now webde
   sudo loginctl enable-linger $USER
   ```

</div>

## 6. Use WebDE away from home

With a VPN, your devices reach the server from anywhere, and nobody else does. **Tailscale** is the easiest: it
needs no changes to your router, and browsers trust its certificate. If you already use **WireGuard**, or a VPN
based on it, take that.

### With Tailscale

<div class="on" data-on="debian nix" data-name="Debian and Ubuntu, Other Linux">

1. On the server, install Tailscale:

   ```sh
   curl -fsSL https://tailscale.com/install.sh | sh
   ```

</div>

<div class="on" data-on="arch" data-name="Arch Linux">

1. On the server, install and start Tailscale:

   ```sh
   sudo pacman -S tailscale
   sudo systemctl enable --now tailscaled
   ```

</div>

<div class="on" data-on="debian arch nix" data-name="Debian and Ubuntu, Arch Linux, Other Linux">

2. In WebDE, go to **Settings → Remote access**, and follow the steps under **Tailscale**. Each one gets a mark
   when it's done. They log the server in, get the certificate and let WebDE use the network.
3. Install [Tailscale](https://tailscale.com/download) on your phone or laptop, and log in with the same
   account.
4. There, open the address that WebDE shows after the last step. Log in once more, because it's a new address.

</div>

<div class="on" data-on="nixos" data-name="NixOS">

1. Add this with your user name, and rebuild:

   ```nix
   services.webde.tailscale = {
     enable = true;
     operator = "you";
   };
   ```

2. In WebDE, go to **Settings → Remote access**, and follow the steps that are still open under **Tailscale**.
   They log the server in and get the certificate.
3. Install [Tailscale](https://tailscale.com/download) on your phone or laptop, and log in with the same
   account.
4. There, open the address that WebDE shows after the last step. Log in once more, because it's a new address.

</div>

<div class="on" data-on="docker" data-name="Docker">

1. Install Tailscale on the server itself, not in the container, and log it in:

   ```sh
   curl -fsSL https://tailscale.com/install.sh | sh
   sudo tailscale up
   ```

2. Get the server's address in your Tailscale network:

   ```sh
   tailscale ip -4
   ```

3. Install [Tailscale](https://tailscale.com/download) on your phone or laptop, and log in with the same
   account.
4. There, open `https://`, that address and `:8080`. Log in with a new code, as in step 4 above.

The warning about the certificate stays, because WebDE can't manage Tailscale from inside the container.

</div>

### With WireGuard

You need a WireGuard network already, for example one that your router provides, and a configuration file from
it for the server. Your phone or laptop needs one of its own.

Open the server's file in a text editor first:

- Under `AllowedIPs`, there should only be the VPN's own addresses, such as `10.0.0.0/24`. With `0.0.0.0/0`, all of
  the server's traffic goes through the VPN.
- Delete the line that starts with `DNS`, if there is one. The server doesn't need it.

Then connect the server:

<div class="on" data-on="debian" data-name="Debian and Ubuntu">

1. Install WireGuard on the server:

   ```sh
   sudo apt install wireguard
   ```

2. Save the file as `/etc/wireguard/wg0.conf`, and connect now and at every start:

   ```sh
   sudo chmod 600 /etc/wireguard/wg0.conf
   sudo systemctl enable --now wg-quick@wg0
   ```

3. In WebDE, go to **Settings → Remote access → Networks**. Under **Serve WebDE on**, turn on `wg0`, and click
   **Save**.
4. Go to **Settings → Devices & login → Add a device**, and create a link. On your phone or laptop, connect to
   the VPN, and open the link with the server's VPN address.

<details>
<summary>Do it in WebDE instead, if the server uses NetworkManager</summary>

Most Linux desktops do. In **Settings → Remote access → VPNs**:

1. Click **Import a WireGuard file…**, and choose the file.
2. Click **Connect** next to it, turn on **Serve WebDE**, and click **Save**.
3. To connect at every start, run this in a terminal with the name of your file:

   ```sh
   nmcli connection modify wg0 connection.autoconnect yes
   ```

</details>

</div>

<div class="on" data-on="arch" data-name="Arch Linux">

1. Install WireGuard on the server:

   ```sh
   sudo pacman -S wireguard-tools
   ```

2. Save the file as `/etc/wireguard/wg0.conf`, and connect now and at every start:

   ```sh
   sudo chmod 600 /etc/wireguard/wg0.conf
   sudo systemctl enable --now wg-quick@wg0
   ```

3. In WebDE, go to **Settings → Remote access → Networks**. Under **Serve WebDE on**, turn on `wg0`, and click
   **Save**.
4. Go to **Settings → Devices & login → Add a device**, and create a link. On your phone or laptop, connect to
   the VPN, and open the link with the server's VPN address.

<details>
<summary>Do it in WebDE instead, if the server uses NetworkManager</summary>

Most Linux desktops do. In **Settings → Remote access → VPNs**:

1. Click **Import a WireGuard file…**, and choose the file.
2. Click **Connect** next to it, turn on **Serve WebDE**, and click **Save**.
3. To connect at every start, run this in a terminal with the name of your file:

   ```sh
   nmcli connection modify wg0 connection.autoconnect yes
   ```

</details>

</div>

<div class="on" data-on="nix" data-name="Other Linux">

1. Install WireGuard on the server. The package is called `wireguard-tools` on most systems.

2. Save the file as `/etc/wireguard/wg0.conf`, and connect now and at every start:

   ```sh
   sudo chmod 600 /etc/wireguard/wg0.conf
   sudo systemctl enable --now wg-quick@wg0
   ```

3. In WebDE, go to **Settings → Remote access → Networks**. Under **Serve WebDE on**, turn on `wg0`, and click
   **Save**.
4. Go to **Settings → Devices & login → Add a device**, and create a link. On your phone or laptop, connect to
   the VPN, and open the link with the server's VPN address.

<details>
<summary>Do it in WebDE instead, if the server uses NetworkManager</summary>

Most Linux desktops do. In **Settings → Remote access → VPNs**:

1. Click **Import a WireGuard file…**, and choose the file.
2. Click **Connect** next to it, turn on **Serve WebDE**, and click **Save**.
3. To connect at every start, run this in a terminal with the name of your file:

   ```sh
   nmcli connection modify wg0 connection.autoconnect yes
   ```

</details>

</div>

<div class="on" data-on="nixos" data-name="NixOS">

1. Save the file as `/etc/wireguard/wg0.conf`, and let only root read it with
   `sudo chmod 600 /etc/wireguard/wg0.conf`.
2. Add this to your configuration, and rebuild:

   ```nix
   networking.wg-quick.interfaces.wg0.configFile = "/etc/wireguard/wg0.conf";
   networking.firewall.interfaces.wg0.allowedTCPPorts = [ 8080 ];
   services.webde.networks = [ "wg0" ];
   ```

   If you also use Tailscale, write `[ "wg0" "tailscale0" ]`.
3. Go to **Settings → Devices & login → Add a device**, and create a link. On your phone or laptop, connect to
   the VPN, and open the link with the server's VPN address.

</div>

<div class="on" data-on="docker" data-name="Docker">

1. Set WireGuard up on the server itself, not in the container. On Debian or Ubuntu, install it with
   `sudo apt install wireguard`.
2. Save the file as `/etc/wireguard/wg0.conf`, and connect now and at every start:

   ```sh
   sudo chmod 600 /etc/wireguard/wg0.conf
   sudo systemctl enable --now wg-quick@wg0
   ```

3. On your phone or laptop, connect to the VPN. Open `https://`, the server's VPN address and `:8080`, and log in
   with a new code, as in step 4 above.

</div>

<details>
<summary>NetBird and other VPNs based on WireGuard</summary>

Connect the server and your device with the VPN's own program. Then let WebDE use it like a home network, as in
step 4: it appears in the same list, often as `wt0` for NetBird.

</details>

<div class="on" data-on="debian arch nix" data-name="Debian and Ubuntu, Arch Linux, Other Linux">

<details>
<summary>Scrolling stutters from afar</summary>

Linux slows a connection down after each pause. To turn that off for the whole server:

```sh
echo 'net.ipv4.tcp_slow_start_after_idle = 0' | sudo tee /etc/sysctl.d/60-webde.conf
sudo sysctl --system
```

</details>

</div>

## If something doesn't work

<details>
<summary>The page doesn't open on the other device</summary>

- The address has to begin with `https://` and end with `:8080`.
- Both devices have to be on the same network, or both connected to the VPN. Guest Wi-Fi is often kept apart.
- Try the other addresses below the QR code.
- Check that the server's firewall lets WebDE through. With `ufw`, run `sudo ufw allow 8080/tcp`. On NixOS, set
  `services.webde.openFirewall = true;`.

</details>

<div class="on" data-on="debian arch nixos nix" data-name="Debian and Ubuntu, Arch Linux, NixOS, Other Linux">

<details>
<summary>The link has expired</summary>

Links work once, for 10 minutes. Create a new one. If no device is logged in any more, use a terminal on the
server:

```sh
webde --login-link                          # for a browser on the server
webde --login-link --device "My laptop"     # for another device
```

</details>

</div>

<div class="on" data-on="nix" data-name="Other Linux">

With Nix, write `nix run github:presi300/WebDE --` in place of `webde` in these commands.

</div>

<div class="on" data-on="docker" data-name="Docker">

<details>
<summary>The code has expired</summary>

Codes work once, for 10 minutes. Get a new one as in step 2.

</details>

</div>

<div class="on" data-on="debian arch" data-name="Debian and Ubuntu, Arch Linux">

<details>
<summary>The server has no screen</summary>

Connect to it over SSH, and run `webde --menuconfig` in place of steps 2, 4 and 5. In this menu you can set the
password, turn on a network, open the firewall and start WebDE with the computer. Then get a link for your device:

```sh
webde --login-link --device "My laptop"
```

</details>

</div>

<div class="on" data-on="debian arch" data-name="Debian and Ubuntu, Arch Linux">

<details>
<summary>A game controller isn't recognised</summary>

When WebDE starts with the computer, your user has to be in the `input` group. Your programs can then also read the
server's own keyboards. Run this, and restart the computer:

```sh
sudo usermod -aG input $USER
```

</details>

</div>

<div class="on" data-on="arch" data-name="Arch Linux">

<details>
<summary>pacman refuses to update ffmpeg</summary>

WebDE only runs with the FFmpeg it was built with. Look for a newer `webde-bin` in the releases, and install it. If
there's none yet, wait with the update. If you built WebDE from source, build it again.

</details>

</div>

## Update WebDE

<div class="on" data-on="debian" data-name="Debian and Ubuntu">

Updates aren't automatic. Download the new `.deb` and install it as in step 1. Then choose **Settings → System →
Restart WebDE**. Your apps keep running.

</div>

<div class="on" data-on="arch" data-name="Arch Linux">

Updates aren't automatic. Download the new `webde-bin` and install it as in step 1. Then choose **Settings → System →
Restart WebDE**. Your apps keep running.

</div>

<div class="on" data-on="nixos" data-name="NixOS">

In the folder with your `flake.nix`, run this, and rebuild:

```sh
nix flake update webde
```

If you start WebDE from the login screen, log out and in again.

</div>

<div class="on" data-on="docker" data-name="Docker">

> [!WARNING]
> This closes all apps in WebDE. Save your work first. Your files and settings stay.

```sh
docker compose pull
docker compose up -d
```

</div>

<div class="on" data-on="nix" data-name="Other Linux">

Download the new version, and then restart WebDE. Your apps keep running.

```sh
nix build --refresh --no-link github:presi300/WebDE
systemctl --user restart webde
```

If WebDE runs in a terminal, stop it with **Ctrl+C** there and start it again in place of the second line.

</div>

<div class="on" data-on="debian arch nixos nix" data-name="Debian and Ubuntu, Arch Linux, NixOS, Other Linux">

A desktop that's open during the update stays on the old version. When it suits you, end that session and start a
new one.

</div>
