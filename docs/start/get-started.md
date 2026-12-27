# Get started

WebDE is a Linux desktop that you use in a web browser. Your apps run on one computer, the
**server**, and you can open them from a laptop, a tablet or a phone.

![A WebDE desktop with a file manager, a text editor and a calculator](../images/desktop.webp)

## 1. Install WebDE

Install it on the computer that has your apps and files:

| Your server | Follow |
|---|---|
| NixOS | [WebDE on NixOS](../guide/nixos.md) |
| Debian or Ubuntu | [Install the package](../guide/install.md#on-debian-and-ubuntu) |
| Docker | [WebDE in Docker](../guide/docker.md) |
| Another Linux with Nix | [Install with Nix](../guide/install.md#with-nix) |

The Docker page also covers logging in, on any device. When you're done there, go to step 3 and skip
step 4.

## 2. Open it

On the server, run:

```sh
webde
```

Open the link it prints, in a browser on the same computer. WebDE asks you to set a password. You'll
need it to unlock a device that you haven't used for a while.

If WebDE is already running, get a new link with `webde --login-link`. If you chose WebDE on the
login screen, you don't need a link.

## 3. Start an app

Click **New session** to start a desktop. A short tour shows you around, if you like.

Then click **Apps** in the bottom left corner and choose one. To learn the rest,
[find your way around the desktop](desktop.md).

> [!TIP]
> No sound? Click anywhere in the page. Browsers keep a page silent until you do.

## 4. Add your other devices

At first, only the server itself can open WebDE. To let another device in:

1. Go to **Settings → Remote access**. Under **Serve WebDE on**, turn on your home network, and then
   click **Save**.
2. Go to **Settings → Devices & login → Add a device**, enter a name, and click **Create link**.
3. Scan the QR code with the new device, or open the link there.

![The link, QR code and pairing code for a new device](../images/add-device.webp)

The new device's browser warns you about the certificate, because WebDE made it itself. Check that
the address is your server's, and then continue.

> [!WARNING]
> Anyone who logs in can use your apps and files. Only turn on networks you trust, and never open
> WebDE to the internet. To use it away from home, [set up a VPN such as
> Tailscale](../guide/vpn.md).

## If something doesn't work

- **The page doesn't open on the other device:** try the next address in the list. Both devices need
  to be on the same network.
- **The link has expired:** links work once, for 10 minutes. Create a new one.
- **Something else:** look at the [known limitations](../guide/limitations.md), or
  [find the logs](../guide/logs.md).
