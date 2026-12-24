# Logs, bug reports and builds

Where the logs are, how much they say, crash and bug reports, and telling which build runs.

## Log files

Logs are kept in `$XDG_STATE_HOME/webde/logs` (normally `~/.local/state/webde/logs`; `WEBDE_LOG_DIR`
overrides it), so they survive a crash, a logout and a reboot. Settings → About → Logs opens them in
the browser.

- `server.log`: the server (also printed to its stderr, so a systemd unit's journal has it).
- `session-<id>.log`: a session's compositor, with messages from Xwayland and other helpers it
  starts.
- `session-<id>.apps.log`: what the apps launched in the session print, kept apart from WebDE's own
  messages.
- `crashes/<time>-<who>.txt`: one report per crash: a panic (message, place, thread, backtrace), or
  a session process that ended unexpectedly (its exit code or signal). Each report ends with the
  last lines of the log. The page says when the session it shows crashed, with a link to the report.

## Log level and size

Each line carries a time (UTC), a level and the part of WebDE it comes from. The level (`log_level`,
`WEBDE_LOG`, `--log-level`, or Settings → System → Log level) is `info` by default; use `debug`
while chasing a problem (applies to new sessions; the server's after a restart). `RUST_LOG` takes a
full filter instead (e.g. `webde::picture=trace,info`). A log is cut at 10 MB (5 MB for apps'
output), keeping the previous part as `<name>.1`. Logs of the 10 most recent sessions are kept, and
the 30 most recent crash reports.

## What gets logged

When something slows a session down, its log names the cause with the numbers behind it
(`slow, window 3: the GPU is full (…)`): once per slowdown at `info`, every second of it at `debug`.
Settings → Streaming shows the last one. How busy the GPU is comes from its driver
(`gpu_busy_percent`: AMD's has it); without it, the answer says "probably".

When the cause is the connection, `server.log` says what kind of trouble it had. At `debug` there's a
line for every second a tab's connection was busy (`session <id>, connection 3: 512 kB arrived, 3 of
400 packets sent again (0.75%); round trip up to 140 ms (best 40), …`); at `info`, the sum when the
tab disconnects. Compare the times with the session log's `slow` lines:

- Packets sent again: the link loses some, and everything behind one waits for it.
- A round trip far above the best, with nothing sent again: data queues up on a slow link, or the
  link answers unevenly (mobile data).
- Few packets allowed (10 to 40) and data not sent yet, right after a quiet moment: Linux slowed the
  connection down for having paused
  ([how to turn that off](install.md#smooth-scrolling-from-afar)).
- Packets sent again and a long round trip in the same second: most likely a queue that overflowed, not a link that loses packets.

An app that breaks a rule of Wayland's is cut off, and often ends without a word. The session's log
says which rule: `app disconnected, protocol error: …`.

Errors in the page (uncaught errors, frames that failed to draw) are logged in `server.log` as
`webde::client`, a few a minute at most. At `debug`, WebDE also logs how many files it has open
every 30 s, and warns at any level when it nears the limit.

## Bug reports

Settings → About → Logs → Bug report, `GET /api/report`, or `webde --report` give one text with the
build, system (OS, kernel, CPU, memory, GPUs), sessions, settings, the latest crash reports and the
end of each log. It includes paths, app names and window titles from the logs; read it before
sharing.

## Which build

Each build of WebDE knows the commit it was built from and when it was built: `webde --version`
prints `webde 0.1.0 (e5afe79, built 2026-12-17 13:05 UTC)`, with `+changes` after the commit if
files git tracks had uncommitted changes. So do the first line of each log, the terminal WebDE was
started from, crash and bug reports, and Settings → About (in local time). A session started by
another build is marked "Runs an older version of WebDE" in the sessions list; its tooltip says which build
each runs. The commit comes from git, or for a Nix build from the flake (`unknown` without either).

In the API it's the build ID, `VERSION-COMMIT-TIME` (the time in hex seconds since 1970): `build` in
`GET /api/sessions` (the server's, and each session's) and `GET /api/config`. Two builds are the
same only if their IDs are.
