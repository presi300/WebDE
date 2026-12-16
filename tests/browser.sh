#!/bin/sh
# The browser tests: builds WebDE and the example shell, then runs
# tests/browser with Playwright in the dev shell's Chromium. Run inside
# `nix develop`:
#   nix develop -c ./tests/browser.sh                  all of them
#   nix develop -c ./tests/browser.sh launcher         files with that in their name
#   nix develop -c ./tests/browser.sh -g "Alt\+Tab"    tests with that in theirs
#   nix develop -c ./tests/browser.sh --last-failed    those that failed last time
# tests/README.md says more.
set -e
cd "$(dirname "$0")/.."
(cd web && npm run build --silent >/dev/null && npm run build --silent -w @webde/minimal-shell >/dev/null)
cargo build --release --quiet
cd tests/browser
# Its packages (Playwright without a browser of its own), when they changed.
if [ ! -e node_modules/.package-lock.json ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci --silent --no-audit --no-fund
fi
npx tsc --noEmit
CHROMIUM=$(command -v chromium) exec npx playwright test "$@"
