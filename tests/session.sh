#!/bin/sh
# Session test: builds WebDE, then runs tests/session_test.py: a WebDE of its
# own, with the test apps in tests/apps, over the wire protocol (no browser).
# Run inside `nix develop` (the apps need its Python GTK and D-Bus):
#   nix develop -c ./tests/session.sh [--keep] [--only windows,x11,...]
set -e
cd "$(dirname "$0")/.."
cargo build --release --quiet
exec python3 tests/session_test.py "$@"
