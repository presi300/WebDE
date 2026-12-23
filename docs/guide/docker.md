# WebDE in Docker

Running WebDE, and the apps in it, in a container: starting it, letting browsers in, adding apps,
and what works differently.

The apps run inside the container, not on the machine around it. For a desktop with the machine's
own apps and files, [install WebDE](install.md) instead.

## Start it

```sh
docker run -d --name webde -p 8080:8080 \
  --device /dev/dri --group-add "$(stat -c %g /dev/dri/renderD128)" \
  --shm-size 1g -v webde-home:/home/webde \
  --sysctl net.ipv4.tcp_slow_start_after_idle=0 \
  ghcr.io/presi300/webde
```

- `-p 8080:8080` lets your whole network reach it: see [Security](../../README.md#security).
  `-p 127.0.0.1:8080:8080` keeps it to this machine.
- `--device` and `--group-add` give it the GPU (AMD and Intel). Without them it works, but apps are
  drawn, and video is encoded, by the processor.
- `--shm-size`: browsers in it crash with Docker's usual 64 MB.
- `--sysctl` keeps [scrolling smooth from afar](install.md#smooth-scrolling-from-afar); it's for the
  container only.
- `webde-home` keeps the settings, the logins and the apps' files when the container is replaced.

[Options](options.md) go after the image's name (`ghcr.io/presi300/webde --max-fps 30`) or in as
environment variables (`-e WEBDE_MAX_FPS=30`).

## Let a browser in

Every browser counts as another device, also one on the same machine. So WebDE needs a password
first, then a pairing code for each browser:

```sh
docker exec -it webde webde --set-password
docker exec webde webde --login-link --device "My laptop"
```

Open `https://localhost:8080` (or the machine's address), accept the certificate, and type the
**pairing code** under "Have a pairing code?". The links printed with it have the container's own
address, which usually can't be reached.

## Add apps

The image is Debian 13 with a terminal (foot). Make one of your own with what you need:

```dockerfile
FROM ghcr.io/presi300/webde
USER root
RUN apt-get update && apt-get install -y firefox-esr thunar && rm -rf /var/lib/apt/lists/*
USER webde
```

```sh
docker build -t my-webde .
```

Then use `my-webde` in the command above. Apps installed in a running container are gone when it's
replaced.

## Update it

```sh
docker pull ghcr.io/presi300/webde
docker rm -f webde      # ends the sessions in it; the volume stays
```

Then start it again as above.

## What's different

- **Stopping the container ends its sessions.** Outside one, they survive a restart of WebDE.
- **Password prompts (polkit)** don't work, and nothing in the container can become root.
- **Game controllers** need `--device /dev/uinput` and its group (`--group-add`), as for the GPU.
- **NVIDIA** isn't tested.
- **Apps with a sandbox of their own** (Flatpak, Chromium) may refuse to start: Docker forbids what
  they build it from.
