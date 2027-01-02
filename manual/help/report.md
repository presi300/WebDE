<!-- covers: docs/guide/logs.md -->

# Report a problem

1. Go to **Settings → About**. Under **Logs and bug reports**, click **Bug report**. You get a text file with what's needed to
   find the cause.
2. Read it before you share it. It contains file names and window titles.
3. [Tell us what happened](https://github.com/presi300/WebDE/issues), and attach it. Say what you did, what you expected, and
   what you saw instead.

**Can't open WebDE?** Run this on the server. It makes the same file:

```sh
webde --report > report.txt
```

## Get more details into the report

If the problem comes back, this helps a lot:

1. Under **Settings → System**, set **Log level** to `debug`, and click **Save**.
2. Restart WebDE there, and start a new session.
3. Make it happen again, and then create the report.
4. Set the level back to `info`.

<details>
<summary>Which version do I have?</summary>

It's in **Settings → About**, and `webde --version` prints it. The letters and numbers after it name the exact state of the
source code. `+changes` means that someone changed it before building.

</details>

<details>
<summary>Read the logs yourself</summary>

They open in the browser from the same place in Settings. On the server, they're in `~/.local/state/webde/logs`:

| File | What's in it |
|---|---|
| `server.log` | the server: logins, networks, and errors of the page |
| `session-….log` | one session |
| `session-….apps.log` | what its apps print |
| `crashes/` | a report for each crash |

If something was slow, search the session's log for `slow`. It says what was to blame, such as the graphics card.

WebDE keeps the logs of the last 10 sessions and the last 30 crashes. A file that grows over 10 MB is started anew, and the old
one is kept once. To store them elsewhere, set `WEBDE_LOG_DIR`.

</details>

For developers: [logs in detail](../../docs/guide/logs.md).
