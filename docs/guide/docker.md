# WebDE in Docker

This page covers running WebDE and its apps in a container: how to start it, let browsers in, add
apps and update it, and what works differently.

Apps run inside the container, not on the machine around it. If you want a desktop with the
machine's own apps and files, [install WebDE](install.md) instead.

## Start it

```sh
docker run -d --name webde -p 8080:8080 \
  --device /dev/dri --group-add "$(stat -c %g /dev/dri/renderD128)" \
  --shm-size 1g -v webde-home:/home/webde \
  --sysctl net.ipv4.tcp_slow_start_after_idle=0 \
  ghcr.io/presi300/webde
```

| Option | What it does |
|---|---|
| `-p 8080:8080` | Makes WebDE available to your whole network. Read [Security](../../README.md#security) first. To keep it to this machine, use `-p 127.0.0.1:8080:8080`. |
| `--device`, `--group-add` | Give the container access to the GPU (AMD and Intel). Without them, WebDE still works, but the processor draws the apps and encodes the video. |
| `--shm-size` | Gives apps more shared memory. Browsers crash with Docker's default of 64 MB. |
| `--sysctl` | Keeps [scrolling smooth from afar](install.md#smooth-scrolling-from-afar). It only affects the container. |
| `-v webde-home:/home/webde` | Keeps the settings, the logins and the apps' files when you replace the container. |

Add WebDE's own [options](options.md) after the image's name (`ghcr.io/presi300/webde --max-fps 30`)
or as environment variables (`-e WEBDE_MAX_FPS=30`).

### With Docker Compose

[compose.yaml](../../contrib/docker/compose.yaml) has the same options. Save it in a folder of its
own, and run these commands there:

```sh
echo "RENDER_GID=$(stat -c %g /dev/dri/renderD128)" > .env   # the group that may use the GPU
docker compose up -d
```

On a machine without a GPU, remove `devices` and `group_add` from the file instead of creating
`.env`. WebDE also starts again when the machine does, unless you stopped it.

In the rest of this page, use `docker compose exec webde` in place of `docker exec webde` and
`docker exec -it webde`.

## Let a browser in

WebDE treats every browser as another device, even one on the same machine. You therefore need to
set a password first, and then create a pairing code for each browser:

```sh
docker exec -it webde webde --set-password
docker exec webde webde --login-link --device "My laptop"
```

1. Open `https://localhost:8080`, or the machine's address, and accept the certificate.
2. Enter the **pairing code** under **Have a pairing code?**.

The second command also prints links. They contain the container's own address, which usually can't
be reached from outside.

## Add apps

The image is based on Debian 13 and includes one app, the terminal foot. List the others you want in
`WEBDE_APPS`, by the names of their Debian packages, separated by spaces. In `compose.yaml`:

```yaml
environment:
  WEBDE_APPS: "firefox-esr thunar"
```

Then run `docker compose up -d`. With `docker run`, add `-e WEBDE_APPS="firefox-esr thunar"` before
the image's name.

WebDE starts right away and installs the apps in the background. They appear in the app menu when
they're ready. To see how far it is, or why a package couldn't be installed, run
`docker logs webde` (`docker compose logs` with Compose).

You can also install an app in the running container:

```sh
docker exec webde apt-get update
docker exec webde apt-get install -y gimp
```

It stays when the container restarts, but not when you replace the container, for example to update
WebDE. Apps in `WEBDE_APPS` are installed again then, which needs an internet connection. The apps'
own files and settings are in the volume and stay either way.

With many apps, or without an internet connection, build an image that already contains them:

```dockerfile
FROM ghcr.io/presi300/webde
RUN apt-get update && apt-get install -y firefox-esr thunar && rm -rf /var/lib/apt/lists/*
```

Run `docker build -t my-webde .` and use `my-webde` as the image.

## Update it

```sh
docker pull ghcr.io/presi300/webde
docker rm -f webde      # ends the sessions in it; the volume stays
```

Then start it again as described above.

With Docker Compose, run `docker compose pull && docker compose up -d`, which ends the sessions too.

## What's different

- **Sessions:** stopping the container ends its sessions. Outside a container, sessions keep running
  when WebDE restarts.
- **Password prompts (polkit):** these don't work, and apps in the container can't become root.
  The container itself starts as root to install apps, and runs WebDE as the user `webde`.
- **Game controllers:** add `--device /dev/uinput` and its group (`--group-add`), as for the GPU.
- **NVIDIA:** not tested.
- **Apps with their own sandbox** (Flatpak, Chromium): these may not start, because Docker blocks
  the features that their sandboxes rely on.
