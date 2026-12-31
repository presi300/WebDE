# Get started

WebDE is a Linux desktop that you use in a web browser. Your apps run on one computer, the
**server**, and you can open them from a laptop, a tablet or a phone.

![A WebDE desktop with a file manager, a text editor and a calculator](../images/desktop.webp)

## 1. Install WebDE and open it

Install it on the computer that has your apps and files. Choose its system:

<details>
<summary>Debian 13 or Ubuntu 26.04</summary>

1. Download the `.deb` for your system from the
   [releases](https://github.com/presi300/WebDE/releases). `amd64` is for PCs, and `arm64` for
   computers with an ARM processor.
2. In the folder you saved it in, run:

   ```sh
   sudo apt install ./webde-*.deb
   webde
   ```

   If `apt` ends with a notice about an unsandboxed download, ignore it: WebDE is installed.

3. Open the link that `webde` prints, in a browser on the same computer.
4. Set a password. You'll need it to unlock a device that you haven't used for a while.

To set up WebDE in the terminal instead, for example over SSH, run `webde --menuconfig`.

</details>

<details>
<summary>Arch Linux</summary>

1. Download the file that starts with `webde-bin` from the
   [releases](https://github.com/presi300/WebDE/releases). It's for 64-bit PCs. On ARM, [compile WebDE
   instead](../guide/install.md#compile-it-on-arch).
2. In the folder you saved it in, run:

   ```sh
   sudo pacman -U ./webde-bin-*.pkg.tar.zst
   webde
   ```

3. Open the link that `webde` prints, in a browser on the same computer.
4. Set a password. You'll need it to unlock a device that you haven't used for a while.

</details>

<details>
<summary>NixOS</summary>

1. In your `flake.nix`, add WebDE to the `inputs`, and `webde` to the arguments of `outputs`:

   ```nix
   webde.url = "github:presi300/WebDE";
   ```

2. Add these two lines to your machine's `modules`:

   ```nix
   webde.nixosModules.default
   { services.webde.enable = true; }
   ```

3. Rebuild your system, and log out.
4. On the login screen, choose **WebDE** where you'd choose another desktop, and log in.
5. Set a password. You'll need it to unlock a device that you haven't used for a while.

</details>

<details>
<summary>Docker</summary>

Apps run inside the container here, apart from the computer's own.

1. In a new folder, run these commands, with a password of your own:

   ```sh
   curl -LO https://raw.githubusercontent.com/presi300/WebDE/master/contrib/docker/compose.yaml
   echo "RENDER_GID=$(stat -c %g /dev/dri/renderD128)" > .env
   echo "WEBDE_PASSWORD='at least 8 characters'" >> .env
   docker compose up -d
   ```

2. Get a pairing code for your browser:

   ```sh
   docker compose exec webde webde --login-link --device "My laptop"
   ```

3. Open `https://localhost:8080`. The browser warns you about the certificate, because WebDE made it
   itself. Continue, and enter the code under **Have a pairing code?**.

No graphics card? Leave out the `RENDER_GID` line, and delete `devices` and `group_add` from
`compose.yaml`.

</details>

<details>
<summary>Another Linux, with Nix</summary>

1. Run:

   ```sh
   nix run github:presi300/WebDE
   ```

2. Open the link it prints, in a browser on the same computer.
3. Set a password. You'll need it to unlock a device that you haven't used for a while.

</details>

## 2. Start an app

Click **New session** to start a desktop. A short tour shows you around, if you like.

Then click **Apps** in the bottom left corner and choose one. To learn the rest,
[find your way around the desktop](desktop.md).

> [!TIP]
> No sound? Click anywhere in the page. Browsers keep a page silent until you do.

## 3. Add your other devices

At first, only the server itself can open WebDE. To let another device in, follow these steps. The
first one is different on NixOS and in Docker.

<details>
<summary>If your server runs NixOS</summary>

Its firewall keeps other devices out. In place of step 1, add this to your configuration and rebuild:

```nix
services.webde = {
  listen = "0.0.0.0:8080";
  openFirewall = true;
};
```

</details>

<details>
<summary>If WebDE runs in Docker</summary>

Your network can already reach it, so skip step 1. The links contain the container's own address,
which other devices can't open. Go to `https://` and your server's address with `:8080` instead, and
enter the pairing code there.

</details>

1. Go to **Settings → Remote access** and scroll down to **Networks**. Under **Serve WebDE on**, turn
   on your home network, and then click **Save**.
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
- **Something else:** [fix a problem](problems.md).
