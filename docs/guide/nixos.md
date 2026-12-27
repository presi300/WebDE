# WebDE on NixOS

This page covers WebDE's NixOS module: installing it step by step, how WebDE starts, using it from
other devices, taking the look from Stylix, setting it up in your configuration, updates, and every
option.

To try WebDE first without installing anything, run `nix run github:presi300/WebDE`.

## Install it

Your configuration has to be a [flake](https://wiki.nixos.org/wiki/Flakes). If it isn't one yet, turn
flakes on (`nix.settings.experimental-features = [ "nix-command" "flakes" ];`), rebuild, and put the
`flake.nix` from step 2 next to your `configuration.nix`.

### 1. Add the download cache

This step is optional. It lets Nix download WebDE instead of compiling it. Add it to your
configuration:

```nix
nix.settings = {
  extra-substituters = [ "https://webde.cachix.org" ];
  extra-trusted-public-keys = [ "webde.cachix.org-1:FADdyr7bGViNLDZUo6rnAEXDlGSlXSR/ayYxruooQy0=" ];
};
```

Rebuild now, before the next step: a rebuild doesn't use a cache that it's only just adding.

### 2. Add WebDE

A whole `flake.nix`, for a machine called `desk`:

```nix
{
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    webde.url = "github:presi300/WebDE";
  };

  outputs = { nixpkgs, webde, ... }: {
    # Your machine's name (`hostname` prints it).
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

If you already have a flake, keep yours and add three things: the `webde` input, `webde` in the
arguments of `outputs`, and the last two lines of `modules`.

Leave out `inputs.webde.inputs.nixpkgs.follows`. With it, Nix can't use the cache and compiles WebDE.

### 3. Rebuild and log in

```sh
sudo nixos-rebuild switch --flake /etc/nixos#desk
```

Log out. On the login screen, choose **WebDE** where you'd choose another desktop, and log in. WebDE
fills the screen.

It's only available on this machine so far. Next, you can [use it from other
devices](#use-it-from-other-devices), or [start it without anyone logging
in](#without-anyone-logging-in), for example on a server.

## How WebDE starts

`services.webde.mode` says how:

| Mode | WebDE starts | Suits |
|---|---|---|
| `"login"` (default) | when someone chooses it on the login screen, as that user | a computer you also sit at |
| `"session"` | at boot, for `user`, in a login session of its own | a server, or a machine without a screen |
| `"user"` | with `user`'s own services | using WebDE alongside another desktop |

### WebDE on the login screen

By default (`mode = "login"`), the module adds **WebDE** to the login screen. This works with SDDM,
GDM, ly and any other display manager.

When you log in with it, WebDE runs as your user, within that login. That's why [password
prompts](../reference/polkit.md) and game controllers work without more setup. The server's own
screen shows WebDE in full screen, in a Chromium browser on `sway`. This is called [the kiosk](install.md#the-kiosk-webde-on-the-servers-own-screen). Other
devices can connect at the same time.

- **Log out**, in the app menu or the quick settings, ends the login.
- If a WebDE server is already running on the port, for example from `mode = "session"`, the login
  shows that one.
- With `headless = true`, the login runs WebDE without showing it, for use from other devices only.
  This suits a text login screen such as ly.

### Without anyone logging in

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

To open WebDE for the first time in these modes, run `webde --login-link` as that user, and open the
link in a browser on the same machine. For a browser on another device, see below.

## Use it from other devices

By default, only the machine itself can reach WebDE. Choose a way to let others in:

- **On your home network:**

  ```nix
  services.webde = {
    listen = "0.0.0.0:8080";
    openFirewall = true;
  };
  ```

- **From anywhere, with Tailscale:** WebDE is then available in your tailnet, and not on the networks
  around the machine. [Tailscale and other VPNs](vpn.md) has the remaining steps.

  ```nix
  services.webde.tailscale = {
    enable = true;
    operator = "you";   # who logs in to WebDE; not needed if `user` is set
  };
  ```

Never make WebDE available directly on the internet: a logged-in browser can run programs as you.

Each new device also needs [a one-time link or a pairing
code](logging-in.md#one-time-links-and-pairing-codes). To get one, run
`webde --login-link --device "My laptop"` on the machine, as WebDE's user.

## Stylix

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

## Settings in your configuration

`services.webde.settings` takes any [option](options.md), by its name in `config.toml`, and `shell` for
the desktop's look and bars:

```nix
services.webde.settings = {
  keyboard.layout = "de";
  stream.quality = "balanced";
  shell.theme.mode = "light";
};
```

These are defaults: users can change them in Settings, and what they change there wins.

## Update it

```sh
nix flake update webde               # in the folder with your flake.nix
sudo nixos-rebuild switch --flake /etc/nixos#desk
```

With `mode = "login"`, the new version runs from the next login.

## Options of the NixOS module

All options are under `services.webde`.

| Option | Default | What it does |
|---|---|---|
| `enable` | `false` | Turns WebDE on. |
| `mode` | `"login"` | How WebDE runs. `login`: from the login screen, as whoever logs in ([more](#how-webde-starts)). `session`: as a system service for `user`, started at boot in a login session of its own (PAM `login`). It's independent of any desktop on the machine, and polkit's prompts appear in WebDE. `user`: as a systemd user service for `user`, alongside their desktop, whose polkit agent then gets the prompts. With `loginctl enable-linger`, it also runs when nobody is logged in. |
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
