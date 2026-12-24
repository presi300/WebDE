# Logs, bug reports and builds

This page covers where the logs are stored, how detailed they are, crash and bug reports, and how to
find out which build of WebDE is running.

## Log files

Logs are stored in `$XDG_STATE_HOME/webde/logs`, which is normally `~/.local/state/webde/logs`. To
change the folder, set `WEBDE_LOG_DIR`. The logs are kept after a crash, a logout or a restart of
the computer. You can open them in the browser under Settings → About → Logs and bug reports.

| File | What it contains |
|---|---|
| `server.log` | Messages from the server. They're also printed to stderr, so a systemd unit has them in its journal. |
| `session-<id>.log` | Messages from a session's compositor, Xwayland and the session's other helpers. |
| `session-<id>.apps.log` | The output of apps started in the session, kept separate from WebDE's own messages. |
| `crashes/<time>-<who>.txt` | A crash report. |

There's one report for each crash. For a panic, it contains the message, location, thread and
backtrace. For a session that ended unexpectedly, it contains the exit code or signal. Each report
ends with the last lines of the log. If the session you're viewing crashes, the page tells you and
links to the report.

## Log level and size

Each line contains the time (UTC), a level and the part of WebDE that it comes from. The default
level is `info`. When you investigate a problem, use `debug`. To change the level, use Settings →
System → Log level, `log_level`, `WEBDE_LOG` or `--log-level`. The change applies to new sessions,
and to the server after a restart.

For finer control, set `RUST_LOG` to a filter, such as `webde::picture=trace,info`. It replaces the
level.

When a log reaches 10 MB (5 MB for the output of apps), a new one is started and the previous part
is kept as `<name>.1`. WebDE keeps the logs of the 10 most recent sessions and the 30 most recent
crash reports.

## What gets logged

### Slow sessions

When something slows a session down, the session's log names the cause and the measurements behind
it, for example `slow, window 3: the GPU is full (…)`. At `info`, each slowdown is logged once. At
`debug`, it's logged every second. Settings → Streaming shows the most recent one.

WebDE reads how busy the GPU is from its driver (`gpu_busy_percent`), which AMD's driver provides.
Without it, the message says "probably".

### Slow connections

If the connection is the cause, `server.log` contains more details. At `debug`, there's a line for
every second in which a tab's connection was busy:

```text
session <id>, connection 3: 512 kB arrived, 3 of 400 packets sent again (0.75%); round trip up to 140 ms (best 40), …
```

At `info`, there's a summary when the tab disconnects. Compare the times with the `slow` lines in
the session's log:

| What you see | What it means |
|---|---|
| Packets sent again | The connection loses packets, and everything behind a lost packet has to wait. |
| A round trip far above the best one, with nothing sent again | Data is queueing on a slow connection, or the connection responds unevenly, as mobile data does. |
| Packets sent again and a long round trip in the same second | Most likely, a queue overflowed. The connection itself may not be losing packets. |
| Few packets allowed (10 to 40) and unsent data, right after a pause | Linux slowed the connection down because it had paused. You can [turn this off](install.md#smooth-scrolling-from-afar). |

### Apps and the page

- Wayland disconnects an app that violates its protocol, and the app often closes without a message.
  The session's log says what went wrong: `app disconnected, protocol error: …`.
- Errors in the page, such as uncaught errors and frames that couldn't be drawn, are logged in
  `server.log` as `webde::client`, limited to a few a minute.
- At `debug`, WebDE logs how many files it has open every 30 seconds. At any level, it warns when it
  gets close to the limit.

## Bug reports

A bug report is a single text file with the build, the system (OS, kernel, CPU, memory and GPUs),
sessions, settings, the latest crash reports and the end of each log. To create one, do one of the
following:

- Open Settings → About → Logs and bug reports, and choose **Bug report**.
- Run `webde --report`.
- Request `GET /api/report`.

The report contains paths, app names and window titles from the logs. Check it before you share it.

## Which build

Each build of WebDE records the commit it was built from and the build time. `webde --version`
prints them:

```text
webde 0.1.0 (e5afe79, built 2026-12-17 13:05 UTC)
```

If files tracked by git had uncommitted changes, `+changes` follows the commit. The commit comes
from git, or from the flake in a Nix build. If neither is available, it's `unknown`.

The same information appears in Settings → About (in local time), in the first line of each log, in
the terminal that WebDE was started from, and in crash and bug reports.

The sessions list marks sessions that were started by another build with "Runs an older version of
WebDE". Point at this text to see both builds.

In the API, the build ID has the form `VERSION-COMMIT-TIME`, where the time is in hexadecimal
seconds since 1970. It's the `build` field of `GET /api/config` and `GET /api/sessions`, which has
it for the server and for each session. Two builds are the same only if their IDs are.
