<!-- covers: docs/guide/install.md (On Debian and Ubuntu), docs/start/get-started.md -->

# Install WebDE on Debian or Ubuntu

In five steps, you'll have a desktop that you can open in a browser, also on your phone or laptop.

You need a computer with **Debian 13** or **Ubuntu 26.04** that has your apps and files. We call it the
server, but any PC will do.

## 1. Install it

1. Download the `.deb` for your system from the
   [releases](https://github.com/presi300/WebDE/releases). Choose `amd64` for a PC, or `arm64` for a
   computer with an ARM processor.
2. Open a terminal in the folder you saved it in, and run:

   ```sh
   sudo apt install ./webde-*.deb
   ```

If `apt` ends with a notice about an unsandboxed download, ignore it. WebDE is installed.

## 2. Open it

1. In the terminal, run:

   ```sh
   webde
   ```

2. Open the link it prints, in a browser on the same computer.
3. Choose a password. You'll need it to unlock a device that you haven't used for a while.

![The page that asks for a new password](../images/set-password.webp)

## 3. Start your first app

{{#include ../parts/first-app.md}}

## 4. Let your phone or laptop in

At first, only the server itself can open WebDE. Let it use your home network:

1. Go to **Settings → Remote access**, and scroll down to **Networks**.
2. Under **Serve WebDE on**, turn on your home network. Its name is often something like `enp3s0` for
   a cable, or `wlp2s0` for Wi-Fi.
3. Click **Save**.

![The home network turned on, with the Save button below](../images/networks.webp)

> [!WARNING]
> Anyone who logs in can use your apps and files. Only turn on networks you trust, and never open
> WebDE to the internet.

Then add the device:

{{#include ../parts/add-device.md}}

## 5. Start WebDE with the computer

So far, WebDE runs in your terminal. To have it always ready, even before anyone logs in on the server:

1. In the terminal, stop WebDE with **Ctrl+C**. Your apps keep running.
2. Run:

   ```sh
   sudo systemctl enable --now webde@$USER
   ```

3. Reload WebDE in your browser. Your desktop is back.

## If something doesn't work

<details>
<summary>The page doesn't open on the other device</summary>

- Check that both devices are on the same network.
- Try the next address in the list below the QR code.
- If the server has a firewall, let WebDE through. With `ufw`:

  ```sh
  sudo ufw allow 8080/tcp
  ```

</details>

<details>
<summary>The link has expired</summary>

Links work once, for 10 minutes. Create a new one. In a browser on the server, run
`webde --login-link` in a terminal, and open the link it prints.

</details>

<details>
<summary>The server has no screen</summary>

Connect to it over SSH, and run `webde --menuconfig` in place of steps 2, 4 and 5. In this menu you can
set the password, turn on a network and start WebDE with the computer. Then get a link for your device:

```sh
webde --login-link --device "My laptop"
```

To install WebDE without the programs that are only needed on a screen, add `--no-install-recommends`
after `apt install`.

</details>

<details>
<summary>A game controller isn't recognised</summary>

When WebDE starts with the computer, your user has to be in the `input` group. Your programs can then
also read the server's own keyboards. Run this, and restart the computer:

```sh
sudo usermod -aG input $USER
```

</details>

## Updating

Updates aren't automatic. Download the new `.deb` and install it as in step 1. Then choose
**Settings → System → Restart WebDE**. Your apps keep running.
