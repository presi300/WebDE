<!-- covers: docs/guide/docker.md -->

# Use WebDE in Docker

This page is for those who have [installed WebDE with Docker](../start/setup.md#docker), and want to add apps or change
something. Run the commands in the folder with your `compose.yaml`.

Apps run inside the container, and don't see the server's own apps and files.

## Add apps

List them in `compose.yaml`, by the names of their [Debian packages](https://packages.debian.org/trixie/):

```yaml
environment:
  WEBDE_APPS: "firefox-esr thunar gimp"
```

Then apply it:

```sh
docker compose up -d
```

WebDE opens right away. The apps are installed in the background, and appear one by one. If one doesn't, this says why:

```sh
docker compose logs
```

> [!WARNING]
> `docker compose up -d` closes all apps in WebDE if something changed. Save your work first.

<details>
<summary>Install one without closing anything</summary>

In WebDE's terminal:

```sh
sudo apt-get update
sudo apt-get install gimp
```

The password is the one from `.env`. WebDE remembers these packages, and installs them again after an update. A `.deb` that you
downloaded yourself isn't remembered.

</details>

<details>
<summary>An app that can't be installed any more is tried again each time</summary>

Delete the list of remembered packages:

```sh
docker compose exec webde rm /home/webde/.config/webde/container-apps
```

</details>

## Use Flatpaks

1. In `compose.yaml`, remove the `#` in front of `security_opt` and the three lines below it.
2. List the apps there, by their names on [Flathub](https://flathub.org):

   ```yaml
   WEBDE_FLATPAKS: "org.gnome.Calculator"
   ```

3. Run `docker compose up -d`.

> [!WARNING]
> These lines weaken the wall between the container and your server, for all apps in it. Leave them out if you don't need
> Flatpaks, or if people you don't trust use this desktop. `sudo` stays off with them.

The first Flatpak needs 2 GB or more, because of what it's built on. Update them with `flatpak update` in the terminal. A
Flatpak can only open files that it has permission for, even if you choose others in a file dialog.

<details>
<summary>On Ubuntu, they don't start</summary>

Ubuntu 24.04 and later also block this on the server. Its setting `kernel.apparmor_restrict_unprivileged_userns` has to be `0`.

</details>

<details>
<summary>AppImages</summary>

Put the file into your home folder in WebDE, and start it from the terminal:

```sh
chmod +x Some.AppImage
./Some.AppImage
```

If it says that a library is missing, install the package that has it. Some need the option `--no-sandbox`. On a NixOS server
with `programs.appimage.binfmt`, they don't start.

</details>

## Change the password

Change `WEBDE_PASSWORD` in the file `.env`, and run `docker compose up -d`. It's also the password for `sudo`. All your devices
then ask for the new one.

## What stays, and what doesn't

| Stays after an update | Is lost |
|---|---|
| your files in `/home/webde` | open apps |
| settings and logins | what you changed elsewhere with `sudo` |
| packages from Debian, and Flatpaks | a `.deb` you downloaded |

<details>
<summary>What doesn't work in a container</summary>

- **Windows that ask for the administrator's password.** Use `sudo` in the terminal.
- **Chrome and some other apps** with a sandbox of their own may not start. The lines for Flatpaks help there too.
- **Sessions end with the container.** Without Docker, they survive a restart of WebDE.

</details>

<details>
<summary>Start it without Compose</summary>

```sh
docker run -d --name webde -p 8080:8080 \
  --device /dev/dri --group-add "$(stat -c %g /dev/dri/renderD128)" \
  --shm-size 1g -v webde-home:/home/webde \
  --sysctl net.ipv4.tcp_slow_start_after_idle=0 \
  ghcr.io/presi300/webde:beta
```

Set a password with `docker exec -it webde webde --set-password`. Apps go in with `-e WEBDE_APPS="firefox-esr"` before the last
line. To update, run `docker pull` with the image's name, `docker rm -f webde`, and the command above again.

</details>

<details>
<summary>Stay on one version, or set more options</summary>

Write a version in place of `beta` after the image's name, such as `1.0.0-beta.3`. WebDE's own [options](../settings/file.md) go
under `environment`, such as `WEBDE_MAX_FPS: 30`.

</details>

<details>
<summary>Many apps, or no internet</summary>

Build an image that has them already. In a file called `Dockerfile`:

```dockerfile
FROM ghcr.io/presi300/webde:beta
RUN apt-get update && apt-get install -y firefox-esr thunar && rm -rf /var/lib/apt/lists/*
```

Run `docker build -t my-webde .`, and write `image: my-webde` in `compose.yaml`.

</details>

For developers: [Docker in detail](../../docs/guide/docker.md).
