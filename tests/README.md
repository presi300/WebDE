# Tests

`nix develop -c ./tests/all.sh` runs everything: the build, clippy, the unit tests, the
typecheck and the tests below. Run it before calling work done. With names it runs only those
(`./tests/all.sh docs clippy`); CI runs them all for each push
([RELEASING.md](../docs/RELEASING.md)).

| Where | What it tests | How |
| --- | --- | --- |
| `src/**` (`#[cfg(test)]`) | one piece of logic | `cargo test --workspace` |
| `web/packages/*/src/**/*.test.ts` | one piece of the page's logic | `cd web && npm test` |
| `tests/packages.sh` | the packages for other projects (`web/pack.sh`): something builds from each | `./tests/packages.sh` |
| `tests/wire/` | WebDE without a browser: the server, and what a session does for apps | `./tests/wire.sh` |
| `tests/browser/` | the default shell, the example shell and the website, used in a real browser | `./tests/browser.sh` |

Everything here runs inside `nix develop`, which has the programs and test apps.

**None of it touches a WebDE you're running.** Each test starts its own, on a spare port,
with temporary folders, and ends what it started (found by a marker in the environment of
its processes). Nothing changes your sound volumes, settings or files.

Both suites build WebDE first (`tests/build.sh`), only if something changed. Timing matters to
some tests (slow links, videos), so a very busy machine can fail them: run those again alone.

On a machine without a sound server, or that nobody is logged in to, put `./tests/as-login.sh`
before the command: it gives it a sound server, a D-Bus session bus and a runtime folder.

## Unit tests

