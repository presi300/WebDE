#!/bin/sh
# What the container runs. As root: makes the password in WEBDE_PASSWORD that of WebDE and of the user
# webde (for sudo), installs the apps asked for in WEBDE_APPS, and becomes webde. Then a sound server
# of its own (apps' sound goes to the browser) and WebDE, with the options given to `docker run`.
set -eu

# Apps are installed beside WebDE, which doesn't wait for them: they show up in the app menu when
# they're there. Those that are installed already (the container was only restarted) take no time.
install_apps() {
    missing=
    for app in $WEBDE_APPS; do
        # (Only names of packages: nothing apt would take for an option.)
        case $app in
            -* | *[!A-Za-z0-9.+:_-]*) echo "WEBDE_APPS: “$app” isn't the name of a package" >&2 ;;
            *) [ "$(dpkg-query -W -f '${db:Status-Status}' "$app" 2>/dev/null)" = installed ] || missing="$missing $app" ;;
        esac
    done
    [ -n "$missing" ] || return 0
    echo "Installing apps:$missing"
    export DEBIAN_FRONTEND=noninteractive
    # One at a time: a name that's wrong doesn't keep the others from being installed.
    # (Stopped while installing, it has to finish that first.)
    dpkg --configure -a || true
    apt-get update -q || true
    for app in $missing; do
        if apt-get install -y -q "$app"; then
            echo "Installed $app"
        else
            echo "Couldn't install $app: see above" >&2
        fi
    done
    rm -rf /var/lib/apt/lists/*
}

if [ "$(id -u)" = 0 ]; then
    # At each start, whatever they were. WebDE gets only a hash of it: every app can read WebDE's
    # environment, and would have the password for sudo.
    rm -f /run/webde-password-hash
    if [ -n "${WEBDE_PASSWORD:-}" ]; then
        hash=$(printf '%s\n' "$WEBDE_PASSWORD" | webde-user webde-password) || { echo "WEBDE_PASSWORD can't be used: see above" >&2; exit 1; }
        printf 'webde:%s\n' "$WEBDE_PASSWORD" | chpasswd
        echo "$hash" > /run/webde-password-hash
    fi
    unset WEBDE_PASSWORD
    # (From a shell that ends: what's run next has no child it doesn't know.)
    [ -z "${WEBDE_APPS:-}" ] || (install_apps &)
    unset WEBDE_APPS
    exec webde-user "$0" "$@"
fi
[ -z "${WEBDE_APPS:-}" ] || echo "WEBDE_APPS only works in a container that starts as root, without \`user\` or \`USER webde\`" >&2

exec dbus-run-session -- sh -c '
    pipewire &
    wireplumber &
    pipewire-pulse &
    exec /usr/bin/webde "$@"
' webde "$@"
