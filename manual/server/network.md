<!-- covers: docs/guide/vpn.md, docs/guide/other-devices.md, docs/guide/options.md -->

# Choose who can reach WebDE

At first, only the server itself can. You decide about every network, in **Settings → Remote access**.

![The home network turned on, with the Save button below](../images/networks.webp)

Each network you turn on can open WebDE's login page. To get any further, a device needs a link or a code from you.

> [!WARNING]
> Never forward a port in your router to WebDE. Everyone on the internet could then reach its login page. Use a VPN instead,
> as in [Use WebDE away from home](../start/setup.md#6-use-webde-away-from-home).

WebDE follows these networks by itself. A VPN that connects later is there within three seconds. Before you turn off the
network that you're using right now, WebDE asks.

## Let in only some people of your Tailscale network

If you share your Tailscale network, go to **Settings → Remote access**, and add people under **Allowed tailnet users**, such as
`name@github`. Everyone else there sees "Access denied". Devices from other networks aren't affected.

They still have to log in to WebDE. This only decides who gets as far as the login page.

## The browser's warning about the certificate

Your connection is encrypted, but WebDE made its certificate itself, so browsers don't know it. Check that the address is your
server's, and continue. You only see this once on each device.

**To get rid of it,** use Tailscale. WebDE then gets a certificate that browsers trust, and renews it by itself. It counts for
the address that ends in `.ts.net`.

<details>
<summary>Use a certificate of your own</summary>

Put the paths of the certificate and its key into `config.toml`, and restart WebDE:

```toml
tls_cert = "/path/to/certificate.crt"
tls_key = "/path/to/certificate.key"
```

Or make your devices trust the one that WebDE made. It's `tls/cert.pem` in `~/.config/webde`. WebDE makes a new one when the
server gets another name or address.

</details>

<details>
<summary>What if I open WebDE without https?</summary>

It sends you to the encrypted address. If you turned HTTPS off, browsers don't allow the microphone, the camera and video, so
WebDE has to send pictures instead, and tells you so.

</details>

<details>
<summary>Connect VPNs in WebDE</summary>

If the server uses NetworkManager, **Settings → Remote access → VPNs** lists its VPNs. You can connect, disconnect and remove
them there, and add one with **Import a WireGuard file…**. WebDE warns you if a file would send all of the server's traffic
through the VPN. Delete such files from your device afterwards, because they contain a key.

To keep WebDE away from this, turn off **Manage VPNs**. **Use Tailscale** does the same for Tailscale.

</details>

<details>
<summary>A device has gone to sleep or lost its connection</summary>

The server notices within about two minutes. Your sessions aren't affected.

</details>

For developers: [VPNs](../../docs/guide/vpn.md) and [HTTPS](../../docs/guide/other-devices.md#https) in detail.
