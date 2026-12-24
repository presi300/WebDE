# Installing WebDE

This page covers installing WebDE on NixOS, with Nix on other systems, on Debian and Ubuntu, and
from source. It also covers the login screen, the kiosk and the NixOS module's options. To run WebDE
in a container, see [WebDE in Docker](docker.md).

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
NixOS, add the cache to your configuration instead:

```nix
nix.settings = {
  extra-substituters = [ "https://webde.cachix.org" ];
  extra-trusted-public-keys = [ "webde.cachix.org-1:FADdyr7bGViNLDZUo6rnAEXDlGSlXSR/ayYxruooQy0=" ];
};
```

Rebuild with this change before you add WebDE, because the rebuild that adds the cache doesn't use
it yet.

The cache only contains WebDE as built with the nixpkgs version in its own `flake.lock`. If you use
`inputs.webde.inputs.nixpkgs.follows` or the overlay, Nix compiles WebDE.

## On NixOS

Add the flake as an input and enable WebDE:

```nix
{
  inputs.webde.url = "github:presi300/WebDE";

  outputs = { nixpkgs, webde, ... }: {
    nixosConfigurations.desk = nixpkgs.lib.nixosSystem {
      system = "x86_64-linux";
      modules = [
        ./configuration.nix
        webde.nixosModules.default
        {
          services.webde = {
            enable = true;
            listen = "0.0.0.0:8080";   # default: 127.0.0.1:8080
            openFirewall = true;
          };
        }
      ];
    };
  };
}
```

### Stylix

If your configuration uses [Stylix](https://nix-community.github.io/stylix)'s NixOS module, WebDE
takes its look from it automatically: the colours (as a scheme named "Stylix"), wallpaper, font,
text size, cursor, icons (`stylix.icons`) and the font of apps.

These are system defaults, so you can still change each of them under Settings → Appearance and
Settings → Fonts & cursors. To return to Stylix's colours, choose the "Stylix" scheme. It also
follows any new colours after a rebuild.

- To keep WebDE's own look, set `services.webde.stylix.enable = false`.
- To use only part of Stylix's look, set the rest yourself, for example
  `services.webde.settings.shell.theme.fontFamily = "Inter"`.
- WebDE doesn't detect Stylix if you only use it as a Home Manager module, because WebDE's module
  belongs to the system.

### WebDE on the login screen

By default (`mode = "login"`), the module adds **WebDE** to the login screen. This works with SDDM,
GDM, ly and any other display manager.

When you log in with it, WebDE runs as your user, within that login. That's why [password
prompts](../reference/polkit.md) and game controllers work without more setup. The server's own
screen shows WebDE in full screen, in a Chromium browser on `sway`. This is called the kiosk. Other
devices can connect at the same time.

- **Log out**, in the app menu or the quick settings, ends the login.
- If a WebDE server is already running on the port, for example from `mode = "session"`, the login
  shows that one.
- With `headless = true`, the login runs WebDE without showing it, for use from other devices only.
  This suits a text login screen such as ly.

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

## Without anyone logging in

To start WebDE at boot, without anyone logging in, set `user` and one of these modes:

- `mode = "session"` runs WebDE as a system service, in a login session of its own.
- `mode = "user"` runs it as a systemd user service.

```nix
services.webde = {
  enable = true;
  mode = "session";
  user = "you";
};
```

With `mode = "session"`:

- Sessions and their apps keep running when the service restarts, for example after an update.
  Password prompts from apps that were started before the restart no longer reach WebDE. To fix
  this, restart the app or the session.
- WebDE isn't on the login screen, and the server's own screen doesn't show it.
- The keyring (GNOME Keyring or KWallet) stays locked until an app asks for it, because no password
  was entered that could unlock it.
- To check on the service, use `systemctl status webde` and `journalctl -u webde`.

## Options of the NixOS module

All options are under `services.webde`.

