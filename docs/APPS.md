# Apps in WebDE

WebDE runs ordinary Linux desktop apps: each session is a Wayland compositor with Xwayland,
its own D-Bus bus, sound devices and portals. Apps need no changes to run; this page is
about making them fit in well, for people and coding agents writing or packaging apps, and
about the other kind of app: **web apps** drawn by the shell itself.

Details of everything below: [Wayland support](reference/protocols.md),
[X11 apps](reference/x11.md), [Sessions](guide/sessions.md) and
[D-Bus and portals](reference/dbus.md). For the shell around the apps see [SHELLS.md](SHELLS.md).

## Wayland and X11 apps

### What an app finds

Launched from WebDE (the app menu, a shell's `session.spawn`, or
anything started inside the session), an app gets:

| | |
|---|---|
| `WAYLAND_DISPLAY`, `DISPLAY` | the session's compositor, and its Xwayland |
| `XDG_CURRENT_DESKTOP=WebDE` | portals: WebDE's backend for settings, file chooser, inhibit, notifications, global shortcuts, the camera and screen sharing; GTK's or KDE's for the rest |
| `DBUS_SESSION_BUS_ADDRESS` | the session's own bus (the keyring and document portal forwarded to the host's) |
| `PULSE_SINK`, `PULSE_SOURCE` | the session's speakers and microphone, streamed to and from the browser |
| `XCURSOR_THEME`, `XCURSOR_SIZE` | the shell's cursor |
| `QT_SCALE_FACTOR_ROUNDING_POLICY` | Qt 5 apps on X11 follow scales like 1.5 exactly |

### Fitting in

WebDE honours the usual desktop conventions; an app that follows them works
as on any desktop:

- **A `.desktop` file** with `StartupWMClass` (or a Wayland app id matching the file name)
  gives the window its icon and name in the window list, and lets WebDE tell when the app is
  already open in another session.
- **Decorations**: ask for server-side decorations (`xdg-decoration`) to get the shell's
  title bar, or draw your own; both work. Set an input region so shadows don't take clicks.
- **Theme**: read the Settings portal (`org.freedesktop.appearance`: color-scheme, accent
  colour, reduced motion) and follow its changes; libadwaita, GTK 4 and Qt 6 do.
- **Coming to the front**: use `xdg-activation` with the token you were given (from a
  click, a notification or a tray item). Requests made without the user asking are refused,
  so a minimized window stays minimized.
- **Notifications, tray, media**: `org.freedesktop.Notifications`, StatusNotifierItem
  (with dbusmenu) and MPRIS appear in the shell (notifications and their actions, the tray,
  the media widget and media keys).
- **Files**: use the FileChooser portal; the shell shows its own file dialog, which can also
  upload files from the machine the browser runs on.
- **Text input**: support `text-input-v3` for the browser's input methods (CJK, emoji,
  phone keyboards).
- **Games**: pointer constraints and relative pointer (the browser's Pointer Lock), and
  controllers (each a virtual Xbox 360 pad on the host) work; the browser shows fullscreen apps
  fullscreen.

### Things that differ from a local desktop

- **One output**: the browser tab's desktop area. Its size and scale follow the browser
  window and zoom (`fractional-scale`), and change as it's resized.
- **No Wayland protocols for screen capture, output management or session lock**: the browser is the
  shell. Sharing the screen goes through the ScreenCast portal.
- **Single-instance apps** that find a running copy by a socket or lock file (Chromium,
  Electron apps, Firefox, Steam) hand over to the copy on the host if there is one; WebDE
  offers to close it there or use a separate profile.
- **Latency**: windows are streamed. Prefer partial redraws: only the changed parts are
  read back and sent (a window that keeps changing is sent as video, from the GPU).

### Testing an app

To test an app in WebDE without disturbing your own, run a WebDE on a spare port with
temporary folders (see [Development](reference/development.md)), then start the app inside the session
(the Run box, or `session.spawn` from the browser console: `webde.manager.active.spawn('app')`).
What the session's apps print is in its apps log, `session-<id>.apps.log` (Settings →
About → Logs).

## Web apps in the shell

A shell can show its own pages as windows: Settings and the System Monitor in the default
shell. They're managed like app windows (moved, stacked, maximized, in the window list),
but drawn by the shell in the browser, not streamed.

```ts
// Opens it, or brings it forward if it's open (props are passed again).
session.openWeb('notes', 'Notes', { w: 700, h: 500 }, { file: 'todo' });
// Always a window of its own.
session.openWeb('notes', 'Notes', { w: 700, h: 500 }, { file: 'todo' }, { another: true });
```

The window has `kind: 'web'` and `w.web = { app, props }`. When drawing windows, the shell
puts its own content in the frame's box instead of a canvas (the default shell:
`web/packages/shell/src/components/WebApps.tsx`). Web windows live only in the tab: they
aren't part of the session, so another tab or a reload doesn't have them.

Web apps are part of the shell's own code, with the user's full login. Loading third-party
web apps or plugins at run time isn't supported: it needs a sandbox design of its own.
