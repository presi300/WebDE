# Conventions

The rules for changing WebDE's code. They're here so the code stays in one shape and never
needs a clean-up pass of its own. [ARCHITECTURE.md](ARCHITECTURE.md) explains where things
are.

## Where new code goes

First see if a file already has the job: each starts with a header saying what it's for
([ARCHITECTURE.md](ARCHITECTURE.md#where-things-live) lists them all). Code that fits no
header gets a new file.

### Where a new file goes

| You're adding | It goes in |
|---|---|
| something the server does for every session, or for the machine | `src/server/` |
| an HTTP endpoint | its area's file in `src/server/api/` |
| who may log in, and how | `src/login/` |
| a Wayland protocol, or something for X11 apps | `src/wayland/`, a file per protocol (small ones that belong together share one) |
| a kind of input device | `src/input/` |
| how windows are drawn, encoded or sent | `src/picture/` |
| sound | `src/sound/` |
| video from a browser for apps | `src/feed/` |
| something apps reach over D-Bus | `src/services/` |
| the life of a session: its apps, saving, recovery | `src/session/` |
| something both the server and the sessions use | `src/`, next to `main.rs` (nothing else goes there) |
| how the page talks to WebDE, or anything another shell would need too | `web/packages/client/src/` |
| a part of the default shell's screen | its folder in `web/packages/shell/src/components/` |
| a button, field, menu… that says nothing about WebDE | `web/packages/kit/src/` (see [COMPONENTS.md](COMPONENTS.md)) |
| a setting's row | its section's file in `web/packages/shell/src/components/settings/` |
| something `webde --menuconfig` sets up | `src/setup/` (a setting: a row in its `menu.rs`, if people will change it there) |
| a unit test | with the code: `#[cfg(test)]` in Rust (`<module>/tests.rs` when it's long), `name.test.ts` next to `name.ts` |
| a test of what apps or a browser see | `tests/wire/` or `tests/browser/` (see [tests/README.md](../tests/README.md)) |
| a small app for tests | `tests/apps/` |
| packaging | `nix/`, or `contrib/` for everyone else |

- **A new file** starts with a header: what it's for, and anything surprising about how it
  works. Then it's listed in ARCHITECTURE.md, and a Rust one in its folder's `mod.rs`.
- **A new folder** is worth it for three files or more with one job, described in a sentence
  without "and other things". Its `mod.rs` says that sentence. Two levels are enough:
  `src/<job>/<file>.rs`.
- **Names:** Rust files `snake_case.rs`. In the shell, `PascalCase.tsx` for a file named
  after the component in it, `camelCase.ts(x)` for the rest. Tests `test_topic.py` and
  `topic.spec.ts`. A name says the job, not the technique (`clipboard`, not `utils`).
- **Moving a file** is a commit of its own with no other change, so it's easy to check and
  Git keeps its history. `tests/docs.py` (part of `tests/all.sh`) finds paths in the docs
  that no longer exist.

### Inside the parts

- **Server API:** one file per area under `src/server/api/`. Each area has a `route()` that
  returns an `Answer`; `NoRoute` passes the request to the next area. A new endpoint goes
  in its area's file. A new area is a new file plus one entry in the list in
  `src/server/api/mod.rs`.
- **Server modules:** those that answer requests (`http.rs`, `login.rs`, `proxy.rs`,
  `shell.rs`, `api/`) use `use super::*`. Their items are
  `pub(super)` unless something outside the server needs them.
- **The client library and the shell** (`web/packages/client`, `web/packages/shell`): the
  library never imports the shell or React (React hooks go in its `react.ts`). What it
  needs from the shell is supplied to it (`setPrompts`, `look`). The shell imports it only
  as `@webde/client` (its `index.ts`); export what a shell needs there. An exported object's
  class has a name (`class Look`, not `new (class …)`): the package's types need it.
- **The kit** (`web/packages/kit`) imports neither the library nor the shell, so that it works in
  other projects. What it needs from WebDE is handed to it (`onOverlayClosed`).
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
  rarely needed ones `advanced`), and a row in [Options](guide/options.md).
  A named flag and variable (`--max-fps`, `WEBDE_MAX_FPS`) are for settings commonly given
  at launch; add them to `Cli::named` too. A setting the service or login session relies
  on (an address, a secret) goes in `settings::DEPLOYMENT`. Settings a browser keeps for
  itself get a server default under `[browser]`, and store only the browser's own choices.
  The shell's settings take defaults from `[shell]`; shell.json keeps only changes.
- **Shared data.** Anything both the server and the page need (such as the single-instance
  apps list) is owned by the server, which sends it. The page never keeps its own copy.
- **Wire protocol and API.** A new message or endpoint is added to
  [HTTP API](reference/http-api.md) or [Wire protocol](reference/wire-protocol.md) in the same change.

## Security

- **Parsing.** Anything read from a browser before it's trusted goes in
  `src/server/parse.rs`. That file stays standard library only, so the fuzz target can
  include it. New parsing gets a case in its tests.
- **Responses.** Response headers are written only through `respond` (`src/server/http.rs`).
  It refuses header values with line breaks and adds the security headers. Give what the browser
  may keep a `Cache-Control`: `respond` adds the `ETag` and answers 304.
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
  happens, not how it's built.
- **The default shell's UI** is built from its component kit (`web/packages/kit`, `@webde/kit`,
  shown at `#gallery` on the page):
  - Sizes, colours and corners come from the tokens in the kit's `tokens.css` (`--space-*`,
    `--text-*`, `--radius*`, `--surface*`, `--text*`, `--accent*`): no raw pixel sizes or
    colours in new CSS. Text on the accent uses `--on-accent`; the accent as text uses
    `--accent-text` (both worked out for contrast in its `theme.ts`).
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
  - The page's main script stays under 1 MiB (`tests/all.sh` checks); going over it is the
    project owner's call, not a reason to split code. Big parts that are
    seldom needed load on demand (`import()`), like the gallery.

