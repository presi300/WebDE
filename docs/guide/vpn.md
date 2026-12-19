# Tailscale and other VPNs

Reaching WebDE from away from home: Tailscale (its certificate, who may connect, setting it up),
WireGuard and other VPNs.

## Use a VPN, not the open internet

**From away from home, use a VPN**, Tailscale or WireGuard, and serve WebDE on it (`networks`),
never straight on the internet: a logged-in browser controls the desktop, so strangers shouldn't
even reach the login page. The VPN doesn't replace logging in: a device on it still needs a
[link or a pairing code](logging-in.md). Tailscale is the easiest, and it gives WebDE a real
certificate (below); Settings → Remote access sets it up.

## Tailscale

### What WebDE reads

Where Tailscale is installed (and `tailscale` isn't `false`), WebDE reads its state through the
`tailscale` command every 15 s: the machine's MagicDNS name, its tailnet addresses, whether the
tailnet has HTTPS certificates on (admin console → DNS → HTTPS Certificates), and whether WebDE's
user may change tailscaled's settings (it's root, or tailscaled's operator:
`tailscale set --operator=USER`).

### The certificate

With HTTPS certificates on and that permission, WebDE gets a real certificate for the MagicDNS name
(`tailscale cert`, Let's Encrypt), keeps it in `tls/<name>.crt` and `.key`, and runs
`tailscale cert` again daily, which renews it when a third of its 90 days is left (after a failure:
hourly). A browser opening the `.ts.net` name gets that certificate (by SNI): no warning, and
passkeys work. Every other name still gets the self-signed one (or your own). When the tailnet
reaches WebDE (`networks` has `tailscale0`, or `listen` is on every address), login links list the
`.ts.net` name first.

### Who each browser is

For browsers on the tailnet, `tailscale whois` says whose device each one is; Settings → Devices &
sign-in shows it, and whether Tailscale connects it directly or through one of its relay servers
(DERP, a region like `fra`, from `tailscale status`; or a peer relay). A relayed path is slower:
when the connection is what slows a session down, the slowdown notice says so.

### Letting in only some tailnet users

`tailnet_users` (Settings → Remote access): browsers coming over Tailscale get in only when
`tailscale whois` names one of these users (case doesn't matter); others get a "Not allowed here"
page, the login page included. It's checked on top of logging in, never instead of it: a device
isn't its person. It fails closed: an address Tailscale doesn't know, or `tailscale` off, is
refused. A change that would shut out the browser making it (over the tailnet) is refused. Browsers
not on the tailnet aren't affected. Answers are kept for 10 minutes; the first request from an
address waits for `tailscale whois` (3 s at most).

### Setting it up

Settings → Remote access sets it up step by step, ticking each off as it's done (here or elsewhere):
install Tailscale (NixOS: `services.tailscale.enable = true;`), start it, let WebDE manage it
("Allow" runs `pkexec tailscale set --operator=USER`, whose password prompt comes to the page; or
`services.tailscale.extraSetFlags = [ "--operator=USER" ];`), log the server in (Tailscale's login
page opens in a new tab), turn on MagicDNS and HTTPS certificates in the admin console, and serve
WebDE on `tailscale0`. Then it shows the address to open. Its Networks group chooses `networks`, and
asks before turning off the network the browser came by.

### Packet size

WireGuard's smaller packets (Tailscale's MTU is 1280) need nothing of WebDE's: the stream is TCP,
which sizes its segments to the path by itself.

## Other VPNs

Settings → Remote access → VPNs lists NetworkManager's WireGuard and VPN-plugin (OpenVPN and the
like) connections, through `nmcli`: connect, disconnect, remove, and serve WebDE on one (its
interface in `networks`; a WireGuard connection's interface is known before it connects). "Import a
WireGuard file…" takes a `.conf` (`nmcli connection import`): the connection and its interface are
named after the file, and it's left disconnected and not connecting by itself. A file whose
`AllowedIPs` has `0.0.0.0/0` or `::/0` (all of the server's traffic) is imported only after a
warning. Disconnecting or removing the connection the browser came by asks first. While the file is
imported it's in the runtime directory, readable by WebDE's user only, and removed after. Whether a
change is allowed is NetworkManager's polkit policy (usually yes in a local session; otherwise the
prompt comes to the page). Without NetworkManager, a VPN connected another way is chosen by its
interface under Networks.
