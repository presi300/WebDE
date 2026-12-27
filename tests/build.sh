#!/bin/sh
# Builds what the wire and browser tests run, and only what changed: the
# page's new files alone make cargo compile the whole program again (it has
# them in it), so the page isn't built for nothing. With `example`, the
# example shell and the website too.
set -e
cd "$(dirname "$0")/.."

# older BUILT SOURCES…: there's no BUILT, or one of the sources is newer.
older() {
    built=$1
    shift
    [ ! -e "$built" ] || [ -n "$(find "$@" -newer "$built" -print -quit)" ]
}

library="web/package.json web/package-lock.json web/tsconfig.base.json web/packages/client/package.json web/packages/client/src"
shell=web/packages/shell
example=web/examples/minimal-shell
site=web/packages/site
# (Before cargo, which would build it too, but then compile twice: once more
# for the files that appeared meanwhile.)
if older $shell/dist/index.html $library web/packages/kit/package.json web/packages/kit/src $shell/package.json $shell/tsconfig.json $shell/vite.config.ts $shell/index.html $shell/src $shell/public; then
    [ -d web/node_modules ] || (cd web && npm ci --silent --no-audit --no-fund)
    (cd web && npm run build --silent >/dev/null)
fi
if [ "$1" = example ] && older $example/dist/index.html $library $(find $example -maxdepth 1 -type f) $example/src; then
    (cd web && npm run build --silent -w @webde/minimal-shell >/dev/null)
fi
if [ "$1" = example ] && older $site/dist/index.html $library contrib/docker/compose.yaml web/packages/kit/src $shell/src $shell/vite.config.ts $(find $site -maxdepth 1 -type f) $site/src $site/public; then
    (cd web && npm run build --silent -w @webde/site >/dev/null)
fi
cargo build --release --quiet
# The stand-in login service (test_login_services.py).
cargo build --release --quiet -p webde-ticket --example fake_auth
