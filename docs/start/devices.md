# Use WebDE on all your devices

Once a device is [logged in](get-started.md#3-add-your-other-devices), it opens the same desktop as
the others. Here's how to make the most of it.

## Reach WebDE away from home

Tailscale connects your devices over a private network, wherever they are. WebDE can set it up:

1. On the server, go to **Settings → Remote access** and follow the steps there. Each one gets a
   mark when it's done.
2. Install [Tailscale](https://tailscale.com/download) on your other device, and log in with the
   same account.
3. On that device, open the address that WebDE shows after the last step.

It's a new address, so the device has to log in once more. The browser's warning about the
certificate is gone.

<details>
<summary>If your server runs NixOS</summary>

Instead of step 1, add this to your configuration, with your user name, and rebuild:

```nix
services.webde.tailscale = {
  enable = true;
  operator = "you";
};
```

Then go to **Settings → Remote access** and finish the steps that are still open.

</details>

<details>
<summary>If WebDE runs in Docker</summary>

Install Tailscale on the server itself, outside the container, and on your other device. Then open
`https://`, the server's Tailscale address and `:8080`. The warning about the certificate stays.

</details>

> [!WARNING]
> Don't forward a port in your router instead. Strangers could then reach your desktop's login page.

## Open it like an app

WebDE can have its own icon and window, without tabs and an address bar.

- **Chrome or Edge:** go to **Settings → System → Install WebDE as an app**. This needs the
  certificate you get with Tailscale.
- **iPhone or iPad:** in Safari, tap **Share**, and then **Add to Home Screen**. Log in there once
  more, with a pairing code.
- **Safari on a Mac:** choose **File**, and then **Add to Dock**.

Firefox can't install web apps.

## Move files between a device and WebDE

- **To WebDE:** drag a file from your device onto an app's window, or copy it and paste it there.
- **To your device:** copy a file in WebDE's file manager, and click **Download** in the message
  that appears.

Text and pictures you copy go both ways by themselves.

## Lost a device?

Go to **Settings → Devices & login** on another one, and click **Log out** next to the lost device.
It loses access immediately, and can only return with a new link.

## Read more

- [Join a meeting with your laptop's camera and microphone](../guide/meetings.md)
- [Other VPNs, and who may connect](../guide/vpn.md)
