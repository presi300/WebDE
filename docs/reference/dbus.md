# D-Bus and portals

Each session's private bus, the host services passed through to it, apps that hand over to a copy
running elsewhere, and WebDE's desktop portals.

## The private bus

Each session has its own D-Bus session bus (`session.dbus`). Without one, apps would share the bus
of the desktop WebDE was started from, and anything started through it would open there, not in
WebDE: D-Bus-activated apps and services, links opened through portals, and single-instance apps
handing over to a copy already running on the host. The bus starts services with the session's
environment (its Wayland and X displays), so portals' dialogs, file managers and the like open in
the session.

What WebDE offers on it: the system tray (`StatusNotifierItem` with `dbusmenu` menus), notifications
(`org.freedesktop.Notifications`), media players (MPRIS, as a client) and the portals below.
[Polkit](polkit.md) prompts are the server's.

## Services passed through to the host

Services that must not run twice (`session.dbus_forward`, the keyring by default) are passed through
to the host's bus when the host runs them, so apps in WebDE use your real keyring; otherwise they
can't be started on the private bus. (Started a second time, gnome-keyring never takes its name, and
everything asking for it, the portal included, waited 25 s.) The document portal and its permission
store are forwarded the same way when the host runs them (there can only be one: its FUSE mount is
`$XDG_RUNTIME_DIR/doc`; Flatpak apps need it). Each forwarded service gets a connection of its own,
so calls addressed to its unique bus name (as GDBus proxies send them) reach it too.

## Snaps

Where `snap` is installed (Ubuntu), the bus has two things more, without which no snap starts or
finds its portals:

- **An abstract address**, `unix:abstract=/tmp/dbus-webde-<session>`. Snaps' AppArmor profiles only
  allow the usual addresses of buses, not a socket in WebDE's folder. Like any session bus, it only
  lets its own user in.
- **The user's systemd** (`org.freedesktop.systemd1`), for one request: `StartTransientUnit` with a
  unit named `snap.….scope`, which `snap run` needs to start an app. All others are refused.

## Apps that find a running copy

Apps that find an already-running copy by other means than D-Bus still hand over to it: Chromium and
Electron apps such as VS Code (a socket in their profile), Steam, Firefox. Their window then opens
where that copy runs. WebDE checks first: launching one that runs on the host's desktop asks whether
to close it there and open it here, or to open it here with a separate WebDE profile
(`~/.local/share/webde/profiles/<app>`; browsers and Electron apps). A launch that ends within
seconds without a window, while the app runs elsewhere, is reported the same way.

## Portals

Each session is its own desktop to apps: `XDG_CURRENT_DESKTOP=WebDE`, with a `webde-portals.conf`
(in the runtime directory) that picks WebDE's portal backend, then GTK's or KDE's for the rest
(never GNOME's, which needs GNOME Shell: with the host's GNOME/niri choice, every GTK Flatpak waited
25 s at start). WebDE's backend, served by the session:

### Settings

Apps follow the shell's dark/light theme, accent colour, animations setting and cursor (libadwaita,
GTK 4, Qt 6, Flatpaks), live. An icon theme and a font for apps are there too once they're chosen
(`org.gnome.desktop.interface`: `icon-theme`, `font-name`).

### File chooser

A file dialog in the page, with your places (home, XDG folders, GTK bookmarks), filters, new
folders, hidden files and a path field: type or paste a path (`~` is home) and it lists the folders
that match (Tab completes, `/` goes into the one chosen, Enter opens). Its search finds files and
folders by name in the folder shown and below it (nearest first, each with the folder it's in; up to
6 levels, without hidden folders unless they're shown, or `node_modules`); a folder found opens with
a double click. Keys: the arrows (Shift for a range when several can be picked), Enter, Backspace
for the folder above, `/` or `~` to type a path, typing to search, Escape. **From this device**
copies files from the machine the browser runs on into the folder shown and opens them.

It's on the window that asked (the portal's `parent_window`: an `xdg-foreign` handle or an X11
window's number) and moves with it; dragging its header moves both. That window waits for it, the
others can be used. If the app doesn't say which window it is, and on phones, it's over the whole
desktop instead.

### Inhibit

An app keeping the screen on keeps the browser's screen on (Wake Lock), and the
[screensaver](../guide/desktop.md#screensaver) away.

### Notification

Portal notifications (Flatpaks, GApplication) appear with WebDE's own.

### Global shortcuts

Version 1 of the portal. Keys an app asks for (push to talk, a screenshot tool's key) reach it
wherever you are. The first time an app asks, the page shows its shortcuts with the keys it
suggests; change them, clear them, then **Allow** or **Don't allow** (Escape: not now, it asks again
next time). The answer is kept per app id in `app-shortcuts.json` next to `config.toml`, so the app
isn't asked again; in **Settings → Keyboard shortcuts** (marked "From an app"), clicking one changes
its keys (the app hears at once) or forgets the app.

The page catches the keys in the session in front, after the shell's own (a clash with the shell's
keys is marked, and the shell's win): the app gets a press when they go down and a release when the
key comes up, or when the browser loses focus. Keys an app had already (Ctrl, Alt) are let go in the
app first. A modifier on its own can't be an app's shortcut. The portal names unsandboxed apps only
if they register with an installed app's id; apps it can't name share one entry, "". It needs the
session's D-Bus (`session.dbus`) and xdg-desktop-portal on the server; without them, Settings →
Keyboard shortcuts says why apps can't ask.

### Permission questions

(Access.) Another portal asks whether an app may do something; the page shows the question, for the
[camera](camera.md) with the choice of camera. The portal itself keeps the answer, in its permission
store (table `devices`, entry `camera`): per app id, with one entry, "", for all the apps it can't name.
Closing the question answers with an error, which isn't kept, so it's asked again next time.
**Settings → Sound → Camera permissions** lists the answers and forgets them
(`DeletePermission`). With the host's permission store passed through (above), they hold for the
host's desktop as well.

### Screen sharing

(ScreenCast, version 5.) The page asks the user, and the browser what to share: see
[how it works](camera.md#screen-sharing). Sources are a screen or a window (a browser tab counts as
one), as the browser offers them, whatever the app asked for; the cursor is drawn in or left out. When
the user stops, the portal session is closed.

Electron apps open two sessions for one share: one to let the user choose, which they close, and one
to capture. So that they ask once, an app that wants its choice remembered (`persist_mode`) gets
`restore_data`. If it closes the first session within 10 s, what was chosen waits 15 s for it to come
back, without sending pictures. Anything later asks again, also after the app restarts: a browser only
lets a page capture what the user just chose. An app with several captures (OBS with more than one
source) asks for each.

Remote control (RemoteDesktop) and the Screenshot portal aren't offered.
