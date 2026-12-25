#!/bin/sh
# What the container runs. As root: makes the password in WEBDE_PASSWORD that of WebDE and of the user
# webde (for sudo), has the apps installed (apps.sh), and becomes webde. Then a sound server of its own
# (apps' sound goes to the browser) and WebDE, with the options given to `docker run`.
set -eu

if [ "$(id -u)" = 0 ]; then
    # At each start, whatever they were. WebDE gets only a hash of it: every app can read WebDE's
    # environment, and would have the password for sudo.
    rm -f /run/webde-password-hash
    if [ -n "${WEBDE_PASSWORD:-}" ]; then
        hash=$(printf '%s\n' "$WEBDE_PASSWORD" | webde-user webde-password) || { echo "WEBDE_PASSWORD can't be used: see above" >&2; exit 1; }
        # Not for sudo where the container's root can change the kernel's settings (Docker's
        # systempaths=unconfined, for Flatpaks): that's root on the machine around it.
        if [ -w /proc/sys/kernel/core_pattern ]; then
            echo "sudo stays off: with this container's security options, it would give control of the machine around it" >&2
        else
            printf 'webde:%s\n' "$WEBDE_PASSWORD" | chpasswd
        fi
        echo "$hash" > /run/webde-password-hash
    fi
    unset WEBDE_PASSWORD
    # Flatpak only installs apps when there's a system bus.
    if webde-apps sandbox; then
        mkdir -p /run/dbus
        dbus-daemon --system --fork --nopidfile || echo "No system bus: Flatpaks can't be installed" >&2
    fi
    # Apps are installed beside WebDE, which doesn't wait for them: they show up in the app menu when
    # they're there. (From a shell that ends: what's run next has no child it doesn't know.)
    (webde-apps install &)
    unset WEBDE_APPS WEBDE_FLATPAKS
    exec webde-user "$0" "$@"
fi
[ -z "${WEBDE_APPS:-}${WEBDE_FLATPAKS:-}" ] || echo "WEBDE_APPS and WEBDE_FLATPAKS only work in a container that starts as root, without \`user\` or \`USER webde\`" >&2

exec dbus-run-session -- sh -c '
    pipewire &
    wireplumber &
    pipewire-pulse &
    exec /usr/bin/webde "$@"
' webde "$@"
