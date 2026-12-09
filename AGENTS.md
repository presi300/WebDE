# WebDE: notes for coding agents

WebDE is a Wayland desktop whose window manager and shell run in a web page. One Rust
binary (`src/`) is both the web server and, as separate processes, each desktop session's
compositor; the page is React + TypeScript (`web/`).

Read before changing code:
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how the parts fit, and where things live.
- [docs/CONVENTIONS.md](docs/CONVENTIONS.md): the rules for new code. Follow them.
- [docs/REFERENCE.md](docs/REFERENCE.md): every option, the HTTP API and the wire protocol.

The essentials:
- Never run `cargo fmt`: the code isn't rustfmt-formatted.
- The developer's own WebDE may be running (by default on port 8080). Don't stop, restart
  or connect to it, and don't end its sessions. Test against a WebDE of your own on a spare
  port with temporary folders, as `tests/smoke.sh` does.
- Tests must not change anything user-wide (sound volumes, settings, files outside their
  own folders).
- Before calling work done: `cargo build --release` without warnings,
  `cargo clippy --workspace --all-targets` clean, `cargo test --workspace`,
  `cd web && npm run typecheck`, `nix develop -c ./tests/smoke.sh`. For changes to the
  web client, also run it in a browser against your own WebDE.
- New files need `git add` before a Nix build.
