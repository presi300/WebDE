# Building a shell for WebDE

A **shell** is the web page WebDE serves: everything around the app windows (bars, menus,
the desktop, settings). WebDE's server and compositor don't depend on it; any shell built on
the client library works.

## The parts

- **The client library** (`web/packages/client`, `@webde/client`): talks to the server and
  the sessions, draws app windows into canvases, sends them input, plays their sound,
  forwards controllers and manages the windows. No React; React shells use the hooks in
  `@webde/client/react`. Its entry point, `src/index.ts`, lists everything a shell may use.
- **The default shell** (`web/packages/shell`, `@webde/shell`): a Vite + React app built on
  the library.

## Serving a shell

The server serves the shell's build output (a folder with `index.html`) at every path that
isn't the API, a session socket or a login page.

- By default, the default shell is built into the binary (the `embedded-shell` cargo
  feature).
- `shell_dir` (`--shell-dir DIR`, `WEBDE_SHELL_DIR`) serves another shell from a folder
  instead. It's read at start, and once the system sets it, it can't be changed in Settings.
- `cargo build --no-default-features` builds WebDE without a shell (and without npm); it then
  needs `shell_dir`.
- With Nix: `webde` (the default shell built in), `webde-server` (none), `webde-shell` (the
  default shell's files). On NixOS, `services.webde.shell` sets `shell_dir`.

## Developing

See REFERENCE.md's [Development](REFERENCE.md#development) section: a WebDE of your own on a
spare port, and the Vite dev server forwarding to it.
