#!/bin/sh
# Every check before calling work done, in one command (docs/CONVENTIONS.md):
# the docs' paths, the release build without warnings, the page's size budget, clippy, the
# unit tests, the web client's typecheck and unit tests, then the wire tests (tests/wire) and
# the browser tests (tests/browser), each with WebDEs of its own on spare
# ports (tests/README.md). Run inside `nix develop`:
#   nix develop -c ./tests/all.sh
# It runs everything and lists what failed at the end.
cd "$(dirname "$0")/.."
failed=""

run() {
    name=$1
    shift
    echo "== $name"
    if "$@"; then
        echo "   $name: ok"
    else
        echo "   $name: FAILED"
        failed="$failed $name"
    fi
}

# No warnings: cargo prints them on stderr, as "warning:" lines.
build() {
    out=$(cargo build --release 2>&1) || { echo "$out"; return 1; }
    if echo "$out" | grep -q '^warning'; then
        echo "$out" | grep -A5 '^warning'
        return 1
    fi
}

# The page's main script stays small (docs/CONVENTIONS.md): parts loaded
# only when needed (the component gallery) don't count. 1 MiB: the user's
# choice (2026-12-18), roomy enough that staying under it never calls for
# contortions; going over is a question for them.
BUNDLE_BUDGET=1048576
bundle() {
    js=$(ls web/packages/shell/dist/assets/index-*.js 2>/dev/null)
    [ -n "$js" ] || { echo "no web build"; return 1; }
    size=$(wc -c < "$js")
    echo "   main script: $size bytes (budget $BUNDLE_BUDGET)"
    [ "$size" -le "$BUNDLE_BUDGET" ]
}

run docs python3 tests/docs.py
run build build
run bundle bundle
run clippy cargo clippy --workspace --all-targets --quiet -- -D warnings
run unit cargo test --workspace --quiet
run typecheck sh -c 'cd web && npm run typecheck --silent'
run web-unit sh -c 'cd web && npm test --silent'
run wire ./tests/wire.sh -n 6
run browser ./tests/browser.sh

if [ -n "$failed" ]; then
    echo "FAILED:$failed"
    exit 1
fi
echo "all passed"
