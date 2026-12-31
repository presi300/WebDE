# Sessions

A session is a complete desktop with its own apps, independent of browser tabs and of other
sessions. This page covers starting and showing sessions, apps that are open in another session,
recovering from failures, and sessions on phones.

Each session runs as its own compositor process, with its own Wayland socket, Xwayland display and
audio devices.

## Starting and ending

You can start, rename and end sessions in the session picker, the Sessions widget and Settings →
Sessions.

The server doesn't start any sessions by itself, with two exceptions: one session for the apps you
name when you start WebDE, and saved sessions if `session.restore` is `always`.

## Tabs and sessions

- **Several sessions in one tab:** a tab can hold any number of sessions and shows one at a time.
  Use the Sessions widget to switch. Hidden sessions keep running but use no bandwidth. When you
  show one again, only what changed is sent.
- **One tab at a time:** a session can only be shown in one tab. If you open it in another tab, it
  moves there. The first tab offers to bring it back.
- **Closing a tab:** if you close the tab, or choose **Close in this tab**, the session keeps
  running in the background.
- **The session picker** appears in new tabs, including in the kiosk. It also appears after the
  server restarts, or after the connection was lost for 5 minutes or more. Reloading a tab keeps its
  sessions.

The exception is [a window in its own browser tab](windows.md#a-window-in-its-own-browser-tab),
which stays open alongside the desktop's tab.

### On screens of another size

When you open a session on another device, its windows keep their positions and sizes. Windows that
are too large for the screen are resized and moved into view. This also happens when you make the
tab smaller. On a phone, the session picker suggests a [mobile session](#mobile-sessions).

## Lost connections

A session sends data at least once a second. If nothing arrives for 5 seconds, the desktop and the
connection indicator in the bar say "Connection lost for …". This doesn't depend on the network
connection itself reporting a failure, which can take minutes.

After 6 seconds, the tab closes the connection and connects again: at once, then with longer pauses,
up to 5 seconds, for as long as it takes. An attempt gets 4 to 10 seconds, and is replaced sooner if
the server turns out to be reachable again. The tab also checks its connection when you come back to it, when the computer wakes up, and when the browser says the
network is back.

Meanwhile the windows stay as you last saw them. Each one is replaced when its new picture arrives,
and those that were closed in the meantime disappear.

## Restarting WebDE

Sessions keep running when the server stops or restarts, even after an update, and the server finds
them again. Sessions that were started by an older version are marked. To update them, end them and
start new ones.

If a session crashes, its helper processes (sound capture, volume control and its D-Bus bus) end
too. The next session that starts removes the audio devices it left behind.

Each session's files (its socket, information and D-Bus bus) are in the runtime directory. Its logs
are stored with WebDE's own (see [Logs](logs.md)).

## Apps open in another session

If an app is already open in another session, the app menu, the pinned apps, the desktop icons and
the mobile home screen show this. When you start such an app, WebDE asks what to do:

- go to the other session, where the app's window is brought to the front;
- move the app here. A running app can't change sessions, so it's closed there, after any question
  it asks, and started again here;
- open another one here.

WebDE doesn't ask for terminals.

### How WebDE detects this

Each session reports its apps every few seconds, by window app ID and program name. Apps that you
just started count as open before the session's next report.

A session's apps are the processes it started, processes whose environment names its Wayland socket
or D-Bus bus, processes that have a window in the session, and the children of all of these. The
windows are needed to recognize Flatpak and Electron apps, which hide the rest.

## When something fails

### Helpers that die

If one of a session's helpers stops, the session restarts it, up to 3 times a minute, and a message
tells you:

| Helper | What happens |
|---|---|
| Xwayland | It returns on the same display. X11 apps that were open lose their windows. |
| The session's D-Bus bus | The tray, notifications, media players and the portal return with it. Apps that were connected to the old bus lose their connection. |
| The sound devices | They're set up again as soon as the sound server is back, for example after it restarts. |

### A session that stops responding

If a session is stuck for 5 seconds, or its process is frozen, the Sessions widget marks it **Not
responding**. Its log says where it's stuck. WebDE leaves it running, because it may recover. You
can also end it.

### Windows come back after a crash or a shutdown

WebDE can restore the apps and windows of a session that crashed, or that was running when the
computer was shut down. Choose how under Settings → Sessions → Restore sessions (`session.restore`):

- **Ask** (`ask`, the default): after a crash, the desktop shows a **Restore** button. The Sessions
  widget also lists stopped sessions. Click one to restore it, or choose **Forget** in its menu.
- **Always** (`always`): WebDE restores sessions automatically, when it starts and after a crash. It
  doesn't do so if a session crashes again within 2 minutes of being restored.
- **Never** (`never`): nothing is saved.

Sessions that you end yourself aren't saved.

**What's saved:** every 10 seconds, the session saves how each app was started, and the app ID,
title, size and position of each window. These files are in `layouts/`, next to the logs. Changes
from the last 10 seconds before a shutdown may be missing.

**What's restored:** the apps start again, and each window that opens within 2 minutes returns to
its saved size and position. Windows are matched by app ID and title, or by app ID in order if the
titles differ. Apps restore their own contents: a browser reopens its tabs, for example, while a
terminal starts empty. VS Code and other Electron apps hide how they were started, so they're
started the way their desktop file says.

### Logging out of the machine

If you started WebDE within a login, logging out may end it. This depends on logind's
`KillUserProcesses` setting, which is off by default on NixOS and many other distributions. WebDE
warns you when it starts if this applies. Sessions that end this way are saved and can be restored.

To keep sessions running after you log out, run WebDE as a service:

- **A systemd user service** (`mode = "user"` in the NixOS module), together with `loginctl
  enable-linger $USER`. Without that command, your user services stop when your last login ends.
  WebDE tells you about this when it starts.
- **A system service in a login of its own** (`mode = "session"`, or
  [`contrib/webde@.service`](../../contrib/webde@.service)). See [password
  prompts](../reference/polkit.md).

## Mobile sessions

A mobile session works like a phone. To start one, choose **Mobile session** in the session picker,
the Sessions widget or Settings → Sessions. On phone-sized touch screens, it's the suggested choice.

Each app fills the screen between two bars:

- **The status bar** at the top shows the clock, the tray, sound and the connection. Tap it or pull
  it down for quick settings.
- **The navigation bar** at the bottom has these buttons:
  - **Back** closes the app switcher, a menu, the keyboard or a Settings window. Otherwise, it sends
    Escape to the app.
  - **Home** opens the home screen, with your favourites and all apps. You can also search there, or
    run a command.
  - **Open apps** shows a card for each open window. Tap a card to switch to it. To close a window,
    swipe its card sideways or tap ×.
  - **Keyboard** shows the on-screen keyboard.

### How apps adapt

- Apps are told that they're on a phone, with `QT_QUICK_CONTROLS_MOBILE=1` and
  `PLASMA_PLATFORM=phone:handset`. Kirigami, KDE and Qt Quick apps then use their mobile layouts.
  GTK 4 and libadwaita apps adapt to the narrow window by themselves.
- Apps that can't be as narrow as the screen are scaled down to fit, and their height is adjusted to
  fill the screen.
- Dialogs are centred and stay on the screen.
- Apps are resized when you turn the phone, and when the on-screen keyboard opens.

### Quick settings on a phone

This is the same panel as [on the desktop](desktop.md#quick-settings). Every action is a tile, and
the panel also contains the on-screen keyboard and the notifications.
