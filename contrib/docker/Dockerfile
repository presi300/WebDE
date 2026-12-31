# WebDE in a container, from the project's own .deb. From the top of the project, with the Debian 13
# package in dist/ (contrib/debian/Dockerfile makes it):
#   docker build -f contrib/docker/Dockerfile -t webde .
# How to run it, and how to add apps: docs/guide/docker.md.
#
# Debian rather than an image made by Nix: the apps run in here too, and people add theirs with apt.
FROM debian:trixie-slim
# (amd64 or arm64: the machine's, from Docker.)
ARG TARGETARCH
COPY dist/webde-*-debian13-${TARGETARCH}.deb /tmp/
# The package brings its recommendations (the GPU's drivers, sound, portals). Besides: a terminal,
# fonts with emoji, and an init that passes signals on. The two folders are systemd's job elsewhere
# (X11 apps don't start without the second). A container has no screen of its own: without what's
# for that (the names with a -). `sudo` asks for webde's password, and there is none until someone
# sets it (WEBDE_PASSWORD, or `passwd`): until then nobody becomes root with it. (A rule for the
# user, not Debian's group sudo: start.sh gives webde the groups that Docker gave, not that one.)
RUN apt-get update \
    && apt-get install -y /tmp/webde-*.deb sway- grim- chromium- foot fonts-dejavu-core fonts-noto-color-emoji tini sudo flatpak \
    && rm -rf /var/lib/apt/lists/* /tmp/webde-*.deb \
    && useradd --create-home --uid 1000 --shell /bin/bash webde \
    && echo 'webde ALL=(ALL:ALL) ALL' > /etc/sudoers.d/webde && chmod 440 /etc/sudoers.d/webde \
    && install -d -o webde -g webde -m 700 /run/user/1000 \
    && install -d -m 1777 /tmp/.X11-unix
COPY contrib/docker/start.sh /usr/local/bin/webde-container
COPY contrib/docker/as-user.sh /usr/local/bin/webde-user
COPY contrib/docker/password.sh /usr/local/bin/webde-password
COPY contrib/docker/apps.sh /usr/local/bin/webde-apps
COPY contrib/docker/apt.conf /etc/apt/apt.conf.d/90webde
RUN ln -s webde-user /usr/local/bin/webde
# It starts as root, to install apps (apps.sh, and for `docker exec webde apt-get …`). WebDE
# and the apps run as webde.
WORKDIR /home/webde
ENV XDG_RUNTIME_DIR=/run/user/1000 LANG=C.UTF-8 WEBDE_LISTEN=0.0.0.0:8080
# Flatpaks' menu entries, for the apps that look for others; and AppImages unpack themselves, as they
# can't be mounted in a container.
ENV XDG_DATA_DIRS=/home/webde/.local/share/flatpak/exports/share:/usr/local/share:/usr/share APPIMAGE_EXTRACT_AND_RUN=1
# Settings, logins and the apps' own files.
VOLUME /home/webde
EXPOSE 8080
HEALTHCHECK --start-period=20s CMD bash -c 'exec 3<>/dev/tcp/127.0.0.1/8080 && printf "GET /api/ping HTTP/1.0\r\nHost: localhost\r\n\r\n" >&3 && grep -q " 200 " <&3'
ENTRYPOINT ["tini", "-g", "--", "webde-container"]
