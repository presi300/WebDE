#!/bin/sh
# WebDE smoke test: builds WebDE, then runs tests/smoke.py against a WebDE of
# its own (spare port, temporary folders). Run inside `nix develop`:
#   nix develop -c ./tests/smoke.sh [--keep] [--no-gpu]
set -e
cd "$(dirname "$0")/.."
(cd web && npm run build --silent >/dev/null)
cargo build --release --quiet
exec python3 tests/smoke.py "$@"