They sit with the code they test: `#[cfg(test)]` in Rust, `name.test.ts` next to `name.ts`
in the page, run by [Vitest](https://vitest.dev). They're for logic that takes something and
gives something back (shortcuts' names, merging settings): no session, no WebDE. If a test
needs to imitate much of the page, write a browser test instead.

```sh
nix develop -c sh -c 'cd web && npm test'               # all of the page's
nix develop -c sh -c 'cd web && npx vitest shortcuts'   # one file, again at each change
```

## Wire tests

They're Python, run by [pytest](https://docs.pytest.org). The test acts as the page: it
talks to WebDE over HTTP and the wire protocol, and has small apps (`tests/apps/`) do
things in the session. Tests of the camera and of screen
sharing run a PipeWire of their own (`tests/apps/pipewire.py`); all others have the camera off, so the user's never gets a test's camera.

```sh
nix develop -c ./tests/wire.sh                      # all, up to ten at a time
nix develop -c ./tests/wire.sh -n 0                 # all, one after the other
nix develop -c ./tests/wire.sh session/test_x11.py  # one file
nix develop -c ./tests/wire.sh -k clipboard         # those with that in their name
nix develop -c ./tests/wire.sh --lf                 # those that failed last time
```

`--keep` keeps the folders of tests that pass, `--binary PATH` tests another build.

```
tests/wire/
  conftest.py   what a test can ask for: page, session, webde, own_webde, …
  harness/      the helpers: the server, the page, the test apps
  server/       logging in, attacks (test_attacks.py: a new endpoint is covered once it's in
                docs/reference/http-api.md), login services, security, settings, serving a shell, remote access
  session/      what a session does for apps, a file per topic
  recovery/     what happens when something crashes or hangs
```

**When one fails**, pytest shows the line, the values in it and what the page had been
told. The WebDE it used is stopped but its folder is kept, and the report says where:
`logs/` has the session's log, `apps/` what each test app logged.

### Writing one

A test gets what it names as an argument. `page` is the usual one: a page connected to a
new session, so no test depends on what another did.

```python
def test_a_dialog_has_its_parent(page):
    probe = Probe(page, "probe")                # start a test app, wait for its window
    probe.do("dialog")                          # tell it to do something
    dialog = page.expect(message("new_toplevel", parent=probe.id), 10, "the dialog")
    probe.do("close-dialog")
    page.expect(message("destroy", id=dialog["id"]), 10, "the dialog to close")
```

- **Test one thing**, and name the test after what should be true.
- **Wait for what should happen** (`page.expect`, `page.until`, `app.wait_log`) instead of
  for a time. `page.pump(seconds)` is for what has no sign to wait for.
- **Look only at what came after your action** with `since = page.mark()` before it, when
  the same message may have come earlier.
- **Say what was expected** in an `assert`'s message; pytest shows the values itself.
- **To change settings or the password**, ask for `own_webde`: `webde` is shared.
- **If no test app does what you need**, add a command to one. Each app's file starts with
  a list of its commands and what it logs.
- **Sound goes through your sound server.** See the top of `session/test_sound.py` first.
- **Never the machine's Tailscale or network.** The test servers have `tailscale` and
  `network_manager` off. Tests of them put a fake `tailscale` or `nmcli` (and `pkexec`)
  first on PATH (`server/test_tailscale.py`, `server/test_vpn.py`), and keep its state in
  a file of their own. A test that needs real networks runs in a network namespace of its
  own (`unshare -rn`), with dummy interfaces: see `server/test_netns.py`, which runs
  `server/netns_run.py` inside one, and skips where the system has no unprivileged
  namespaces.

## Browser tests

They're TypeScript, run by [Playwright](https://playwright.dev/docs/intro) in the dev
shell's Chromium, with no window to see.

```sh
nix develop -c ./tests/browser.sh                     # all, four at a time
nix develop -c ./tests/browser.sh launcher            # files with that in their name
nix develop -c ./tests/browser.sh -g "dropped on"     # tests with that in theirs
nix develop -c ./tests/browser.sh --last-failed       # those that failed last time
nix develop -c ./tests/browser.sh --repeat-each 10 switcher   # is it flaky?
```

`WEBDE_BINARY=PATH` tests another build.

```
tests/browser/
  support/test.ts       what a test gets: `desktop`, `webde`
  support/webde.ts      starts a WebDE of the test's own
  support/desktop.ts    the default shell's parts, windows, Settings, test apps
  support/link.ts       a slow or uneven connection to it (Wi-Fi, VPN, a phone's, a far one), and what went over it
  support/shortcuts.ts  the Keyboard shortcuts page
  default-shell/        a file per part of the shell
  example-shell/        web/examples/minimal-shell
  pictures/             not tests: takes the documentation's pictures (contrib/docs-pictures.sh)
  measure/              not tests: what WebDE costs (see Measuring, below)
```

**When one fails**, Playwright shows the line and what it found instead. It also keeps a
recording: `npx playwright show-trace test-results/…/trace.zip` (in `tests/browser`) has
the page before and after every step, its console and its requests. `error-context.md` next
to it has the page as text. WebDE's own logs are kept too; the report says where.

### Writing one

```ts
test('Escape stays on the same window', async ({ desktop }) => {
  const window = await desktop.openTerminal();
  await desktop.page.keyboard.press('Alt+F1');
  await expect(desktop.launcher).toBeVisible();
  await desktop.page.keyboard.press('Escape');
  await expect(desktop.launcher).toBeHidden();
  expect(await desktop.focusedId()).toBe(window.id);
});
```

- **Use the page as a person does**: real clicks, keys and drags. A scripted
  `element.click()` works on things nobody can reach, and hides bugs.
- **Find things by what they say** (`getByRole`, `getByLabel`) or by the kit's class names.
  What several tests need goes in `support/`.
- **`expect(locator)` and `expect.poll` wait** until it's true; a plain `expect` looks once.
  `waitForTimeout` is only for checking that something does *not* happen.
- **A window's state** that the page doesn't show (`tiled`, `desk`…) is in
  `window.expect({ … })`. Inside `page.evaluate`, `webde` has the shell's own objects, typed.
- **The page's errors fail the test**, whatever else it checked. Ones a test causes on
  purpose go in `test.use({ expectedErrors: [/…/] })`.
- **Answers of the server that can't be had here** (the kiosk, polkit) are made up with
  `page.route`, with the client library's types (`KioskInfo`…), so the typecheck notices when
  the real ones change.

## The NixOS module

`nix build -L .#checks.x86_64-linux.session-mode` boots a virtual machine with the module's
`mode = "session"` (`nix/test-session-mode.nix`): WebDE starts at boot, runs an app in a login
session of its own, and keeps it through a restart of the service. Not part of `all.sh` (it builds
the package and needs KVM): run it after changing `nix/module.nix`.

`nix build -L .#checks.x86_64-linux.login-mode` does the same for `mode = "login"`
(`nix/test-login-mode.nix`): someone logs in, the test reads the kiosk's screen, then ends the
login. Run it after changing `contrib/webde-session` or `nix/session.nix`.

`nix build .#checks.x86_64-linux.stylix` checks what the module takes from Stylix (`nix/stylix.nix`), with
a stand-in for it (`nix/test-stylix.nix`). It only evaluates, so it's quick.

## Measuring

`tests/browser/measure` measures instead of testing: the CPU time and wakeups of each of WebDE's
threads while it's idle, as someone types, and with something small moving, scrolling, a full-screen
video or a window being moved; how long the page takes to open on a slow connection; and whether
memory grows. It uses a WebDE of its own, like the tests. Run it with the computer otherwise idle:

```sh
cd tests/browser
MEASURE_OUT=/tmp/measured nix develop ../.. -c sh -c \
    'CHROMIUM=$(command -v chromium) npx playwright test -c measure/config.ts'   # -g idle: one of them
```

With `MEASURE_OUT`, that folder also gets a CPU profile of each (`perf report -i idle.perf`) and a
trace for the Performance tab of the browser's developer tools. `MEASURE_GPU=1` lets WebDE draw on
the GPU. The browser has no GPU here, so its own drawing says nothing.

The dev shell also has `heaptrack`, for what allocates memory, and `strace` and `pidstat`.
