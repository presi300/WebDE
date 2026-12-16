#!/bin/sh
# The wire tests: builds WebDE, then runs tests/wire with pytest. They talk to
# a WebDE of their own (spare port, temporary folders) over HTTP and the wire
# protocol, with no browser. Run inside `nix develop`:
#   nix develop -c ./tests/wire.sh                   all of them
#   nix develop -c ./tests/wire.sh session/test_x11.py
#   nix develop -c ./tests/wire.sh -k clipboard      those with that in their name
#   nix develop -c ./tests/wire.sh --lf              those that failed last time
# tests/README.md says more.
set -e
cd "$(dirname "$0")/.."
cargo build --release --quiet
cd tests/wire
exec python3 -m pytest "$@"
