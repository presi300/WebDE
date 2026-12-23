#!/bin/sh
# Known security holes in the dependencies: Rust's (the RustSec advisories)
# and the page's and browser tests' (npm's). Needs the internet, so it isn't
# one of tests/all.sh's checks; CI runs it every week and when a lock file
# changes (.github/workflows/audit.yml). Run inside `nix develop`:
#   nix develop -c ./tests/audit.sh
# Packages that are only unmaintained are listed, but don't fail it.
cd "$(dirname "$0")/.."
failed=0
for lock in Cargo.lock fuzz/Cargo.lock crates/webde-ticket/fuzz/Cargo.lock; do
    [ -f "$lock" ] || continue
    echo "== $lock"
    cargo audit --file "$lock" || failed=1
done
for folder in web tests/browser; do
    echo "== $folder"
    (cd "$folder" && npm audit) || failed=1
done
exit $failed
