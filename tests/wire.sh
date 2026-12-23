#!/bin/sh
# The wire tests: builds WebDE if it changed, then runs tests/wire with pytest. They talk to
# a WebDE of their own (spare port, temporary folders) over HTTP and the wire
# protocol, with no browser. Run inside `nix develop`:
#   nix develop -c ./tests/wire.sh                   all of them, up to 10 at a time
#   nix develop -c ./tests/wire.sh session/test_x11.py
#   nix develop -c ./tests/wire.sh -k clipboard      those with that in their name
#   nix develop -c ./tests/wire.sh --lf              those that failed last time
# tests/README.md says more.
set -e
cd "$(dirname "$0")/.."
./tests/build.sh
cd tests/wire
# All of them: several at a time. They mostly wait, so one for each of the
# machine's threads, up to 10 (on one with 12: 55 s, 12 at a time 50 s, 6 80 s).
if [ $# = 0 ]; then
    jobs=$(nproc)
    [ "$jobs" -le 10 ] || jobs=10
    set -- -n "$jobs"
fi
exec python3 -m pytest "$@"