## Tests

How to run and write them: [tests/README.md](../tests/README.md).

- **Tests never touch anything outside their own folders and processes.** A developer's own
  WebDE may be running (by default on port 8080). Tests start their own on a spare port with
  temporary folders, and never restart it or end its sessions.
- **No user-wide state either.** For example, `pacat --volume` is remembered by WirePlumber
  for every later pacat. Sound a test plays must not be able to move to the user's own
  outputs (`node.dont-reconnect=true`).
- A test that starts processes kills only those it started, found by a marker in their
  environment.

## Writing docs

[WRITING.md](WRITING.md) says how to write a page that people want to read. Read it before you write
or change one. The rules for files and links:

- **Twice, for two readers:** `manual/` is the website, for people who use WebDE. `docs/` is for
  developers and coding agents, and stays on GitHub. What a user can do, see or run into is in both.
  Change both at once: `tests/docs.py` fails until the manual's pages were compared with what changed
  (see [WRITING.md](WRITING.md#keep-both-the-same)).
- **One topic per page.** In `docs/`, `docs/guide/` is for everything about using WebDE,
  `docs/reference/` for how it behaves in detail, and `docs/` itself for changing it or building on
  it. A new page gets a line in [the index](README.md). In `manual/`, it gets one in `manual/SUMMARY.md`,
  the website's table of contents.
- **Say it once,** in the page it belongs to, and link there from elsewhere.
- **Headings are what people search for:** the thing's name, in a few words. A heading, not a
  bold line, for anything someone may look up or link to. Each page starts with a sentence or
  two on what it covers.
- **Tables for lists of facts** (options, messages, endpoints, keys), one to a row, with the exact
  name in backticks.
- **Links** are relative, with the heading (`page.md#the-heading`) where there's one. Anything in
  angle brackets goes in backticks, or it disappears as HTML.

## Before calling work done

1. `nix develop -c ./tests/all.sh` passes. It runs, and lists what failed:
   - `cargo build --release` with no warnings, and `cargo clippy --workspace --all-targets`
     clean;
   - `cargo test --workspace`;
   - the docs' paths and links work, every page is in the index (`tests/docs.py`), and the
     website builds;
   - CI's workflows are sound (`actionlint`);
   - `cd web && npm run typecheck` and `npm test` (the page's unit tests);
   - the wire tests and the browser tests (`tests/wire.sh`, `tests/browser.sh`; each runs
     alone too).
2. A new thing a session does for apps gets a test in `tests/wire/session/` (with a test app
   in `tests/apps/` if needed); a fixed bug gets one where it can.
3. Anything the default shell does: run it in a browser against a WebDE on a spare port,
   and give what can be checked a test in `tests/browser/default-shell/`.
   Changes to the client library: SHELLS.md updated for anything a shell uses.
4. The docs updated: the page in `docs/guide/` or `docs/reference/` that covers what changed
   (the [index](README.md) lists them), its table for a new option, endpoint or message, and
   ARCHITECTURE.md if the change moves where something lives. See [Writing docs](#writing-docs).
5. New files are added to git (`git add`) before a Nix build: Nix only sees tracked files.
