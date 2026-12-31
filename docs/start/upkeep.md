# Keep WebDE running and up to date

## Start WebDE with the computer

So that your desktop is there when you open it from another device, even if nobody has logged in on
the server.

<details>
<summary>Debian, Ubuntu or Arch Linux</summary>

If WebDE is running in a terminal, stop it there with Ctrl+C. Your sessions stay open. Then run:

```sh
sudo systemctl enable --now webde@$USER
```

To start it only when you log in to your own desktop, run `webde --menuconfig` instead.

</details>

<details>
<summary>NixOS</summary>

Add this to your configuration, with your user name, and rebuild:

```nix
services.webde = {
  mode = "session";
  user = "you";
};
```

WebDE then starts by itself, and is no longer a choice on the login screen. Devices that are logged
in stay logged in.

</details>

<details>
<summary>Docker</summary>

There's nothing to do. The container starts with the computer, unless you stopped it.

</details>

## Update WebDE

<details>
<summary>Debian or Ubuntu</summary>

1. Download the new `.deb` for your system from the
   [releases](https://github.com/presi300/WebDE/releases).
2. In the folder you saved it in, run this with the new file's name:

   ```sh
   sudo apt install ./webde-VERSION.deb
   ```

3. In WebDE, go to **Settings → System** and choose **Restart WebDE**. Your apps keep running.

</details>

<details>
<summary>Arch Linux</summary>

1. Download the new `webde-bin` file from the [releases](https://github.com/presi300/WebDE/releases).
2. In the folder you saved it in, run this with the new file's name:

   ```sh
   sudo pacman -U ./webde-bin-VERSION.pkg.tar.zst
   ```

3. In WebDE, go to **Settings → System** and choose **Restart WebDE**. Your apps keep running.

If you compiled WebDE yourself, do that again with the new release's file.

**If `pacman` refuses to update `ffmpeg`** because of `webde-bin`, look for a newer file in the
releases: WebDE only runs with the FFmpeg it was built with. If there's none yet, wait with the update.

</details>

<details>
<summary>NixOS</summary>

1. In the folder with your `flake.nix`, run:

   ```sh
   nix flake update webde
   ```

2. Rebuild your system.
3. Log out and in again. If WebDE starts with the computer, there's no need to.

</details>

<details>
<summary>Docker</summary>

> [!WARNING]
> This closes all apps in WebDE. Save your work first. Your files and settings stay.

1. In `compose.yaml`, change the version at the end of the `image:` line to the
   [newest one](https://github.com/presi300/WebDE/releases), without the `v`.
2. In that folder, run:

   ```sh
   docker compose up -d
   ```

</details>

<details>
<summary>Another Linux, with Nix</summary>

Stop WebDE with Ctrl+C, and start the newest version:

```sh
nix run --refresh github:presi300/WebDE
```

</details>

A desktop that was open during the update stays on the old version, and says so under **Sessions**.
Whenever it suits you, end that session and start a new one.

## Remove WebDE

End your sessions first: click **Sessions** in the bar, then the three dots next to each one, and
**End session…**.

<details>
<summary>Debian or Ubuntu</summary>

```sh
sudo systemctl disable --now webde@$USER
sudo apt remove webde
```

</details>

<details>
<summary>Arch Linux</summary>

```sh
sudo systemctl disable --now webde@$USER
sudo pacman -Rs webde-bin      # or webde-source, webde-git
```

</details>

<details>
<summary>NixOS</summary>

Take the WebDE lines out of your `flake.nix` and your configuration, and rebuild.

</details>

<details>
<summary>Docker</summary>

In the folder with `compose.yaml`, run:

```sh
docker compose down
```

This keeps the files you made in WebDE. To delete them too, run `docker compose down --volumes`.
They can't be brought back.

</details>

<details>
<summary>Another Linux, with Nix</summary>

Stop WebDE with Ctrl+C. It isn't installed, so there's nothing to remove.

</details>

Outside Docker, WebDE's settings stay in `~/.config/webde`, and its logs in `~/.local/state/webde`.
Delete those folders if you don't want them any more.
