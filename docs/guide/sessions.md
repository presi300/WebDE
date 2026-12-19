# Sessions

A session is a complete desktop (its own compositor process, Wayland socket, Xwayland display, audio
devices and apps), independent of browser tabs and of other sessions. This page: starting and
showing them, apps open elsewhere, recovering from failures, and phone sessions.

## Starting and ending

Sessions are started from the session picker, the Sessions widget or Settings → Sessions, where they
can also be renamed and ended. The server starts none by itself, except one for apps given at its
start and, with `session.restore = "always"`, the saved ones.

## Tabs and sessions

- A tab holds any number of sessions and shows one at a time (switch with the Sessions widget).
  Hidden sessions keep running, but nothing is streamed for them (no bandwidth); showing one sends
  only what changed meanwhile.
- A session shows in one tab at a time. Opening it in another tab moves it there; the first tab
  offers to bring it back. Closing a tab, or "Close in this tab", leaves the session running in the
  background. A new tab shows the session picker (the kiosk's too), as does a tab after the server
  has started again, or after its connection was lost for 5 minutes or more; a reload keeps the
  tab's sessions.

A [window in its own browser tab](windows.md#a-window-in-its-own-browser-tab) is the exception: its
tab goes on beside the desktop's.

### On screens of another size

Windows keep their places and sizes from the other tab; ones too big for this screen (or for the tab
after it shrinks) are made to fit and moved into view. On a phone the picker's main button starts a
mobile session.

## Lost connections

A session sends something every second. After 5 seconds of nothing the connection counts as lost,
even if the socket hasn't noticed (a network that's gone can take TCP minutes): the connection's dot
and the desktop say "Connection lost for …". After 10 seconds the tab drops it and connects again,
giving up on an attempt that hasn't opened in 10 seconds.

## Restarting WebDE

Sessions outlive the server: stopping and restarting WebDE (even after an update) finds them again.
Sessions started by an older build are marked as such; end them and start new ones to get updates. A
session that crashes takes its helpers along (sound capture, the volume watcher, its D-Bus bus); its
audio devices are removed by the next session that starts. Each session's files (socket, info, D-Bus
bus) are in the runtime directory; its logs are kept with WebDE's (see [Logs](logs.md)).

## Apps open in another session

Apps open in another session are marked in the app menu, pinned apps, desktop icons and the mobile
home screen. Launching one asks whether to go to that session (its window is brought forward), move
the app here (a running app can't change sessions: it's closed there, after any question it asks,
and started here), or open another one here. Terminals aren't asked about. Sessions report their
apps (window app ids and program names) every few seconds; what the page started in a session in the
last few seconds counts as open there before its report says so. A session's apps are the processes
it started, those whose environment names its Wayland socket or D-Bus bus, and those with one of its
windows (Flatpak apps and Electron apps hide the first two), with their children.

## When something fails

### Helpers that die

A session's helpers come back when they die, up to 3 times a minute each, and the page says so:
Xwayland (on the same display; X11 apps that were open lose their windows), the session's D-Bus bus
(with the tray, notifications, media players and portal on it; apps connected to the old bus lose
it) and the sound devices (when the sound server restarts, or they're removed: set up again as soon
as it's back).

### A session that stops responding

A session whose main loop is stuck for 5 s, or whose process is frozen, is marked "not responding"
in the Sessions widget; its log says where it's stuck. It's left running: it may recover, or it can
be ended.

### Windows come back after a crash or a shutdown

Apps and windows come back after a session crashed, or the computer was shut down with it running. A
session saves its apps and windows every 10 s (how each app was started; each window's app id,
title, size and place on the page) to `layouts/` next to the logs. A shutdown keeps what was saved
last, so changes of its last 10 s may be missing. An app that hides how it was started (VS Code and
other Electron apps) is started as its desktop file says. Started again, its apps start
again and each window that comes back within 2 minutes gets its saved size and place, matched by app
id and title (else app id, in order). Apps restore their own contents (browsers their tabs; a
terminal starts afresh). With `session.restore = "ask"`, the crash screen has a **Restore** button,
and stopped sessions are listed in the Sessions widget (click to restore; ⋯ → Forget). With
`"always"`, WebDE restores them by itself: at start-up instead of a new session, and after a crash
(but not after a second crash within 2 minutes of being restored). A session ended by the user isn't
saved.

### Logging out of the machine

Logging out ends a WebDE started in that login if logind's `KillUserProcesses` is on (it's off by
default on NixOS and many distributions; WebDE warns at start-up when it applies). A session stopped
this way is saved, so it can be restored. To keep sessions running across logouts, run WebDE as a
service: a systemd user service (the NixOS module's `mode = "user"`) with
`loginctl enable-linger $USER`, which keeps your user services running with no one logged in
(otherwise they stop when your last login ends; WebDE says so at start-up), or a system service in a
login of its own (`mode = "session"`, or [`contrib/webde@.service`](../../contrib/webde@.service),
see [password prompts](../reference/polkit.md)).

## Mobile sessions

"New mobile session" (Sessions widget, Settings → Sessions) starts a session that works like a
phone; on a phone-sized touch screen, a new tab starts one by default.

- Every app window fills the screen between a status bar (clock, tray, sound, connection; tap or
  pull it down for quick settings) and a navigation bar: **Back** (closes the switcher, a menu, the
  keyboard, a Settings window, or sends Escape to the app), **Home** (the home screen: favourites,
  all apps, search or run a command), **Open apps** (cards of the open windows; tap to switch, swipe
  sideways or × to close) and the **keyboard**.
- Dialogs are centred and kept on screen. Apps that can't be as small as the screen (a minimum width
  over the phone's) are shown scaled down to fit, and asked for the height that fills the screen at
  that scale.
- Quick settings: the same panel as the desktop's (see [Quick settings](desktop.md#quick-settings)),
  with every action as a tile, the on-screen keyboard, and the notifications.
- Apps are told they're on a phone: `QT_QUICK_CONTROLS_MOBILE=1` and `PLASMA_PLATFORM=phone:handset`
  (Kirigami/KDE and Qt Quick apps switch to their mobile layouts). GTK 4 / libadwaita apps adapt to
  the narrow window by themselves.
- Turning the phone resizes the apps; so does the on-screen keyboard (apps shrink to the space above
  it).
