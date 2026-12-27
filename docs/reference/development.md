# Development

Working on WebDE: the web client with hot reload, builds without it, the checks and the fuzz
targets. Start with [ARCHITECTURE.md](../ARCHITECTURE.md) (how the parts fit, where things live) and
[CONVENTIONS.md](../CONVENTIONS.md) (the rules for new code, and the checks before calling work
done).

## The web client, with hot reload

The web client is npm workspaces in `web/`: the client library (`packages/client`), the
components (`packages/kit`), the default shell (`packages/shell`), the
[website](website.md) (`packages/site`) and the example shell (`web/examples/minimal-shell`; building a
shell of your own: [SHELLS.md](../SHELLS.md)). To work on the shell with hot reload, run a WebDE of your own
on a spare port (not the one you use) and point the dev server at it:

```sh
WEBDE_LISTEN=127.0.0.1:18080 WEBDE_RUNTIME_DIR=/tmp/webde-dev/run \
  WEBDE_CONFIG=/tmp/webde-dev/config.toml cargo run --release
cd web && WEBDE_DEV_TARGET=127.0.0.1:18080 npm run dev
# open the login link WebDE printed with the dev server's address instead
# (http://localhost:5173/login?t=…)
```

The dev server forwards the API, the session sockets and the login pages (`WEBDE_DEV_TARGET`,
default `127.0.0.1:8080`).

In the browser console, `webde.manager` and `webde.shell` give access to the sessions and the shell
settings.

### The GPU on systems other than NixOS

The libraries from Nix don't find your system's drivers there. For AMD and Intel, get them from Nix too:

```sh
export WEBDE_DRIVERS=$(nix build --no-link --print-out-paths --inputs-from . nixpkgs#mesa)
```

before `cargo run` (`nix run .` does it by itself). WebDE's own processes use them, apps don't: the
test apps, which come from Nix, have no GPU there, so tests about it can fail.

## Building without the web client

`WEBDE_SKIP_WEB_BUILD=1 cargo build` skips rebuilding the client.
`cargo build --no-default-features` builds WebDE without it (no npm), to run with `--shell-dir`.

## Checks

`nix develop -c ./tests/all.sh` runs all of them, the build and clippy. Each test starts a WebDE of
its own (own port and folders; a running WebDE isn't touched). `nix develop -c ./tests/wire.sh` runs
those without a browser: the server, what a session does for apps, and recovering from crashes;
`nix develop -c ./tests/browser.sh` uses the default shell and the example shell in headless
Chromium. CI runs the same for each push ([CI and releases](../RELEASING.md)). [tests/README.md](../../tests/README.md) says more. `cargo test` runs the unit tests,
`cd web && npm test` the page's.

## Fuzz targets

The fuzz targets (`fuzz/`, `crates/webde-ticket/fuzz/`) run with cargo-fuzz; with Nix's stable Rust:
`cd fuzz && RUSTC_BOOTSTRAP=1 nix shell nixpkgs#cargo-fuzz -c cargo fuzz run -s none http` (inside
`nix develop`; `-- -max_total_time=60` stops it after a minute). The others are `pairing` and
`verify`, in `crates/webde-ticket/fuzz`.

## Known holes in the dependencies

`nix develop -c ./tests/audit.sh` looks for them (RustSec's advisories and npm's; it needs the
internet, so `all.sh` doesn't). CI runs it every week. For one it finds, `cargo update -p <name>` or
`npm update <name>` usually is enough; run all the checks after.
