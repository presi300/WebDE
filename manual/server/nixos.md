<!-- covers: docs/guide/nixos.md -->

# Set up WebDE in your NixOS configuration

This page is for those who have [installed WebDE on NixOS](../start/setup.md#nixos), and want to do more in their
configuration. Everything here goes under `services.webde`.

## Choose how WebDE starts

```nix
services.webde = {
  mode = "session";
  user = "you";
};
```

| `mode` | WebDE starts | Good for |
|---|---|---|
| `"login"` | when someone chooses it on the login screen. This is the default | a computer you also sit at |
| `"session"` | with the computer, for `user` | a server, or a computer without a screen |
| `"user"` | with your own services | use next to another desktop |

With `"session"` and `"user"`, open it for the first time with `webde --login-link`.

<details>
<summary>Good to know about "session" and "user"</summary>

- **Keyring:** with `"session"`, it stays locked until an app asks for it, because nobody typed a password.
- **After an update:** your apps keep running. If an app that was open before asks for the administrator's password, that no
  longer appears in WebDE. Start the app again.
- **Without a login:** with `"user"`, WebDE ends with your last login. To keep it, run `loginctl enable-linger`.
- **To see how it's doing:** `systemctl status webde` and `journalctl -u webde`.

</details>

## Choose settings for WebDE

Anything you can change in Settings can have a default in your configuration:

```nix
services.webde.settings = {
  keyboard.layout = "de";
  stream.quality = "balanced";
  shell.theme.mode = "light";
};
```

What you change in Settings still wins. The names are on the page with [every option](../settings/file.md).

## Take the look from Stylix

If you use [Stylix](https://nix-community.github.io/stylix), you don't have to do anything. WebDE takes its colours, wallpaper,
fonts, icons and pointer. You can still change each of them in Settings.

To keep WebDE's own look:

```nix
services.webde.stylix.enable = false;
```

This only works with Stylix's NixOS module, and not if you only use it in Home Manager.

## Set the password in your configuration

```nix
services.webde.passwordFile = "/run/secrets/webde-password";
```

Use a file from a tool such as agenix or sops, which WebDE's user can read. Never one in the Nix store, because everyone on the
computer can read those.

## All options

| Option | At first | What it does |
|---|---|---|
| `enable` | `false` | Turns WebDE on. |
| `mode`, `user` | `"login"`, none | How it starts, and for whom. See above. |
| `listen` | `"127.0.0.1:8080"` | The address and port. |
| `networks` | none | The networks that can reach WebDE, such as `[ "tailscale0" ]`. If you set this, it can't be changed in Settings. |
| `openFirewall` | `false` | Lets other devices through the firewall. |
| `tls` | `true` | Encrypts the connection (HTTPS). |
| `tailscale.enable`, `tailscale.operator` | `false`, `user` | Sets Tailscale up, and names who may manage it. |
| `passwordFile` | none | See above. |
| `headless` | `false` | With `"login"`: WebDE runs, but the server's screen doesn't show it. |
| `kiosk.browser`, `kiosk.extraArgs` | Chromium, none | The browser that shows WebDE on the server's screen, and options for it. |
| `controllers.enable` | `true` | Lets games use controllers. |
| `portals.enable` | `true` | Installs what apps need for file dialogs, the camera and screen sharing. |
| `singleInstanceApps` | a built-in list | Apps that can only run once. |
| `settings` | none | See above. |
| `stylix.enable` | as in Stylix | See above. |
| `logLevel` | none | How much WebDE writes in its logs. |
| `environment`, `extraArgs` | none | More variables and options for WebDE. |
| `shell` | built in | Another shell, [made by you](../build/shell.md). |
| `package` | WebDE's own | The package to use. |

For developers: [the module in detail](../../docs/guide/nixos.md).
