#!/bin/sh
# Tries a WebDE image out: starts it with an app and another to install, and waits until Docker calls
# it healthy, the app and X11 (for X11 apps) run in it, not as root, and the other app is installed.
# Also that sudo and WebDE take the password it was given, also after a restart, that no app can read
# it, and that sudo takes none in a container that was given none. Then a container in place of the
# first, with the same volume: what was installed with apt comes back. And one with the options for
# Flatpaks, where sudo has to stay off.
# No port of this machine's is used.
#   contrib/docker/check.sh webde
set -eu
# (With an app named, WebDE starts a session for it.)
password='check: a pass'
id=$(docker run -d -e WEBDE_APPS=xterm -e WEBDE_PASSWORD="$password" "$1" foot)
locked=$(docker run -d "$1")
loose=$(docker run -d --security-opt systempaths=unconfined -e WEBDE_PASSWORD="$password" "$1")
next=
trap 'docker rm -f -v "$id" "$locked" "$loose" $next >/dev/null' EXIT
# What root's id is, as the user webde with that password.
as_root() { echo "$2" | docker exec -i "$1" webde-user sudo -k -S -p '' id -u 2>/dev/null; }
# (1000: the user webde.)
runs() { docker top "$id" -eo uid,pid,args | grep -q "^ *1000 .*$1"; }
for _ in $(seq 120); do
    if [ "$(docker inspect -f '{{.State.Health.Status}}' "$id")" = healthy ] && runs '[ /]foot$' && runs '[ /]Xwayland ' \
        && docker logs "$id" 2>&1 | grep -q '^Installed xterm$'; then
        # As the guide says to do it: as webde, though `docker exec` is root.
        [ "$(docker exec "$id" webde-user id -un)" = webde ]
        [ "$(as_root "$id" "$password")" = 0 ] || { echo "sudo doesn't take the password"; exit 1; }
        for tried in "$password" ''; do
            ! as_root "$locked" "$tried" || { echo "sudo works without a password set"; exit 1; }
        done
        ! as_root "$loose" "$password" || { echo "sudo works where it's root on this machine"; exit 1; }
        docker logs "$loose" 2>&1 | grep -q '^sudo stays off' || { echo "it doesn't say that sudo is off"; exit 1; }
        ! docker exec "$id" webde-user sh -c 'cat /proc/[0-9]*/environ 2>/dev/null; env' | grep -aq "$password" || { echo "apps can read the password"; exit 1; }
        # (There's a password: another device can be paired.)
        docker exec "$id" webde --login-link --device check >/dev/null 2>&1 || { echo "WebDE didn't take the password"; exit 1; }
        hash=$(docker exec "$id" cat /run/webde-password-hash)
        docker restart "$id" >/dev/null
        sleep 3
        [ "$(docker exec "$id" cat /run/webde-password-hash)" = "$hash" ] || { echo "a restart locks every device"; exit 1; }
        docker exec "$id" sh -c 'apt-get update -q && apt-get install -y -q tree' >/dev/null 2>&1
        docker stop "$id" >/dev/null
        next=$(docker run -d --volumes-from "$id" "$1")
        for _ in $(seq 60); do ! docker logs "$next" 2>&1 | grep -q '^Installed tree$' || break; sleep 1; done
        docker exec "$next" tree --version >/dev/null || { docker logs "$next"; echo "an app installed with apt isn't in the next container"; exit 1; }
        # (It was in WEBDE_APPS, and isn't now.)
        ! docker exec "$next" which xterm >/dev/null || { echo "an app that's off WEBDE_APPS came back"; exit 1; }
        docker exec "$next" webde --version
        echo "the container is healthy, runs an app and X11, and installed an app; sudo asks for its password; the next container has the apps"
        exit 0
    fi
    sleep 1
done
docker logs "$id"
docker top "$id" -eo uid,pid,args
docker exec "$id" sh -c 'tail -n 40 /home/webde/.local/state/webde/logs/session-*.log'
echo "the container isn't healthy, doesn't run the app and X11, or didn't install the app"
exit 1
