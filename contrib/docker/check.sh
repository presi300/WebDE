#!/bin/sh
# Tries a WebDE image out: starts it with an app, and waits until Docker calls it healthy and the
# app and X11 (for X11 apps) run in it. No port of this machine's is used.
#   contrib/docker/check.sh webde
set -eu
# (With an app named, WebDE starts a session for it.)
id=$(docker run -d "$1" foot)
trap 'docker rm -f -v "$id" >/dev/null' EXIT
runs() { docker top "$id" -eo pid,args | grep -q "$1"; }
for _ in $(seq 60); do
    if [ "$(docker inspect -f '{{.State.Health.Status}}' "$id")" = healthy ] && runs '[ /]foot$' && runs '[ /]Xwayland '; then
        echo "the container is healthy, and runs an app and X11"
        exit 0
    fi
    sleep 1
done
docker logs "$id"
docker top "$id" -eo pid,args
docker exec "$id" sh -c 'tail -n 40 ~/.local/state/webde/logs/session-*.log'
echo "the container isn't healthy, or doesn't run the app and X11"
exit 1
