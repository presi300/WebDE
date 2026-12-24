# Installing WebDE

Installing WebDE on NixOS, from the Nix flake or on Debian and Ubuntu, the login-screen session and
the kiosk, the NixOS module's options, and running from source. In a container:
[WebDE in Docker](docker.md).

## With Nix

The flake builds WebDE (`packages.webde`, also the default package) and has a NixOS module
(`nixosModules.default`) and an overlay (`overlays.default`, adding `pkgs.webde`).

```sh
nix run github:presi300/WebDE             # try it (or `nix run .` in a checkout)
nix build .#webde                    # ./result/bin/webde
nix build .#webde-server             # without the shell built in (serves one from shell_dir)
nix build .#webde-shell              # the default shell's files on their own
```

(A flake in a git checkout only sees files git knows about: `git add` new files before building, or
build with `nix build path:.#webde`.)

### Downloading instead of compiling

Each commit on `master` is built and put in a [Cachix](https://www.cachix.org) cache, once its
checks get that far. To have Nix download WebDE from there, run `cachix use webde` (from
`nixpkgs#cachix`), or on NixOS add it to the configuration:

```nix
nix.settings = {
  extra-substituters = [ "https://webde.cachix.org" ];
  extra-trusted-public-keys = [ "webde.cachix.org-1:FADdyr7bGViNLDZUo6rnAEXDlGSlXSR/ayYxruooQy0=" ];
};
```

Rebuild with that before you add WebDE: the rebuild that adds the cache doesn't use it yet. The
cache only has WebDE as built with the nixpkgs in its own `flake.lock`. With
`inputs.webde.inputs.nixpkgs.follows`, or through the overlay, Nix compiles it.

## On NixOS

On NixOS, add the flake as an input and enable WebDE:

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

With [Stylix](https://nix-community.github.io/stylix)'s NixOS module in the configuration and turned
on, WebDE takes its look from it: the colours (as the scheme "Stylix"), wallpaper, font, text size, cursor,
icons (`stylix.icons`) and the font of apps. There's nothing to set. They're system defaults: Settings → Appearance can change each, and
choosing the scheme "Stylix" there goes back to its colours, also to new ones after a rebuild.

`services.webde.stylix.enable = false` leaves WebDE's own look. To take only some of it, set the others
yourself: `services.webde.settings.shell.theme.fontFamily = "Inter"`. Stylix as a Home Manager module
only isn't seen: WebDE's module is the system's.

### WebDE on the login screen

By default (`mode = "login"`) that adds **WebDE to the login screen** (SDDM, GDM, ly or any display
manager). Logging in runs WebDE as that user, in that login (so
[password prompts](../reference/polkit.md) and game controllers work without more setup), and shows
it full-screen on the server's screen in a browser kiosk (Chromium, full screen on `sway`). Other
devices connect at the same time as usual. "Log out" (app menu, or the quick settings) ends the
login. If a WebDE server already answers on the port (from `mode = "session"`, say), the login shows
that one. With `headless = true` the login runs WebDE without showing it, for other devices only
(suits a text login screen such as ly).

## The kiosk: WebDE on the server's own screen

The browser runs with `--app`, so it has no tabs or address bar to fall back to. The page goes full
screen at the first click or key, so it can keep the keyboard (browser shortcuts like Ctrl+W go to
apps), and controllers aren't forwarded (games see the machine's own).

**Settings → Displays & input → Kiosk** (shown when the kiosk runs) configures it, live: the mouse
and touchpad (acceleration on or off, speed, scrolling, tap to click), the keyboard (layout for the
shell, key repeat), each screen (resolution and refresh rate, scale, variable refresh rate, on/off).
Shortcuts the machine's keyboard handles before WebDE (log out, screen off/on, run a command;
Ctrl+Alt+BackSpace logs out by default) are under **Settings → Keyboard shortcuts → Kiosk**, under
the list of WebDE's own. They're kept in the config file's `[kiosk]` section. The login's WebDE
(`WEBDE_LOGIN_SESSION`) writes them as a sway snippet, `$XDG_RUNTIME_DIR/webde-kiosk.conf`, which
the kiosk's sway includes, and reloads sway over `$XDG_RUNTIME_DIR/webde-kiosk.sock`. Screenshots of
the kiosk's screen go the same way: sway runs `grim`, which the session package includes (elsewhere,
install it; without it, only windows can be captured there).

## Without anyone logging in

To run WebDE at boot instead, without anyone logging in, use `mode = "session"` (a system service in
a login session of its own) or `mode = "user"` (a systemd user service), both with `user`:

