#!/bin/sh
# Runs a command with what a login gives it: an XDG_RUNTIME_DIR, a D-Bus session bus and a sound
# server (tests/apps/pipewire.py), all its own. For machines that nobody is logged in to, such as
# CI's, where sessions, their sound and some test apps wouldn't start without:
#   nix develop -c ./tests/as-login.sh ./tests/all.sh wire
set -eu
tests=$(realpath "$(dirname "$0")")
folder=$(mktemp -d /tmp/webde-login-XXXXXX)
mkdir -m 700 "$folder/run"
mkfifo "$folder/stop" "$folder/said"
# The configuration that came with it: Nix's dbus-daemon looks for it in /etc/dbus-1 by itself,
# which only NixOS has.
conf=$(dirname "$(dirname "$(realpath "$(command -v dbus-daemon)")")")/share/dbus-1/session.conf
dbus-daemon --config-file="$conf" --nofork --nopidfile --address="unix:path=$folder/run/bus" &
bus=$!
# It ends once nothing holds its input open.
python3 "$tests/apps/pipewire.py" "$folder" < "$folder/stop" > "$folder/said" &
sound=$!
exec 9> "$folder/stop"
trap 'exec 9>&-; kill "$bus" 2>/dev/null || true; wait "$sound" "$bus" || true; rm -rf "$folder"' EXIT
read -r said < "$folder/said"
[ "$said" = ready ] || { echo "PipeWire didn't start" >&2; exit 1; }
tries=100
until [ -S "$folder/run/bus" ]; do
    tries=$((tries - 1))
    if [ "$tries" = 0 ] || ! kill -0 "$bus" 2>/dev/null; then echo "The D-Bus session bus didn't start" >&2; exit 1; fi
    sleep 0.05
done
XDG_RUNTIME_DIR="$folder/run" DBUS_SESSION_BUS_ADDRESS="unix:path=$folder/run/bus" \
    PIPEWIRE_REMOTE="$folder/pipewire-0" PULSE_SERVER="unix:$folder/pulse/native" "$@" 9>&-
