# Tests

`nix develop -c ./tests/all.sh` runs everything: the build, clippy, the unit tests, the
typecheck and the tests below. Run it before calling work done.

| Where | What it tests | How |
| --- | --- | --- |
| `src/**` (`#[cfg(test)]`) | one piece of logic | `cargo test --workspace` |
| `tests/wire/` | WebDE without a browser: the server, and what a session does for apps | `./tests/wire.sh` |
| `tests/shell_test.py` | the example shell, in a browser | `./tests/shell.sh` |
| `tests/ui_test.py` | the default shell, in a browser | `./tests/ui.sh` |

Everything here runs inside `nix develop`, which has the programs and test apps.

**None of it touches a WebDE you're running.** Each test starts its own, on a spare port,
with temporary folders, and ends what it started (found by a marker in the environment of
its processes). Nothing changes your sound volumes, settings or files.

## Wire tests

They're Python, run by [pytest](https://docs.pytest.org). The test acts as the page: it
talks to WebDE over HTTP and the wire protocol, and has small apps (`tests/apps/`) do
things in the session.

```sh
nix develop -c ./tests/wire.sh                      # all, one after the other
nix develop -c ./tests/wire.sh -n 6                 # all, six at a time
nix develop -c ./tests/wire.sh session/test_x11.py  # one file
nix develop -c ./tests/wire.sh -k clipboard         # those with that in their name
nix develop -c ./tests/wire.sh --lf                 # those that failed last time
```

`--keep` keeps the folders of tests that pass, `--binary PATH` tests another build.

```
tests/wire/
  conftest.py   what a test can ask for: page, session, webde, own_webde, …
  harness/      the helpers: the server, the page, the test apps
  server/       logging in, security, settings, serving a shell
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
