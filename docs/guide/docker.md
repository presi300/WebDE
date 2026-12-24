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

The image is based on Debian 13 and includes one app, the terminal foot. To add more, build an image
of your own:

```dockerfile
FROM ghcr.io/presi300/webde
USER root
RUN apt-get update && apt-get install -y firefox-esr thunar && rm -rf /var/lib/apt/lists/*
USER webde
```

```sh
docker build -t my-webde .
```

Then use `my-webde` as the image in the command above. With Docker Compose, you don't need a separate
file: replace the `image` line in `compose.yaml` with the `build` lines below it, and run
`docker compose up -d --build`. Apps that you install in a running container
are lost when you replace it.

## Update it

```sh
docker pull ghcr.io/presi300/webde
docker rm -f webde      # ends the sessions in it; the volume stays
```

Then start it again as described above.

With Docker Compose, run `docker compose pull && docker compose up -d`. If you added apps, run
`docker compose build --pull && docker compose up -d` instead. Both end the sessions too.

## What's different

- **Sessions:** stopping the container ends its sessions. Outside a container, sessions keep running
  when WebDE restarts.
- **Password prompts (polkit):** these don't work, and nothing in the container can become root.
- **Game controllers:** add `--device /dev/uinput` and its group (`--group-add`), as for the GPU.
- **NVIDIA:** not tested.
- **Apps with their own sandbox** (Flatpak, Chromium): these may not start, because Docker blocks
  the features that their sandboxes rely on.
