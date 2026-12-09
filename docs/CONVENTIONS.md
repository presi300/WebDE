# Conventions

The rules for changing WebDE's code. They're here so the code stays in one shape and never
needs a clean-up pass of its own. [ARCHITECTURE.md](ARCHITECTURE.md) explains where things
are.

## Where new code goes

- **In the file whose job it is.** Each file starts with a header saying what it's for.
  If the new code doesn't fit any header, it gets a new file with a header of its own.
- **Server API:** one file per area under `src/server/api/`. Each area has a `route()` that
  returns an `Answer`; `NoRoute` passes the request to the next area. A new endpoint goes
  in its area's file. A new area is a new file plus one entry in the list in
  `src/server/api/mod.rs`.
- **Server modules:** the children of `src/server/` use `use super::*`. Their items are
  `pub(super)` unless something outside the server needs them.
- **The client library and the shell** (`web/packages/client`, `web/packages/shell`): the
  library never imports the shell or React (React hooks go in its `src/react.ts`). What it
  needs from the shell is supplied to it (`setPrompts`, `look`). The shell imports it only
  as `@webde/client` (its `src/index.ts`); export what a shell needs there.
- **Session layers** (`web/packages/client/src/session/`): a feature goes in the layer it belongs to
  (connection → windows → move → pointer → keyboard → Session). Something needed from a
  later layer is declared `abstract` in the earlier one, so tsc checks that it's provided.
  Fields used by more than one layer are `protected`; the rest are `private`. Types of the
  wire format go in `types.ts`.
- **Splitting files:** there's no line limit. Split a file when the code calls for it: it
  holds jobs that don't depend on each other, or one part keeps changing on its own. Move
  the code unchanged first, then change it in a separate step, so the move is easy to check.

## One source for everything

- **No magic values.** A timing, limit or threshold gets a named constant at the top of its
  file. A doc comment says why that value: what's traded against what. Exceptions: how long
  a toast shows, and offsets in a wire format documented next to the format.
- **Settings.** A value a user could reasonably want to change goes into config, not into a
  constant: a field in `src/config.rs`'s `Config` with its built-in default. That alone
  makes it settable in every layer (`src/settings.rs`): the defaults file (and so
  `services.webde.settings`), `WEBDE__…` variables, config.toml and `--set`. Give it a row in
  Settings when people will change it there (an entry in a list under
  `web/packages/shell/src/components/settings/`, with words people would search for it by;
  rarely needed ones `advanced`), and a row in REFERENCE.md's options table.
  A named flag and variable (`--max-fps`, `WEBDE_MAX_FPS`) are for settings commonly given
  at launch; add them to `Cli::named` too. A setting the service or login session relies
  on (an address, a secret) goes in `settings::DEPLOYMENT`. Settings a browser keeps for
  itself get a server default under `[browser]`, and store only the browser's own choices.
  The shell's settings take defaults from `[shell]`; shell.json keeps only changes.
- **Shared data.** Anything both the server and the page need (such as the single-instance
  apps list) is owned by the server, which sends it. The page never keeps its own copy.
- **Wire protocol and API.** A new message or endpoint is added to REFERENCE.md's lists in
  the same change.

## Security

- **Parsing.** Anything read from a browser before it's trusted goes in
  `src/server/parse.rs`. That file stays standard library only, so the fuzz target can
  include it. New parsing gets a case in its tests.
- **Responses.** Response headers are written only through `respond` (`src/server/http.rs`).
  It refuses header values with line breaks and adds the security headers.
- **No inline scripts.** The Content-Security-Policy runs only the page's own script files.
  A server-made page that needs a script (like the hand-off page) uses a per-response nonce.
  Inline styles are allowed (React uses them).
- **Secrets.** Store hashes of secrets where you can (device cookies, login links, the
  password). Files holding secrets or their hashes are written with `access::write_private`
  (mode 0600).

## Errors and logging

- **Rust errors.** Set-up and I/O code returns `Result<_, Box<dyn std::error::Error>>`. A
  function whose error is a message for people may return `Result<_, String>`. There's no
  error-handling crate.
- **Unwrapping.** Only `unwrap()` what can't fail. A panic in a session ends that desktop,
  with a crash report. Anything an app or a browser sends is handled, never unwrapped.
- **Telling the user.** A failure the user should know about reaches the page: from a session
  through `State::error_to_page` (the page shows it), from the API as a JSON `error` with a
  fitting status. Failing silently isn't allowed.
