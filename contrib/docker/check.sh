#!/bin/sh
# Tries a WebDE image out: starts it with an app and another to install, and waits until Docker calls
# it healthy, the app and X11 (for X11 apps) run in it, not as root, and the other app is installed.
# No port of this machine's is used.
#   contrib/docker/check.sh webde
set -eu
# (With an app named, WebDE starts a session for it.)
id=$(docker run -d -e WEBDE_APPS=xterm "$1" foot)
trap 'docker rm -f -v "$id" >/dev/null' EXIT
# (1000: the user webde.)
runs() { docker top "$id" -eo uid,pid,args | grep -q "^ *1000 .*$1"; }
for _ in $(seq 120); do
    if [ "$(docker inspect -f '{{.State.Health.Status}}' "$id")" = healthy ] && runs '[ /]foot$' && runs '[ /]Xwayland ' \
        && docker logs "$id" 2>&1 | grep -q '^Installed xterm$'; then
        # As the guide says to do it: as webde, though `docker exec` is root.
        [ "$(docker exec "$id" webde-user id -un)" = webde ]
        docker exec "$id" webde --version
        echo "the container is healthy, runs an app and X11, and installed an app"
        exit 0
    fi
    sleep 1
done
docker logs "$id"
docker top "$id" -eo uid,pid,args
docker exec "$id" sh -c 'tail -n 40 /home/webde/.local/state/webde/logs/session-*.log'
echo "the container isn't healthy, doesn't run the app and X11, or didn't install the app"
exit 1
