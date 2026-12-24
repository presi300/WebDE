# Tailscale and other VPNs

This page covers reaching WebDE when you're away from home. It explains how to set up Tailscale,
what its certificate does and how to choose who may connect, and how to use WireGuard and other
VPNs.

## Use a VPN, not the open internet

To use WebDE away from home, connect through a VPN such as Tailscale or WireGuard, and make WebDE
available on that network (`networks`). Never expose it directly to the internet. A logged-in
browser controls the desktop, so strangers shouldn't be able to reach even the login page.

A VPN doesn't replace logging in: a device on the VPN still needs a [link or a pairing
code](logging-in.md).

Tailscale is the easiest choice, and it provides a certificate that browsers trust. You can set it
up under Settings → Remote access.

## Tailscale

### Setting it up

Settings → Remote access guides you through these steps. Each one is marked as done when it's
complete, even if you did it elsewhere:

1. **Install Tailscale on the server.** On NixOS, use `services.tailscale.enable = true;`.
2. **Start Tailscale.**
3. **Let WebDE manage Tailscale.** **Allow** runs `pkexec tailscale set --operator=USER`, and the
   password prompt appears in WebDE. On NixOS, you can use `services.tailscale.extraSetFlags = [
   "--operator=USER" ];` instead.
4. **Log the server in.** Tailscale's login page opens in a new tab.
5. **Turn on HTTPS certificates.** Turn on MagicDNS and HTTPS certificates in Tailscale's admin
   console.
6. **Serve WebDE on Tailscale.** This adds `tailscale0` to `networks`.

WebDE then shows the address to open.

Under Networks on the same page, you can choose all the networks that WebDE is available on. WebDE
asks for confirmation before you turn off the network that your browser is using.

### What WebDE reads

If Tailscale is installed and the `tailscale` setting isn't `false`, WebDE runs the `tailscale`
command every 15 seconds to read:

- the server's MagicDNS name and its addresses in the tailnet;
- whether HTTPS certificates are turned on for the tailnet (admin console → DNS → HTTPS
  Certificates);
- whether WebDE's user may change Tailscale's settings. This requires root, or being Tailscale's
  operator (`tailscale set --operator=USER`).

### The certificate

If HTTPS certificates are turned on and WebDE may manage Tailscale, WebDE gets a certificate from
Let's Encrypt for the server's MagicDNS name (`tailscale cert`). Browsers that open the `.ts.net`
name show no warning, and passkeys work. For all other names, the server uses the self-signed
certificate or your own.

The certificate is stored as `tls/<name>.crt` and `.key`. WebDE runs `tailscale cert` daily, which
renews the certificate when a third of its 90 days is left. After a failure, WebDE tries again every
hour.

Login links list the `.ts.net` name first if WebDE is available on the tailnet, which means that
`networks` includes `tailscale0` or `listen` covers every address.

### Who each browser is

For browsers on the tailnet, WebDE uses `tailscale whois` to find out whose device each one is. This
appears under Settings → Devices & login, together with how Tailscale connects the device: directly,
through one of its relay servers (DERP, with a region such as `fra`), or through a peer relay.

Relayed connections are slower. If the connection is what slows a session down, the notice about it
mentions the relay.

### Letting in only some tailnet users

To restrict access over Tailscale to certain people, list them under **Allowed tailnet users** in
Settings → Remote access (`tailnet_users`). Upper and lower case don't matter. Everyone else on the
tailnet sees an "Access denied" page instead of the login page.

- This check is in addition to logging in and never replaces it, because a device isn't necessarily
  used by its owner.
- If Tailscale doesn't recognize an address, or `tailscale` is turned off, access is denied.
- WebDE refuses a change that would lock out the browser you're making it from.
- Browsers that aren't on the tailnet aren't affected.
- WebDE remembers each answer for 10 minutes. The first request from an address waits up to 3
  seconds for `tailscale whois`.

### Packet size

Tailscale uses smaller packets than most networks (an MTU of 1280). You don't need to change
anything for this: the stream uses TCP, which adapts to the packet size by itself.

## Other VPNs

Settings → Remote access → VPNs lists the WireGuard connections in NetworkManager, and those that
use its VPN plugins, such as OpenVPN. You can connect, disconnect and remove them, and make WebDE
available on them. For WireGuard, you can do that before the VPN connects, because its interface is
already known. WebDE uses `nmcli` for all of this.

To add a WireGuard connection, choose **Import a WireGuard file…** and select a `.conf` file:

- The connection and its interface are named after the file. It stays disconnected, and doesn't
  connect automatically.
- If `AllowedIPs` contains `0.0.0.0/0` or `::/0`, all of the server's traffic would go through the
  VPN. WebDE warns you before it imports such a file.
- During the import, the file is stored in the runtime directory, where only WebDE's user can read
  it. It's deleted afterwards.

WebDE asks for confirmation before you disconnect or remove the connection that your browser is
using.

NetworkManager's polkit policy decides whether you may make these changes. In a local session you
usually can. Otherwise, the password prompt appears in WebDE.

Without NetworkManager, connect the VPN another way and choose its interface under Networks.
