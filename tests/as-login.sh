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
dbus-daemon --session --nofork --nopidfile --address="unix:path=$folder/run/bus" &
bus=$!
# It ends once nothing holds its input open.
python3 "$tests/apps/pipewire.py" "$folder" < "$folder/stop" > "$folder/said" &
sound=$!
exec 9> "$folder/stop"
trap 'exec 9>&-; kill "$bus"; wait "$sound" "$bus" || true; rm -rf "$folder"' EXIT
read -r said < "$folder/said"
[ "$said" = ready ] || { echo "PipeWire didn't start" >&2; exit 1; }
XDG_RUNTIME_DIR="$folder/run" DBUS_SESSION_BUS_ADDRESS="unix:path=$folder/run/bus" \
    PIPEWIRE_REMOTE="$folder/pipewire-0" PULSE_SERVER="unix:$folder/pulse/native" "$@" 9>&-
