# WebDE: notes for coding agents

WebDE is a Wayland desktop whose window manager and shell run in a web page. One Rust
binary (`src/`) is both the web server and, as separate processes, each desktop session's
compositor; the page is React + TypeScript (`web/`).

Read before changing code:
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how the parts fit, and where things live.
- [docs/CONVENTIONS.md](docs/CONVENTIONS.md): the rules for new code. Follow them.
- [docs/REFERENCE.md](docs/REFERENCE.md): every option, the HTTP API and the wire protocol.
- [docs/DESIGN.md](docs/DESIGN.md): how the default shell's UI should look, behave and
  read. Read it before designing or restyling a screen.
- [docs/COMPONENTS.md](docs/COMPONENTS.md): the reusable components the shell is built
  from: what the kit has, what it needs, and in what order to build it.
- [docs/SHELLS.md](docs/SHELLS.md) and [docs/APPS.md](docs/APPS.md): building a shell on the
  client library; apps in WebDE.

The essentials:
- Never run `cargo fmt`: the code isn't rustfmt-formatted.
- The developer's own WebDE may be running (by default on port 8080). Don't stop, restart
  or connect to it, and don't end its sessions. Test against a WebDE of your own on a spare
  port with temporary folders, as `tests/smoke.sh` does.
- Tests must not change anything user-wide (sound volumes, settings, files outside their
  own folders).
- Before calling work done: `nix develop -c ./tests/all.sh` (build without warnings,
  clippy, unit tests, typecheck, the smoke, session, recovery, shell and default shell tests). For changes to the
  default shell, also run it in a browser against your own WebDE.
- New files need `git add` before a Nix build.
