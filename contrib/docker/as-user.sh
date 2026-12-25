#!/bin/sh
# Runs a command as the container's user webde, whom WebDE and the apps run as. Under the name
# `webde` it runs WebDE that way, so that `docker exec webde webde --login-link` works although
# `docker exec` is root (for apt).
set -eu
[ "$(basename "$0")" != webde ] || set -- /usr/bin/webde "$@"
[ "$(id -u)" = 0 ] || exec "$@"
# The hash that start.sh made, in place of the password itself (which `docker exec` has, too): an app
# could read that, and become root with sudo.
unset WEBDE_PASSWORD
if [ -f /run/webde-password-hash ]; then
    WEBDE_PASSWORD_HASH=$(cat /run/webde-password-hash)
    export WEBDE_PASSWORD_HASH
fi
# The groups Docker gave (the GPU's), but not root's.
groups=$(id -G | tr ' ' '\n' | grep -vx 0 | paste -sd,)
if [ -n "$groups" ]; then groups="--groups=$groups"; else groups=--clear-groups; fi
export HOME=/home/webde USER=webde LOGNAME=webde
exec setpriv --reuid=webde --regid=webde "$groups" "$@"
