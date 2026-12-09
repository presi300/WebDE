#!/bin/sh
# Shell test: builds WebDE and the example shell (web/examples/minimal-shell),
# then runs tests/shell_test.py: a WebDE of its own serving that shell
# (--shell-dir), driven in headless Chromium. Run inside `nix develop`:
#   nix develop -c ./tests/shell.sh [--keep]
set -e
cd "$(dirname "$0")/.."
(cd web && npm run build --silent -w @webde/minimal-shell >/dev/null)
cargo build --release --quiet
exec python3 tests/shell_test.py "$@"
