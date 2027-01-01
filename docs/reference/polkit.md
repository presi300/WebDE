# Password prompts (polkit)

Where the prompts of pkexec, gamemode, NetworkManager and others appear, and how to get them in
WebDE.

## In the page

WebDE is a polkit authentication agent: when an app needs authorization (pkexec, mounting a disk,
gamemode, package managers, NetworkManager…), the password prompt appears in the page of the session
that asked (every tab, if no session did). Polkit checks the password itself (through its helper);
WebDE only passes it on. Over plain HTTP the dialog warns that the password crosses the network
unencrypted.

## When they appear on the host's desktop instead

Polkit sends prompts to the agent of the asking app's **login session**, one agent per session.
Started from a terminal on your desktop, or as a systemd user service, WebDE and its apps are in no
login session of their own, so polkit counts them as part of your graphical session, whose desktop
(GNOME, KDE, a niri/Hyprland shell…) usually has an agent already: the prompts then appear on that
desktop, not in WebDE (Settings → Devices & login says so). To get them in WebDE, run it in a
login session of its own: [`contrib/webde@.service`](../../contrib/webde@.service) is a system
service that does that (`PAMName=login`):

```sh
sudo cp contrib/webde@.service /etc/systemd/system/
sudo systemctl enable --now webde@$USER      # edit ExecStart to where webde is
```

The `.deb` brings this service: only the second command is needed. On NixOS it's `mode = "session"`.

At the machine itself, "WebDE" on the login screen does better: it runs in your own login (see
[WebDE on NixOS](../guide/nixos.md#webde-on-the-login-screen)).

## "pkexec must be setuid root"

The `pkexec` that the app found can't become root, so there's no prompt at all. Since 26.11, NixOS
only provides one that can if the configuration asks for it. WebDE's NixOS module does. Without the
module, add this to your configuration:

```nix
security.polkit.enablePkexecWrapper = true;
```

## Without a desktop on the machine

A login session of its own also makes WebDE independent of any desktop on the machine (a headless
server works the same). A session without a seat isn't "local and active" to polkit, so actions that
a desktop user may do without a password (mounting a USB disk, for example) ask for one in WebDE,
which suits a desktop used from other devices.