- **Log levels** (`tracing`):
  - `error`: something broke for the user
  - `warn`: unexpected, but handled
  - `info`: what happened in a session's or the server's life (start, stop, a device logged
    in, a helper ready)
  - `debug`: detail for chasing a problem
  - `trace`: per-frame detail
- **Log messages** are plain sentences, lowercase unless they start with a name, without a
  final full stop. They say what failed and what happens instead, e.g.
  `"{e}; using the password set in WebDE instead"`.

## Style

- **Never run `cargo fmt`.** The code isn't rustfmt-formatted; one run would rewrite every
  file and bury real changes. Match the style around you.
- **Clippy.** `cargo clippy --workspace --all-targets` stays clean. A lint is silenced only
  with `#[allow(...)]` on the smallest item, with a comment saying why.
- **TypeScript** is strict. There's no linter or formatter: follow the file you're in.
- **Comments say why, not what.** Every file starts with a header (`//!` in Rust, `//` in
  TypeScript) saying what the file is for. When the code changes, its comments change in the
  same edit.
- **Names** follow each language's usual style. Wire messages are named in snake_case
  (`t: 'new_toplevel'`), and their fields are short.
- **Text people read** (UI, errors shown in the page, docs) is plain and short. It says what
  happens, not how it's built (backlog item 25 is the full pass).
- **The default shell's UI** is built from its component kit (`web/packages/shell/src/kit/`,
  shown at `#gallery` on the page):
  - Sizes, colours and corners come from the tokens in `kit/tokens.css` (`--space-*`,
    `--text-*`, `--radius*`, `--surface*`, `--text*`, `--accent*`): no raw pixel sizes or
    colours in new CSS. Text on the accent uses `--on-accent`; the accent as text uses
    `--accent-text` (both worked out for contrast in `kit/theme.ts`).
  - Every control (buttons, fields, chips, tabs) has the same corners, `--radius-control`;
    panels and windows `--radius`; only switches, badges and swatches are round.
  - Icons are Lucide (`lucide-react`) through the kit's `Icon`, never emoji.
  - A new kind of control goes into the kit (with its hover, pressed, focus and disabled
    looks) and the gallery, then into the screen that needs it.
  - Anything floating (menus, popovers, dialogs) uses the kit's overlays: they keep keys
    away from apps while open and give the keyboard back when they close. Escape goes to
    the innermost: a control that uses it (a search clearing its text) stops it; overlays
    act on it after that, and only on keys from inside themselves.
  - Right-click menus: `openMenu(e, items)` (`components/ui.tsx`) with the kit's
    `MenuItem` (Lucide icons). Questions: `ask`, `confirmDialog`, `choose`.
  - The page's main script stays under 500 KB (`tests/all.sh` checks). Big parts that are
    seldom needed load on demand (`import()`), like the gallery.

## Tests

- **Tests never touch anything outside their own folders and processes.** A developer's own
  WebDE may be running (by default on port 8080). Tests start their own on a spare port with
  temporary folders, and never restart it or end its sessions.
- **No user-wide state either.** For example, `pacat --volume` is remembered by WirePlumber
  for every later pacat. Sound a test plays must not be able to move to the user's own
  outputs (`node.dont-reconnect=true`).
- A test that starts processes kills only those it started, found by a marker in their
  environment.

## Before calling work done

1. `nix develop -c ./tests/all.sh` passes. It runs, and lists what failed:
   - `cargo build --release` with no warnings, and `cargo clippy --workspace --all-targets`
     clean;
   - `cargo test --workspace`;
   - `cd web && npm run typecheck`;
   - the smoke test, the session test, the recovery test, the shell test and the default
     shell test (`tests/smoke.sh`, `tests/session.sh`, `tests/recovery.sh`,
     `tests/shell.sh`, `tests/ui.sh`; each runs alone too, `--keep` keeps its logs).
2. A new thing a session does for apps gets a check in the session test (with a test app
   in `tests/apps/` if needed); a fixed bug gets one where it can.
3. Anything the default shell does: run it in a browser against a WebDE on a spare port,
   and give what can be checked a step in the default shell test (`tests/ui_test.py`).
   Changes to the client library: SHELLS.md updated for anything a shell uses.
4. REFERENCE.md updated for any new option, endpoint or message. ARCHITECTURE.md updated if
   the change moves where something lives.
5. New files are added to git (`git add`) before a Nix build: Nix only sees tracked files.
