#!/bin/sh
# Recovery test: builds WebDE, then runs tests/recovery_test.py: a WebDE of
# its own whose session helpers it kills on purpose, checking they come
# back. Run inside `nix develop` (it uses the session test's apps):
#   nix develop -c ./tests/recovery.sh [--keep] [--only xwayland,...]
set -e
cd "$(dirname "$0")/.."
cargo build --release --quiet
exec python3 tests/recovery_test.py "$@"
