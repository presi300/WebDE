# WebDE: notes for coding agents

WebDE is a Wayland desktop whose window manager and shell run in a web page. One Rust
binary (`src/`) is both the web server and, as separate processes, each desktop session's
compositor; the page is React + TypeScript (`web/`).

Read before changing code:
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how the parts fit, and where things live.
- [docs/CONVENTIONS.md](docs/CONVENTIONS.md): the rules for new code. Follow them.
  Its ["Where a new file goes"](docs/CONVENTIONS.md#where-a-new-file-goes) says which
  folder; `src/`'s top level isn't it, almost always.
- [docs/README.md](docs/README.md): the index of all the docs, a page per topic. Among them
  [the options](docs/guide/options.md), [the HTTP API](docs/reference/http-api.md) and
  [the wire protocol](docs/reference/wire-protocol.md).
- [docs/DESIGN.md](docs/DESIGN.md): how the default shell's UI should look, behave and
  read. Read it before designing or restyling a screen.
- [docs/COMPONENTS.md](docs/COMPONENTS.md): the reusable components the shell is built
  from, and their rules.
- [docs/WRITING.md](docs/WRITING.md): how to write documentation. It exists twice: `docs/` for you and
  other developers, and `manual/` for people who use WebDE (the website). Read it before writing or
  changing a page of either, and change both.
- [docs/SHELLS.md](docs/SHELLS.md) and [docs/APPS.md](docs/APPS.md): building a shell on the
  client library; apps in WebDE.

Before writing any UI or UX (a new screen, a restyle, a new component, a change to how
something behaves for the user):
- Look at the design canvas, https://claude.ai/artifact/SFRxSrEXvYi7kFD7CSnPFG (read it with
  the claude-artifacts tools). Check the "Round 2" page for the screen you're working on, and
  the "Components" page for the parts it's built from. They are a reference, not a spec: see
  DESIGN.md's "Direction".
- Use the frontend-design skill (`frontend-design:frontend-design`), alongside DESIGN.md and
  COMPONENTS.md. Where the skill's general advice and DESIGN.md disagree, DESIGN.md wins: the
  shell keeps its current look.

The essentials:
- Never run `cargo fmt`: the code isn't rustfmt-formatted.
- Smithay is a patched copy in `vendor/smithay`, not the crates.io release. Don't change it
  without reading [vendor/README.md](vendor/README.md).
- The developer's own WebDE may be running (by default on port 8080). Don't stop, restart
  or connect to it, and don't end its sessions. Test against a WebDE of your own on a spare
  port with temporary folders, as the tests do (`tests/README.md`).
- Tests must not change anything user-wide (sound volumes, settings, files outside their
  own folders).
- Before calling work done: `nix develop -c ./tests/all.sh` (build without warnings,
  clippy, unit tests, typecheck, the wire and browser tests). For changes to the
  default shell, also run it in a browser against your own WebDE.
- New files need `git add` before a Nix build.