```nix
services.webde = {
  enable = true;
  mode = "session";
  user = "you";
};
```

With `mode = "session"`:

- Sessions and their apps keep running when the service restarts (an update, say). Password prompts of
  apps started before the restart don't reach WebDE any more; start the app again, or the session.
- "WebDE" isn't on the login screen, and the server's own screen doesn't show it.
- The keyring (GNOME Keyring, KWallet) stays locked until something asks for it: no password was
  typed to unlock it with.
- Look at it with `systemctl status webde` and `journalctl -u webde`.

## Options of the NixOS module

All under `services.webde`.

| Option | Default | What it does |
|---|---|---|
| `enable` | `false` | turn WebDE on |
| `mode` | `"login"` | `login`: on the login screen, as whoever logs in (above). `session`: a system service for `user` in a login session of its own (PAM `login`), started at boot: independent of any desktop on the machine, and polkit's prompts come to WebDE. `user`: a systemd user service for `user`, next to their desktop (whose polkit agent then gets the prompts); with `loginctl enable-linger` it runs without anyone logged in |
| `user` | `null` | for `session` and `user`: whose desktop it is |
| `headless` | `false` | `login`: don't show WebDE on the server's screen |
| `kiosk.browser` | `pkgs.chromium` | `login`: the browser showing it (Chromium-based) |
| `kiosk.extraArgs` | `[ ]` | `login`: extra browser options (e.g. `--force-device-scale-factor=1.5`) |
| `listen` | `"127.0.0.1:8080"` | Browsers need a one-time login link, but a logged-in one controls the desktop (and can run programs as you). Listen on a network you trust (LAN, Tailscale, WireGuard), never straight on the internet |
| `networks` | `null` | network interfaces also served, at `listen`'s port (`[ "tailscale0" ]`, `[ "*" ]` for every network); `null` leaves it to Settings, set here it's locked there |
| `tailscale.enable` | `false` | set Tailscale up for WebDE: `services.tailscale`, `tailscale.operator` as tailscaled's operator, and `networks` = `[ "tailscale0" ]` as a system default. HTTPS certificates are still turned on in the tailnet's admin console, and the server logged in once (Settings → Remote access) |
| `tailscale.operator` | `user` | who WebDE runs as, to manage Tailscale (needed in mode `login`) |
| `passwordFile` | `null` | a file holding the [WebDE password](logging-in.md#the-password), readable by WebDE's user (an agenix or sops secret, not a Nix path); `null`: it's set in WebDE |
| `singleInstanceApps` | `null` | program names of apps that run once per user, which WebDE offers to close first when they run outside it (`[ ]`: never ask); `null`: the built-in list |
| `logLevel` | `null` | how much WebDE [logs](logs.md): `error`, `warn`, `info`, `debug` or `trace`; `null` leaves it to Settings |
| `openFirewall` | `false` | open the port |
| `tls` | `true` | HTTPS on the same port (a self-signed certificate unless `settings` has `tls_cert`/`tls_key`); the local kiosk uses plain HTTP on loopback, which browsers trust |
| `controllers.enable` | `true` | `hardware.uinput`, access for whoever is logged in at the machine, and the `uinput` group for `user` |
| `portals.enable` | `true` | xdg-desktop-portal with the GTK backend (WebDE's own backend comes first in its sessions) |
| `settings` | `{ }` | system defaults for any setting, as in config.toml, plus `shell` (see [Options](options.md)): e.g. `{ keyboard.layout = "de"; stream.quality = "balanced"; }`. Users change them in Settings; deployment settings set here are fixed |
| `stylix.enable` | Stylix's | take the look from [Stylix](#stylix): on with `stylix.enable` and `stylix.autoEnable` |
| `environment` | `{ }` | extra environment (`WEBDE__STREAM__QUALITY`, … see [Options](options.md)) |
| `extraArgs` | `[ ]` | extra command-line options |
| `shell` | `null` | a shell to serve instead of the package's own: a folder or package with a shell's build output (sets `shell_dir`; see [SHELLS.md](../SHELLS.md)). Required with `webde-server` |
| `package` | the flake's | the WebDE package to run |

## Without NixOS

The [`.deb`](#on-debian-and-ubuntu) puts WebDE on the login screen too. Elsewhere, `webde-session`
([contrib/webde-session](../../contrib/webde-session), one script) is the same session: put it and
`webde` on the `PATH`, and [contrib/webde.desktop](../../contrib/webde.desktop) in
`/usr/share/wayland-sessions`. It needs `sway`, `curl` and a Chromium-based browser, and `grim` for
screenshots of the kiosk's screen.

The Nix package wraps `webde` with what it runs itself (Xwayland, dbus-daemon, the PulseAudio tools, `fc-list`)
after your own `PATH`, and finds the GPU drivers in `/run/opengl-driver`, where NixOS has them. Where
that doesn't exist, `nix run github:presi300/WebDE` brings Mesa's (AMD, Intel), for WebDE itself: apps
use your system's. Not covered are NVIDIA's own driver, and the package installed by itself (`nix profile
install`): they need `/run/opengl-driver`, which Home Manager's `targets.genericLinux.gpu` can set up;
without it WebDE runs without the GPU. Apps are started with your
login environment (the service runs `webde` from a login shell). Settings changed in the web UI are
saved to `~/.config/webde`, on top of `settings`; `listen` and `tls` are always set by the module,
so they're fixed there.

## On Debian and Ubuntu

Each release has a `.deb` for **Debian 13** and one for **Ubuntu 26.04**, for 64-bit PCs (amd64). Each
only works on its own distribution. Download yours from the release's page, then:

```sh
sudo apt install ./webde-0.1.0-debian13-amd64.deb
webde                                # prints a login link; open it in a browser here
```

To have it run at boot, for the user `you`, without anyone logging in:

```sh
sudo systemctl enable --now webde@you
webde --login-link                   # as that user
```

It listens on this machine only. `sudo systemctl edit webde@you` changes that, or any other
[option](options.md), as an environment variable:

```ini
[Service]
Environment=WEBDE_LISTEN=0.0.0.0:8080
```

- **Game controllers** reach games for whoever is logged in at the machine. For the service, add its
  user to the group: `sudo usermod -aG input you` (which also lets that user's programs read the
  machine's keyboards), then restart it.
- **On a server without a screen**, leave out the programs for the kiosk and other extras:
  `sudo apt install --no-install-recommends ./webde-….deb`. Without a graphics driver
  (`libgl1-mesa-dri`) apps are drawn by the processor, and without `va-driver-all` it also makes the video.
- **Updates:** install the next release's `.deb` the same way. Nothing updates it by itself.

### On the login screen of Debian and Ubuntu

The `.deb` also adds **WebDE** to the login screen: choose it there before you type your password (in
GDM with the cog in the corner, once you've chosen your name). WebDE then runs as you and shows full-screen
on that machine, [as on NixOS](#webde-on-the-login-screen); other devices connect meanwhile. "Log out" ends it.

It's shown by a Chromium-based browser on `sway`. `apt` installs both along with WebDE (on Ubuntu,
the browser is the Chromium snap). With several browsers it takes the first of Chromium, Chrome,
Brave, Edge and Vivaldi. These change it, in
`~/.config/environment.d/webde.conf` (GDM reads that; with another login screen, use `/etc/environment`).
Log in again after:

```ini
WEBDE_KIOSK_BROWSER=brave-browser
WEBDE_LISTEN=0.0.0.0:8080
```

`WEBDE_HEADLESS=1` runs WebDE without showing it on that machine, for other devices only.

- **Back at the login screen at once?** `journalctl -b | grep webde-session` says what was missing.
- **If `webde@you` runs already**, the login shows that WebDE instead of starting another.
- **In a virtual machine** with Debian 13, the screen can stay blank unless the machine has 3D
  acceleration.
- It has been tried in virtual machines only so far, not on real graphics cards and screens.

## Smooth scrolling from afar

For browsers on another network (a VPN, a trip of some 20 ms or more), turn off a rule of Linux's
that slows a connection down whenever it paused for a moment. A page scrolled now and then runs into
it each time, so scrolling starts choppy; games, which never pause, don't:

```sh
echo 'net.ipv4.tcp_slow_start_after_idle = 0' | sudo tee /etc/sysctl.d/60-webde.conf
sudo sysctl --system
```

It's for the whole machine, for sending only, and needs no restart. The NixOS module does it for you
(`boot.kernel.sysctl."net.ipv4.tcp_slow_start_after_idle" = 1;` keeps Linux's own way). WebDE's
`server.log` says at its start if the rule is on.

## From source

```sh
nix develop                          # Rust, Node.js (for the web client), ffmpeg, test apps
cargo run --release -- foot          # optional: apps to launch (a session starts for them)
# open http://127.0.0.1:8080
```

The build compiles the web client (`web/`: the client library and the default shell, with npm) and
embeds the shell in the binary. Launch apps from the app menu, the run box, desktop icons, or from
any shell with `WAYLAND_DISPLAY` set to a session's socket (printed at startup, and shown in
Settings → About).
