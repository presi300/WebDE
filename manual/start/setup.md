<!-- covers: docs/guide/install.md, docs/guide/nixos.md, docs/guide/docker.md, docs/guide/vpn.md -->

# Installation and setup

On this page, you install WebDE, open it, let your phone or laptop in, and reach it from anywhere. The
computer that WebDE runs on is called the **server**, but any PC will do.

<p class="systems" data-question="What does the server run?"><a href="#debian">Debian or Ubuntu</a> <a href="#arch">Arch Linux</a> <a href="#nixos">NixOS</a> <a href="#docker">Docker</a> <a href="#linux">Fedora, openSUSE or another Linux</a> <a href="#nix">Any Linux, with Nix</a></p>

Your choice only changes steps 1 and 2. The rest is the same for everyone.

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

<div class="on" data-on="linux" data-name="Fedora, openSUSE and others">

There's no ready-made package for these systems, so you build WebDE from its source. That takes a few minutes
and about 3 GB of space. Run everything as your own user.

1. Install what WebDE needs, for building and for running.

   **On Fedora**, where FFmpeg with all its video formats comes from [RPM Fusion](https://rpmfusion.org):

   ```sh
   sudo dnf install https://download1.rpmfusion.org/free/fedora/rpmfusion-free-release-$(rpm -E %fedora).noarch.rpm
   sudo dnf install --allowerasing git cargo clang cmake nasm nodejs npm pkgconf-pkg-config \
     ffmpeg-devel libdrm-devel mesa-libgbm-devel pipewire-devel libxkbcommon-devel \
     xorg-x11-server-Xwayland pulseaudio-utils dbus-daemon fontconfig curl
   ```

   **On openSUSE Tumbleweed**, where it comes from [Packman](https://en.opensuse.org/Additional_package_repositories#Packman):

   ```sh
   sudo zypper addrepo -cfp 90 https://ftp.gwdg.de/pub/linux/misc/packman/suse/openSUSE_Tumbleweed/Essentials packman
   sudo zypper dup --from packman --allow-vendor-change
   sudo zypper install git cargo clang cmake nasm npm-default pkgconf-pkg-config \
     ffmpeg-8-libavcodec-devel ffmpeg-8-libavfilter-devel ffmpeg-8-libswscale-devel \
     libdrm-devel libgbm-devel pipewire-devel libxkbcommon-devel \
     xwayland pulseaudio-utils dbus-1-daemon fontconfig curl
   ```

2. Download WebDE and build it:

   ```sh
   git clone https://github.com/presi300/WebDE
   cd WebDE
   cargo build --release --locked
   ```

3. Install it:

   ```sh
   sudo contrib/install.sh target/release/webde /
   sudo systemctl daemon-reload
   ```

Keep the `WebDE` folder. It makes the next update faster.

<details>
<summary>On another distribution</summary>

Steps 2 and 3 are the same everywhere. For step 1, look for these in your system's packages:

- **To build it:** Git, a C compiler, Clang, CMake, NASM, `pkg-config`, Rust 1.99 or newer and Node.js 22.12 or
  newer. If your system's Rust is older, get it from [rustup.rs](https://rustup.rs).
- **Libraries,** with their development files: FFmpeg 7.1 or newer (`libavcodec`, `libavfilter` and `libswscale`,
  with x264 and Opus), libdrm, libgbm, PipeWire and libxkbcommon.
- **To run it:** Xwayland, `dbus-daemon`, `pactl` (from PulseAudio's tools), `fc-list` (from Fontconfig) and
  `curl`.

Only Fedora 45 and openSUSE Tumbleweed have been tried. It can't be built on these:

- **Ubuntu 24.04, Linux Mint 22** and others based on them: their FFmpeg is too old. Choose **Docker** or
  **Any Linux, with Nix** at the top of this page.
- **Systems that don't let you change `/usr`,** such as Fedora Silverblue and Bazzite: choose **Docker**.

Without systemd, WebDE runs, but step 5 doesn't apply.

</details>

<details>
<summary>Let an AMD or Intel card encode the video on Fedora</summary>

Fedora's own drivers leave this out. Without it, the processor does the work. For AMD:

```sh
sudo dnf install mesa-va-drivers-freeworld
```

For Intel:

```sh
sudo dnf install https://download1.rpmfusion.org/nonfree/fedora/rpmfusion-nonfree-release-$(rpm -E %fedora).noarch.rpm
sudo dnf install intel-media-driver
```

</details>

<details>
<summary>Remove it again</summary>

```sh
sudo systemctl disable --now webde@$USER
sudo rm /usr/bin/webde /usr/bin/webde-session \
  /usr/lib/systemd/system/webde@.service /usr/lib/systemd/user/webde.service \
  /usr/share/wayland-sessions/webde.desktop /usr/lib/udev/rules.d/60-webde-uinput.rules \
  /usr/share/man/man1/webde.1.gz
```

</details>

</div>

<div class="on" data-on="nix" data-name="Any Linux, with Nix">

You need the [Nix package manager](https://nixos.org/download/). Turn flakes on for it:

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

</div>

<details>
<summary>If you have an NVIDIA card</summary>

WebDE hasn't been tested on NVIDIA yet. It should work with a recent card and a recent version of NVIDIA's own
driver: the card then encodes the video through Vulkan. If it can't, the processor does it instead.

To see which one it is, play a video in WebDE, and look under **Video encoder** in **Settings → Streaming**. We'd
like to [hear about it](https://github.com/presi300/WebDE/issues), whether it works or not.

<div class="on" data-on="nix" data-name="Any Linux, with Nix">

Programs from Nix don't find NVIDIA's driver by themselves. Without it, the processor does everything. Home Manager
can set it up with
[`targets.genericLinux.gpu`](https://nix-community.github.io/home-manager/).

</div>

</details>

## 2. Open it

<div class="on" data-on="debian arch linux" data-name="Debian and Ubuntu, Arch Linux, Fedora, openSUSE and others">

1. In the terminal, run:

   ```sh
   webde
   ```

2. Open the link it prints, in a browser on the same computer.
3. Choose a password. You'll need it to unlock a device that you haven't used for a while.

</div>

<div class="on" data-on="nix" data-name="Any Linux, with Nix">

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

<div class="on" data-on="debian arch nixos linux nix" data-name="Debian and Ubuntu, Arch Linux, NixOS, Fedora, openSUSE and others, Any Linux, with Nix">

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

From here on, the page is the same for every system. Where one needs something else, it says so right there.

> [!TIP]
> Some steps use the command `webde`. On two systems, write this in its place:
>
> - **Docker:** `docker compose exec webde webde`
> - **Nix on another Linux:** `nix run github:presi300/WebDE --`

## 3. Start your first app

Click **New session** to start a desktop. A short tour shows you around, if you like. Then click **Apps** in
the bottom left corner, and choose an app.

You can close the browser tab at any time. Your apps keep running, and they're still there when you come back.
Only if you started WebDE from the server's login screen, logging out there ends them.

In Docker, the apps you listed in `compose.yaml` are installed in the background, and appear one by one.

No sound? Click anywhere in the page. Browsers keep a page silent until you do.

## 4. Let your phone or laptop in

> [!WARNING]
> Anyone who logs in can use your apps and files. Only let in networks you trust, and never open WebDE to the
> internet, for example by forwarding a port in your router.

### Let WebDE use your home network

At first, only the server itself can open WebDE. **In Docker,** your network can already reach it, so skip this part.

1. **On NixOS,** open the firewall first. Add this to your configuration, and rebuild:

   ```nix
   services.webde.openFirewall = true;
   ```

2. In WebDE, go to **Settings → Remote access**, and scroll down to **Networks**.
3. Under **Serve WebDE on**, turn on your home network. Its name is often something like `enp3s0` for a cable,
   or `wlp2s0` for Wi-Fi.
4. Click **Save**.

![The home network turned on, with the Save button below](../images/networks.webp)

### Add the device

{{#include ../parts/add-device.md}}

**In Docker,** the link and the QR code don't work, because they contain the container's own address. On the device,
open `https://`, the server's address and `:8080`, such as `https://192.168.1.20:8080`. Then enter the pairing code
under **Have a pairing code?**.

## 5. Start WebDE with the computer

Then your desktop is always ready, even before anyone logs in on the server. If WebDE runs in a terminal, stop it
there first, with **Ctrl+C**. Your apps keep running.

- **Debian, Ubuntu, Arch Linux, Fedora, openSUSE and others:** run this, and reload WebDE in your browser.

  ```sh
  sudo systemctl enable --now webde@$USER
  ```

- **NixOS:** add this with your user name, and rebuild. WebDE is then no longer a choice on the login screen.

  ```nix
  services.webde = {
    mode = "session";
    user = "you";
  };
  ```

- **Docker:** there's nothing to do. The container starts with the computer, unless you stopped it.
- **With Nix on another Linux:** make WebDE a service of your user, as below.

<details>
<summary>The service for Nix on another Linux</summary>

1. Create the file `~/.config/systemd/user/webde.service` with this in it:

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

2. Start it, and let it run without anyone logged in:

   ```sh
   systemctl --user enable --now webde
   sudo loginctl enable-linger $USER
   ```

</details>

<details>
<summary>Show WebDE on the server's own screen</summary>

Choose **WebDE** on the login screen before you enter your password. In GNOME's, use the cog in the corner after you
choose your name. WebDE then fills the screen, and your other devices can still connect.

- **Debian, Ubuntu and NixOS:** everything it needs is there already.
- **Arch Linux, Fedora, openSUSE and others:** install `sway`, `chromium` and `grim` first.
- **Docker, and Nix on another Linux:** WebDE isn't on the login screen there. Open it in a browser instead.

</details>

## 6. Use WebDE away from home

With a VPN, your devices reach the server from anywhere, and nobody else does. **Tailscale** is the easiest: it
needs no changes to your router, and browsers trust its certificate. If you already use **WireGuard**, or a VPN
based on it, take that.

### With Tailscale

1. Install Tailscale on the server:

   - **Debian, Ubuntu, Fedora, openSUSE and most others,** also with Docker or Nix:

     ```sh
     curl -fsSL https://tailscale.com/install.sh | sh
     ```

   - **Arch Linux:**

     ```sh
     sudo pacman -S tailscale
     sudo systemctl enable --now tailscaled
     ```

   - **NixOS:** add this with your user name, and rebuild:

     ```nix
     services.webde.tailscale = {
       enable = true;
       operator = "you";
     };
     ```

2. In WebDE, go to **Settings → Remote access**, and follow the steps under **Tailscale**. Each one gets a mark
   when it's done. They log the server in, get the certificate and let WebDE use the network.
3. Install [Tailscale](https://tailscale.com/download) on your phone or laptop, and log in with the same
   account.
4. There, open the address that WebDE shows after the last step. Log in once more, because it's a new address.

**In Docker,** WebDE can't manage Tailscale, so two of the steps are different, and the warning about the certificate
stays:

- **Step 2:** run `sudo tailscale up` on the server, not in the container. Then `tailscale ip -4` shows its address.
- **Step 4:** open `https://`, that address and `:8080`, and enter a new pairing code.

### With WireGuard

You need a WireGuard network already, for example one that your router provides, and a configuration file from
it for the server. Your phone or laptop needs one of its own.

1. Open the server's file in a text editor:

   - Under `AllowedIPs`, there should only be the VPN's own addresses, such as `10.0.0.0/24`. With `0.0.0.0/0`, all
     of the server's traffic goes through the VPN.
   - Delete the line that starts with `DNS`, if there is one. The server doesn't need it.

2. In the folder with the file, run this with the file's name. It puts a copy where only root can read it:

   ```sh
   sudo install -D -m 600 server.conf /etc/wireguard/wg0.conf
   ```

3. Install WireGuard on the server, and connect now and at every start:

   - **Most systems,** also with Docker: install the package `wireguard` on Debian and Ubuntu, or `wireguard-tools` on
     Arch Linux, Fedora, openSUSE and others. Then run:

     ```sh
     sudo systemctl enable --now wg-quick@wg0
     ```

   - **NixOS:** add this, and rebuild:

     ```nix
     networking.wg-quick.interfaces.wg0.configFile = "/etc/wireguard/wg0.conf";
     services.webde.openFirewall = true;
     ```

4. In WebDE, go to **Settings → Remote access → Networks**. Under **Serve WebDE on**, turn on `wg0`, and click
   **Save**. In Docker, leave this step out.
5. On your phone or laptop, connect to the VPN. Then [add it](#add-the-device) as in step 4 of this page, but with the
   server's VPN address.

<details>
<summary>Connect in WebDE's settings instead, if the server uses NetworkManager</summary>

Most Linux desktops do. This isn't possible in Docker. In **Settings → Remote access → VPNs**:

1. Click **Import a WireGuard file…**, and choose the file.
2. Click **Connect** next to it, turn on **Serve WebDE**, and click **Save**.
3. To connect at every start, run this in a terminal with the name of your file:

   ```sh
   nmcli connection modify wg0 connection.autoconnect yes
   ```

</details>

<details>
<summary>NetBird and other VPNs based on WireGuard</summary>

Connect the server and your device with the VPN's own program. Then let WebDE use it
[like your home network](#let-webde-use-your-home-network). It appears in the same list, often as `wt0` for NetBird.

</details>

### Keep scrolling smooth

From afar, scrolling can stutter at first, because Linux slows a connection down after each pause.

- **NixOS and Docker:** this is already turned off for you.
- **All other systems:** turn it off for the whole server with:

  ```sh
  echo 'net.ipv4.tcp_slow_start_after_idle = 0' | sudo tee /etc/sysctl.d/60-webde.conf
  sudo sysctl --system
  ```

## If something doesn't work

<details>
<summary>The page doesn't open on the other device</summary>

- The address has to begin with `https://` and end with `:8080`.
- Both devices have to be on the same network, or both connected to the VPN. Guest Wi-Fi is often kept apart.
- Try the other addresses below the QR code.
- The server's firewall has to let WebDE through:
  - **With `ufw`,** as on Ubuntu: `sudo ufw allow 8080/tcp`
  - **With `firewalld`,** as on Fedora and openSUSE: `sudo firewall-cmd --permanent --add-port=8080/tcp`, and then
    `sudo firewall-cmd --reload`
  - **On NixOS:** `services.webde.openFirewall = true;`

</details>

<details>
<summary>The link or code has expired</summary>

They work once, for 10 minutes. Create a new one. If no device is logged in any more, use a terminal on the server:

```sh
webde --login-link                          # for a browser on the server
webde --login-link --device "My laptop"     # for another device, and always in Docker
```

</details>

<details>
<summary>The server has no screen</summary>

Connect to it over SSH, and run `webde --menuconfig`. In this menu you can set the password, turn on a network, open the
firewall and start WebDE with the computer. Then get a link for your device:

```sh
webde --login-link --device "My laptop"
```

- **On NixOS,** put the settings from steps 4 and 5 in your configuration instead, and set the password with
  `webde --set-password`.
- **In Docker,** you don't need the menu. The password is in `.env`, and the network is open.
- **With Nix on another Linux,** create the service from step 5 yourself. The menu does the rest.

</details>

<details>
<summary>A game controller isn't recognised</summary>

If the controller is connected to your phone or laptop, press one of its buttons while WebDE is open. If WebDE starts
with the computer, it also needs permission to pass the controller on:

- **NixOS:** it has this already.
- **Debian, Ubuntu, Arch Linux, Fedora, openSUSE and others:** add your user to the `input` group, and restart the
  computer. Your programs can then also read the server's own keyboards.

  ```sh
  sudo usermod -aG input $USER
  ```

- **With Nix on another Linux:** do the same, but run this first:

  ```sh
  echo 'KERNEL=="uinput", GROUP="input", MODE="0660", OPTIONS+="static_node=uinput"' | sudo tee /etc/udev/rules.d/60-webde-uinput.rules
  ```

- **Docker:** in `compose.yaml`, add `/dev/uinput` under `devices`, and under `group_add` the number that
  `stat -c %g /dev/uinput` prints. Then run `docker compose up -d`.

</details>

<details>
<summary>WebDE no longer starts after a system update</summary>

WebDE only runs with the FFmpeg it was built with. This concerns systems that get new versions all the time, such as Arch
Linux, Fedora and openSUSE:

- **If you built it yourself,** build and install it again.
- **If you installed `webde-bin` on Arch Linux,** `pacman` refuses the FFmpeg update instead. Look for a newer `webde-bin`
  in the releases. If there's none yet, wait with the update.

</details>

## Update WebDE

Updates aren't automatic.

| System | Get the new version | Then |
|---|---|---|
| **Debian, Ubuntu** | Download the new `.deb`, and install it as in step 1. | Restart WebDE |
| **Arch Linux** | Download the new `webde-bin`, and install it as in step 1. | Restart WebDE |
| **Fedora, openSUSE and others** | Run `git pull` in the `WebDE` folder. Then build and install it as in step 1. | Restart WebDE |
| **NixOS** | Run `nix flake update webde` in the folder with your `flake.nix`, and rebuild. | Log out and in, if you start WebDE from the login screen |
| **Docker** | Run `docker compose pull`. | Run `docker compose up -d` |
| **Nix on another Linux** | Run `nix build --refresh --no-link github:presi300/WebDE`. | Run `systemctl --user restart webde`. In a terminal, stop WebDE with **Ctrl+C** and start it again |

To restart WebDE, choose **Settings → System → Restart WebDE**. Your apps keep running. A desktop that's open during
the update stays on the old version. When it suits you, end that session and start a new one.

> [!WARNING]
> In Docker, an update closes all apps in WebDE. Save your work first. Your files and settings stay.

## Remove WebDE

End your sessions first: click **Sessions** in the bar, then the three dots next to each one, and **End session…**. If WebDE
starts with the computer, turn that off. On NixOS and in Docker, that isn't needed.

```sh
sudo systemctl disable --now webde@$USER
```

Then remove it:

| System | How |
|---|---|
| **Debian, Ubuntu** | `sudo apt remove webde` |
| **Arch Linux** | `sudo pacman -Rs webde-bin` |
| **Fedora, openSUSE and others** | the commands under "Remove it again" in step 1 |
| **NixOS** | Take the WebDE lines out of your configuration, and rebuild. |
| **Docker** | `docker compose down` in the folder with `compose.yaml`. Your files stay. To delete them too, add `--volumes`. They can't be brought back. |
| **Nix on another Linux** | It isn't installed. If you made the service, run `systemctl --user disable --now webde` in place of the command above, and delete its file. |

Your settings stay in `~/.config/webde`, and the logs in `~/.local/state/webde`. Delete those folders if you don't want them
any more.