| Option | Default | What it does |
|---|---|---|
| `enable` | `false` | Turns WebDE on. |
| `mode` | `"login"` | How WebDE runs. `login`: from the login screen, as whoever logs in ([more](#webde-on-the-login-screen)). `session`: as a system service for `user`, started at boot in a login session of its own (PAM `login`). It's independent of any desktop on the machine, and polkit's prompts appear in WebDE. `user`: as a systemd user service for `user`, alongside their desktop, whose polkit agent then gets the prompts. With `loginctl enable-linger`, it also runs when nobody is logged in. |
| `user` | `null` | For `session` and `user`: the user whose desktop it is. |
| `headless` | `false` | For `login`: runs WebDE without showing it on the server's screen. |
| `kiosk.browser` | `pkgs.chromium` | For `login`: the Chromium-based browser that shows WebDE. |
| `kiosk.extraArgs` | `[ ]` | For `login`: extra browser options, such as `--force-device-scale-factor=1.5`. |
| `listen` | `"127.0.0.1:8080"` | The address and port. A logged-in browser controls the desktop and can run programs as you, so only listen on a network you trust (LAN, Tailscale, WireGuard), never directly on the internet. |
| `networks` | `null` | More network interfaces to serve, on `listen`'s port: `[ "tailscale0" ]`, or `[ "*" ]` for every network. With `null`, you choose them in Settings. Otherwise, they can't be changed there. |
| `tailscale.enable` | `false` | Sets up Tailscale for WebDE: turns on `services.tailscale`, makes `tailscale.operator` its operator, and sets `networks` to `[ "tailscale0" ]` as a system default. You still need to turn on HTTPS certificates in the tailnet's admin console and log the server in once (Settings → Remote access). |
| `tailscale.operator` | `user` | The user that WebDE runs as, who may then manage Tailscale. Required in mode `login`. |
| `passwordFile` | `null` | A file that contains the [WebDE password](logging-in.md#the-password) and that WebDE's user can read. Use an agenix or sops secret, not a Nix path. With `null`, you set the password in WebDE. |
| `singleInstanceApps` | `null` | Program names of apps that only run once per user. If one is running outside WebDE, WebDE offers to close it first. `[ ]` never asks, and `null` uses the built-in list. |
| `logLevel` | `null` | How much WebDE [logs](logs.md): `error`, `warn`, `info`, `debug` or `trace`. With `null`, you choose it in Settings. |
| `openFirewall` | `false` | Opens the port in the firewall. |
| `tls` | `true` | Serves HTTPS on the same port, with a self-signed certificate unless `settings` contains `tls_cert` and `tls_key`. The kiosk uses plain HTTP on the loopback address, which browsers trust. |
| `controllers.enable` | `true` | Lets [game controllers](controllers.md) reach games: turns on `hardware.uinput`, gives access to whoever is logged in at the machine, and adds `user` to the `uinput` group. |
| `portals.enable` | `true` | Installs xdg-desktop-portal with the GTK backend. In its sessions, WebDE's own backend is used first. |
| `settings` | `{ }` | System defaults for any setting, named as in config.toml, plus `shell` (see [Options](options.md)). For example: `{ keyboard.layout = "de"; stream.quality = "balanced"; }`. Users can change them in Settings, except for deployment settings. |
| `stylix.enable` | Stylix's | Takes the look from [Stylix](#stylix). On by default if `stylix.enable` and `stylix.autoEnable` are on. |
| `environment` | `{ }` | Extra environment variables, such as `WEBDE__STREAM__QUALITY` (see [Options](options.md)). |
| `extraArgs` | `[ ]` | Extra command-line options. |
| `shell` | `null` | A shell to serve instead of the built-in one: a folder or package that contains a shell's build output. Sets `shell_dir` (see [SHELLS.md](../SHELLS.md)). Required with `webde-server`. |
| `package` | the flake's | The WebDE package to run. |

Settings that you change in WebDE are saved to `~/.config/webde` and take priority over `settings`.
The module always sets `listen` and `tls`, so they can't be changed there. Apps start with your
login environment, because the service runs `webde` from a login shell.

## Without NixOS

### The login screen

On Debian and Ubuntu, the [`.deb`](#on-debian-and-ubuntu) adds WebDE to the login screen. On other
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

This doesn't cover NVIDIA's own driver, or a package installed with `nix profile install`. Both need
`/run/opengl-driver`, which Home Manager's `targets.genericLinux.gpu` can set up. Without it, WebDE
runs without the GPU.

## On Debian and Ubuntu

Each release has one `.deb` for **Debian 13** and one for **Ubuntu 26.04**, both for 64-bit PCs
(amd64). Each only works on the distribution it's made for. Download the right one from the
release's page, and then run:

```sh
sudo apt install ./webde-0.1.0-debian13-amd64.deb
webde                                # prints a login link; open it in a browser on this machine
```

To start WebDE at boot for the user `you`, without anyone logging in:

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
that machine's screen, [as on NixOS](#webde-on-the-login-screen). Other devices can connect at the
same time. **Log out** ends the login.

WebDE is shown by a Chromium-based browser on `sway`, which `apt` installs together with WebDE. On
Ubuntu, the browser is the Chromium snap. If you have several browsers, WebDE uses the first one it
finds of Chromium, Chrome, Brave, Edge and Vivaldi.

To use another browser, or to let other devices connect, add these variables to
`~/.config/environment.d/webde.conf`. GDM reads that file. For other login screens, use
`/etc/environment`. Then log in again.

```ini
WEBDE_KIOSK_BROWSER=brave-browser
WEBDE_LISTEN=0.0.0.0:8080
```

To run WebDE without showing it on that machine, for use from other devices only, set
`WEBDE_HEADLESS=1`.

- **If you return to the login screen immediately**, run `journalctl -b | grep webde-session` to see
  what was missing.
- **If `webde@you` is already running**, the login shows that WebDE instead of starting another.
- **In a virtual machine** with Debian 13, the screen can stay blank unless 3D acceleration is
  turned on for the machine.
- So far, this has only been tested in virtual machines, not with physical graphics cards and
  screens.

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

## From source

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
