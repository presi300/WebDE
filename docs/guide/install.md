# Installing WebDE

This page covers installing WebDE with Nix, on Debian and Ubuntu, on Arch Linux, and from source on
Fedora, openSUSE and other systems. It also covers the
kiosk, which shows WebDE on the server's own screen. NixOS has [a page of its own](nixos.md), and so
has [WebDE in Docker](docker.md).

## With Nix

The flake provides the WebDE package (`packages.webde`, which is also the default), a NixOS module
(`nixosModules.default`) and an overlay (`overlays.default`, which adds `pkgs.webde`).

```sh
nix run github:presi300/WebDE        # try it (or `nix run .` in a checkout)
nix build .#webde                    # ./result/bin/webde
nix build .#webde-server             # without the built-in shell (serves one from shell_dir)
nix build .#webde-shell              # only the default shell's files
```

In a git checkout, a flake only includes files that git knows about. Run `git add` on new files
before you build, or build with `nix build path:.#webde`.

### Downloading instead of compiling

Each commit on `master` is built automatically and added to a [Cachix](https://www.cachix.org)
cache. To let Nix download WebDE from there, run `cachix use webde` (from `nixpkgs#cachix`). On
NixOS, [add the cache to your configuration](nixos.md#1-add-the-download-cache) instead.

The cache only contains WebDE as built with the nixpkgs version in its own `flake.lock`. If you use
`inputs.webde.inputs.nixpkgs.follows` or the overlay, Nix compiles WebDE.

## On NixOS

See [WebDE on NixOS](nixos.md): the installation step by step, the login screen, use from other
devices, Stylix, and the module's options.

## The kiosk: WebDE on the server's own screen

The kiosk's browser has no tabs or address bar. The page goes full screen at the first click or key
press, so that shortcuts such as Ctrl+W reach apps. Games use the controllers connected to the
server directly.

The kiosk has its own settings, which only appear when it's running and apply immediately. They're
kept in the `[kiosk]` section of the config file.

- **Settings → Displays & input:**
  - Mouse and touchpad: acceleration, speed, scrolling and tap to click.
  - Keyboard: the layout for typing in WebDE itself, and key repeat.
  - Each screen: resolution, refresh rate, scale, variable refresh rate, and whether it's on.
- **Settings → Keyboard shortcuts → Kiosk shortcuts**, below WebDE's own shortcuts: keys that the
  kiosk handles before WebDE does. They can log out, turn the screen off or on, or run a command. By
  default, Ctrl+Alt+BackSpace logs out.

### How the settings reach sway

The login's WebDE (`WEBDE_LOGIN_SESSION`) writes the settings as a sway configuration snippet,
`$XDG_RUNTIME_DIR/webde-kiosk.conf`, which the kiosk's sway includes. It then reloads sway through
`$XDG_RUNTIME_DIR/webde-kiosk.sock`.

Screenshots of the kiosk's screen use the same connection: sway runs `grim`. The NixOS session
package includes it. On other systems, install it yourself. Without it, you can only capture windows
in the kiosk.

## Without NixOS

### The setup menu

`webde --menuconfig` opens a menu in the terminal, for what the module's options do on NixOS. Run it
as your own user, not as root:

- **How WebDE starts:** by hand or from the login screen, alongside your desktop when you log in, or
  as a service when the computer starts.
- **Password, Network and Tailscale:** including the firewall (`ufw` or `firewalld`) and logging this
  computer in to Tailscale.
- **Everything else:** apps, streaming, hardware, and every other [setting](options.md) by its name.

Nothing changes while you're in the menu. Press **S** to see every setting and command first, and
then **Enter** to save. Commands that need root use `sudo` or `doas`, which asks for your password.
The settings go to your `config.toml`, the same file that Settings uses. If WebDE runs as a service,
the menu restarts it. Your apps keep running.

On NixOS, you can change settings in the menu, but not the system: a rebuild would undo it. For
those, it names the module's option.

### The login screen

On Debian, Ubuntu and Arch Linux, the packages add WebDE to the login screen. On other
systems, you can add the same session yourself:

1. Put `webde` and [contrib/webde-session](../../contrib/webde-session), a single script, on the
   `PATH`.
2. Put [contrib/webde.desktop](../../contrib/webde.desktop) in `/usr/share/wayland-sessions`.
3. Install `sway`, `curl` and a Chromium-based browser. For screenshots of the kiosk's screen, also
   install `grim`.

### The Nix package on other systems

The Nix package includes the programs that WebDE runs itself: Xwayland, dbus-daemon, the PulseAudio
tools and `fc-list`. Programs on your own `PATH` are used first.

It looks for GPU drivers in `/run/opengl-driver`, where NixOS keeps them. On systems without that
folder, `nix run github:presi300/WebDE` provides Mesa's drivers (AMD and Intel) for WebDE itself,
while apps use your system's drivers.

NVIDIA's own driver, and a package installed with `nix profile install`, need
`/run/opengl-driver`, which Home Manager's `targets.genericLinux.gpu` can set up. Without it, WebDE
runs without the GPU. A WebDE that wasn't built with Nix, such as the packages or
[one from source](#from-source-without-nix), uses the system's drivers and doesn't need this. On
either, NVIDIA is [untested](limitations.md#gpus).

## On Debian and Ubuntu

Each release has `.deb`s for **Debian 13** and **Ubuntu 26.04**, for 64-bit PCs (`amd64`) and
[64-bit ARM](limitations.md#arm) (`arm64`). Each only works on the distribution it's made for. Download the right one from the
release's page, and then run:

```sh
sudo apt install ./webde-*.deb
webde                                # prints a login link; open it in a browser on this machine
```

To choose how WebDE starts, who can reach it and more, use [the setup menu](#the-setup-menu):

```sh
webde --menuconfig
```

To start WebDE at boot for the user `you` without the menu:

```sh
sudo systemctl enable --now webde@you
webde --login-link                   # run this as that user
```

By default, WebDE is only available on the machine itself. To change this or any other
[option](options.md), run `sudo systemctl edit webde@you` and set an environment variable:

```ini
[Service]
Environment=WEBDE_LISTEN=0.0.0.0:8080
```

- **Game controllers** work for whoever is logged in at the machine. For the service, add its user
  to the `input` group with `sudo usermod -aG input you`, and then restart the service. This also
  lets that user's programs read the keyboards connected to the machine.
- **On a server without a screen**, you can leave out the kiosk's programs and other extras: `sudo
  apt install --no-install-recommends ./webde-….deb`. Without a graphics driver (`libgl1-mesa-dri`),
  the processor draws the apps. Without `va-driver-all`, it also encodes the video.
- **Updates** aren't automatic. Install the next release's `.deb` the same way.

### On the login screen of Debian and Ubuntu

The `.deb` also adds **WebDE** to the login screen. Choose it there before you enter your password.
In GDM, use the cog in the corner after you choose your name. WebDE then runs as your user and fills
that machine's screen, [as on NixOS](nixos.md#webde-on-the-login-screen). Other devices can connect at the
same time. **Log out** ends the login.

WebDE is shown by a Chromium-based browser on `sway`, which `apt` installs together with WebDE. On
Ubuntu, the browser is the Chromium snap. If you have several browsers, WebDE uses the first one it
finds of Chromium, Chrome, Brave, Edge and Vivaldi.

To use another browser, let other devices connect, or run WebDE without showing it on that machine,
use `webde --menuconfig`, and then log in again.

- **If you return to the login screen immediately**, run `journalctl -b | grep webde-session` to see
  what was missing.
- **If `webde@you` is already running**, the login shows that WebDE instead of starting another.
- **In a virtual machine** with Debian 13, the screen can stay blank unless 3D acceleration is
  turned on for the machine.
- So far, this has only been tested in virtual machines, not with physical graphics cards and
  screens.

## On Arch Linux

Each release has a package for 64-bit PCs, `webde-bin`. Download it from the
[releases](https://github.com/presi300/WebDE/releases), and then run:

```sh
sudo pacman -U ./webde-bin-*.pkg.tar.zst
webde                                # prints a login link; open it in a browser on this machine
```

It has the same files as the [`.deb`](#on-debian-and-ubuntu), so its setup, service and login screen
work the same way. For the login screen, also install `sway` and `chromium`. For video encoding on
Intel graphics, install `intel-media-driver`.

WebDE isn't in the AUR yet, because the AUR doesn't accept new accounts at the moment. **Updates**
therefore aren't automatic: install the next release's file the same way.

### Compile it on Arch

On [ARM](limitations.md#arm), or if you'd rather build it yourself, download one of these from the
release instead:

| File | What it builds |
|---|---|
| `webde-source.PKGBUILD` | that release |
| `webde-git.PKGBUILD` | the newest source, which may have changes that aren't finished |

Put it in an empty folder, and run this there. It needs the `base-devel` package:

```sh
makepkg -si -p webde-source.PKGBUILD
```

### When FFmpeg is updated

WebDE only runs with the major version of FFmpeg that it was built with. When Arch gets a new one:

- `pacman` refuses to update `ffmpeg` until you install a `webde-bin` that was built with it. The
  newest release gets a new file for this.
- A WebDE that you compiled stops working until you compile it again.

## Smooth scrolling from afar

If you use WebDE over a VPN or another connection with a round trip of about 20 ms or more,
scrolling can start choppy. The cause is a Linux rule that slows a connection down after a short
pause. Scrolling a page now and then triggers it every time. Games don't, because their picture
never pauses.

To turn the rule off:

```sh
echo 'net.ipv4.tcp_slow_start_after_idle = 0' | sudo tee /etc/sysctl.d/60-webde.conf
sudo sysctl --system
```

The change applies to everything the machine sends, and needs no restart. If the rule is on, WebDE
says so in `server.log` when it starts.

The NixOS module turns the rule off for you. To keep Linux's default, set
`boot.kernel.sysctl."net.ipv4.tcp_slow_start_after_idle" = 1;`.

## Updating and removing it

| Installed with | Update | Remove |
|---|---|---|
| the `.deb` | install the new one with `apt` | `sudo apt remove webde` |
| `webde-bin` | install the new one with `pacman -U` | `sudo pacman -Rs webde-bin` |
| source | `git pull`, then build and install again | delete what `contrib/install.sh` lists, in `/usr` |
| [NixOS](nixos.md#update-it) | `nix flake update webde`, then rebuild | take it out of the configuration, and rebuild |
| [Docker](docker.md#update-it) | `docker compose pull && docker compose up -d` | `docker compose down`, with `--volumes` to delete the files too |
| `nix run` | `nix run --refresh github:presi300/WebDE` | nothing is installed |

- **After an update,** restart WebDE in Settings → System, or with its service. Sessions keep running, except
  in Docker. Those from before the update stay on the old version until they end, and say so.
- **Before you remove it,** end the sessions, and stop the service with
  `sudo systemctl disable --now webde@$USER`.
- **What stays:** the settings in `~/.config/webde` and the logs in `~/.local/state/webde`.

## From source, without Nix

For Fedora, openSUSE Tumbleweed and other systems that have no package. The result has the same files
as the [`.deb`](#on-debian-and-ubuntu), so its setup, service and login screen work the same way.

| What | Needed |
|---|---|
| To build | Git, a C compiler, Clang (with libclang), CMake, NASM, `pkg-config`, Rust 1.99 or newer, Node.js 22.12 or newer with npm |
| Libraries, with headers | FFmpeg 7.1 or newer (`libavcodec`, `libavfilter`, `libswscale`; with x264 and Opus), libdrm, libgbm, PipeWire, libxkbcommon |
| To run | Xwayland, `dbus-daemon`, `pactl`, `fc-list`, `curl` |
| For the kiosk | `sway`, a Chromium-based browser, `grim` |

libjpeg-turbo is compiled along with WebDE. To use the system's instead (3.0 or newer), set
`TURBOJPEG_SOURCE=pkg-config` and `TURBOJPEG_DYNAMIC=1`.

On Fedora, with FFmpeg from RPM Fusion, because Fedora's own lacks H.264:

```sh
sudo dnf install https://download1.rpmfusion.org/free/fedora/rpmfusion-free-release-$(rpm -E %fedora).noarch.rpm
sudo dnf install --allowerasing git cargo clang cmake nasm nodejs npm pkgconf-pkg-config \
  ffmpeg-devel libdrm-devel mesa-libgbm-devel pipewire-devel libxkbcommon-devel \
  xorg-x11-server-Xwayland pulseaudio-utils dbus-daemon fontconfig curl
```

Its Mesa also lacks video encoding. For AMD, install `mesa-va-drivers-freeworld` from RPM Fusion, and for
Intel, `intel-media-driver` from its nonfree repository.

On openSUSE Tumbleweed, with FFmpeg from Packman:

```sh
sudo zypper addrepo -cfp 90 https://ftp.gwdg.de/pub/linux/misc/packman/suse/openSUSE_Tumbleweed/Essentials packman
sudo zypper dup --from packman --allow-vendor-change
sudo zypper install git cargo clang cmake nasm npm-default pkgconf-pkg-config \
  ffmpeg-8-libavcodec-devel ffmpeg-8-libavfilter-devel ffmpeg-8-libswscale-devel \
  libdrm-devel libgbm-devel pipewire-devel libxkbcommon-devel \
  xwayland pulseaudio-utils dbus-1-daemon fontconfig curl
```

Then, on any system:

```sh
git clone https://github.com/presi300/WebDE && cd WebDE
cargo build --release --locked
sudo contrib/install.sh target/release/webde /     # puts the files in /usr
sudo systemctl daemon-reload
```

- **Tried on** Fedora 45, including the service at boot with SELinux on, and on openSUSE Tumbleweed.
  Both without a graphics card.
- **Ubuntu 24.04, Linux Mint 22** and others based on them have FFmpeg 6.1, which is too old. Use
  Docker or Nix there.
- **Systems with a read-only `/usr`,** such as Fedora Silverblue, can't take the files. Use Docker.
- **Updates:** run `git pull`, and then build and install again. This is also needed when the system gets
  a new major version of FFmpeg.
- **To remove it,** stop the service and delete what `contrib/install.sh` lists, in `/usr`.

## From source, with Nix

```sh
nix develop                          # Rust, Node.js (for the web client), ffmpeg, test apps
cargo run --release -- foot          # optional: apps to launch (a session starts for them)
# open the login link it prints
```

The build compiles the web client in `web/` (the client library and the default shell) with npm, and
includes the shell in the binary.

You can start apps from the app menu, the run box and desktop icons. You can also start them from
any terminal: set `WAYLAND_DISPLAY` to the session's socket, which is printed when the session
starts and shown in Settings → About.
