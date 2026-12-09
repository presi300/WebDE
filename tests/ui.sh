#!/bin/sh
# Default shell test: builds WebDE, then runs tests/ui_test.py: a WebDE of
# its own driven in headless Chromium (Settings and its search, for now).
# Run inside `nix develop`:
#   nix develop -c ./tests/ui.sh [--keep]
set -e
cd "$(dirname "$0")/.."
(cd web && npm run build --silent >/dev/null)
cargo build --release --quiet
exec python3 tests/ui_test.py "$@"
