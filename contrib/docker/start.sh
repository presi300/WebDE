#!/bin/sh
# What the container runs: a sound server of its own (apps' sound goes to the browser), then WebDE,
# with the options given to `docker run`.
set -eu
exec dbus-run-session -- sh -c '
    pipewire &
    wireplumber &
    pipewire-pulse &
    exec webde "$@"
' webde "$@"
