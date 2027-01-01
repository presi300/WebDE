# Building a shell for WebDE

A **shell** is the web page WebDE serves: everything around the app windows (bars, menus,
the desktop, settings). WebDE's server and compositor don't depend on it; any shell built on
the client library works. This page is for people and coding agents writing one.

The quickest start is the example, [`web/examples/minimal-shell`](../web/examples/minimal-shell):
a working desktop in about 200 lines of plain TypeScript. Copy it and grow it.

For apps (what WebDE runs inside a shell, and how they fit in) see [APPS.md](APPS.md).

## The parts

- **The client library** (`web/packages/client`, `@webde/client`): talks to the server and
  the sessions, draws app windows into canvases, sends them input, plays their sound,
  forwards controllers and manages the windows (placement, stacking, maximize, fitting). No
  React; React shells use the hooks in `@webde/client/react`. Its entry point,
  [`web/packages/client/src/index.ts`](../web/packages/client/src/index.ts), lists everything a shell may use:
  anything not exported there is internal and may change.
- **The default shell** (`web/packages/shell`, `@webde/shell`): a Vite + React app built on
  the library. The full-featured reference: when unsure how something is done, look there.
- **The components** (`web/packages/kit`, `@webde/kit`): what the default shell's screens are made of.
  They know nothing of WebDE, and other shells can use them.
- **The example shell** (`web/examples/minimal-shell`): the library alone, no framework.
  `tests/browser.sh` builds it and drives it in a browser, so it stays working.

None of them is on npm yet (the library's API is settling). There are two ways to have them:

- **From a release:** each has the library, the [components](COMPONENTS.md) and the default shell's
  source as packages: `webde-client-….tgz`, `webde-kit-….tgz` and `webde-shell-….tar.gz`. Your shell
  can then be a project of its own. Each package's README says how to use it
  ([library](../web/packages/client/README.md), [components](../web/packages/kit/README.md),
  [shell](../web/packages/shell/README.md)). `nix develop -c ./web/pack.sh` makes them from a checkout.
- **In this repository:** a shell lives in the `web/` npm workspace (add its folder to `workspaces` in
  `web/package.json`) and depends on `"@webde/client": "*"`.

## What a shell does

In order, as the example's `start()` does them:

1. **`installErrorReporting()`**: page errors go to the server's log.
2. **Logging in.** `await api.me()`:
   - throws `LoginNeeded`: there's no login cookie. Login links (`webde --login-link`) and
     login services are handled by the server's own pages; a shell just says so.
   - `state` is `'setup'` (no password yet) or `'locked'`: show a password screen, call
     `api.setPassword(p)` or `api.unlock(p)` (`PasswordError` has a message to show), then
     reload (or go on: the default shell does after `unlock`). A locked device can't read the
     shell's settings; `api.loginScreen()` gives it the default shell's look for this screen.
   - `state` is `'ok'`: go on.

   On a slow connection, `askAhead('me', 'sessions', 'shell', 'config')` before `api.me()` saves
   a round trip: the first calls for these (`manager.init()` makes two of them) take those answers.
   Call `forgetAhead()` if the browser isn't let in, and once the page is up.
3. **`installGlobalInput()`**: page-wide keyboard, paste, controllers and media keys go to
   the session in front.
4. **`await manager.init()`**: attaches this tab's sessions after a reload (not after the
   server has started again). A new tab has none: offer `manager.list` (`manager.attach(id)`)
   and `manager.create()`, a session picker. `manager.active` is the session shown (null
   until one is chosen); `manager.subscribe(fn)` tells you when it changes.
5. **The desktop.** Give the active session the element its windows live in:
   `session.setDesktop(el)`. The library measures it: its size is the screen apps see. Call
   `setDesktop(null)` on the session you stop showing.
6. **Drawing windows.** `session.subscribe(render)` is called on every change (unsubscribe
   when you stop showing it). `session.wins` holds every window (`Win`); draw each by kind:
   - `toplevel`: an app window. Put a frame at `w.x, w.y` (stacked by `w.z`), with a title
     bar when `session.hasTitlebar(w)` (`TITLEBAR_H` tall), and inside it a box of
     `session.contentSize(w)` holding `w.surface.clip`, the library's element (canvas and
     input area). While a lost connection is made again (`session.status` is `offline`) the
     windows stay in `session.wins` with their last picture. Hide it when `w.minimized`. A full-screen window can be smaller than its
     box: `session.fullscreenInset(w)` says how much is left on each side, to show it in the
     middle on black (the default shell gives the box a black border that wide). It's 0, 0 for
     every other window.
     While `w.carried` (a browser tab being dragged out), give its frame and everything in it
     `pointer-events: none`: the pointer must reach what's below.
   - `popup` (menus, tooltips): `session.popupsOf(w.id)` gives a window's popups; place each
     at `p.px, p.py` inside its parent's box, above everything.
   - `override` (X11 menus) and `layer` (apps' bars and overlays, wlr-layer-shell): at
     `w.ox, w.oy` on the desktop. An X11 app's picture of what it drags is an `override` too, and
     `w.carried`, as above.
   - `web`: a window the shell draws itself (`session.openWeb`); the default shell uses
     them for Settings and the like.
7. **Window actions**, from your frame's controls: `session.beginMove(w, pointerEvent)` and
   `session.beginResize(w, edges, pointerEvent)` (edges: top 1, bottom 2, left 4, right 8;
   the library follows the pointer until it's released), `focus(w.id)`, `close(w)`,
   `minimize(w, on)`, `maximize(w, on)`, `setFullscreen(w, on)`. Focus on pointer down
   (in the capture phase, so the app gets the click too).
8. **Starting apps**: `session.spawn(command)` (a shell command, run in the session), or
   `launch(session, command)` for installed apps (it asks what to do about apps already open
   in another session).

### Styles

Import `@webde/client/base.css` before your own: the rules the library's
elements need (the canvas, the input area, the hidden keyboard field). Without it, windows
don't draw or take input properly.

### The keyboard

While an app window has focus, keys go to a hidden textarea, the
keysink (`#keysink`). The library makes it if the page has none; a page may put its own in
`index.html` (the default shell does, so phone keyboards behave from the start). A shell's
own menus and dialogs: while one has focus, keys stay with it (the library leaves alone
fields, `.dialog`, `.popover`, `.context-menu` and anything marked `data-overlay`); when it
closes, `returnFocusToApp(element)` gives the keyboard back to the app window that had it.

## What the shell supplies

The library asks the shell for a few things; each has a default.

- **Its look, for apps**: `look.set({ dark, accent, animations, cursorTheme, cursorSize,
  iconTheme, font, colors, terminals, apps })`. `iconUrl(name, size)` gives icons of the `iconTheme`; say how big you show one, or it comes
  as big as it is. Apps follow it (the Settings portal, `XCURSOR_*`), and terminals get the
  sixteen `colors` (base16's order) while `terminals` is on, GTK and KDE apps
  while `apps` is (left out, nothing of theirs is touched). Default: dark, a blue accent.
- **Questions**: `setPrompts({ choose(title, message, choices) })` asks the user to pick an
  action (for example where to open an app that's open in another session), resolving to a
  choice's `value` or `null`. Default: the browser's `confirm()`.
- **Window placement**: `setWindowPolicy({ place, maximizedArea, snapping, keepsKeyboard })` (see below).
- **Snapping**: `session.tile(w, 'left' | 'right' | 'top-left' | … | null)`, `w.tiled`,
  `tileRect(w, tile)`; while a window is dragged to an edge, `session.snapPreview` is the
  rectangle it will snap to (draw an outline there; the default shell's is `.snap-preview`).
- **A window in its own tab**: `session.canHaveTab(w)`, `openOwnTab(w)` (in a click or key
  handler: browsers open tabs only then), `endOwnTab(w)` to bring it back. While
  `w.inOwnTab`, list the window but give it no frame; `focus(w.id)` goes to its tab. That
  tab loads your shell too, with `ownTab` set (`{ session, window }`, otherwise null): draw
  the one window (`session.ownWindow`) and its dialogs and menus, and nothing else.
  `session.tabOver` says the window has left it: close the tab. The default shell's is
  `OwnTab.tsx`.
- **Desktops**: `session.desks` (`count`, `current`), `w.desk` (-1: every desktop),
  `session.deskWindows` (the windows to list in a task bar or switcher), `onDesk(w)`,
  `switchDesk(i)`, `addDesk()`, `removeDesk(i)`, `moveToDesk(w, i, follow?)`. Windows on
  other desktops stay in `wins`: hide them (the default shell's `.window.off-desk`); the
  library tells their apps they can't be seen.

## The window manager and its hooks

The library manages windows: where new ones go, stacking, maximize and fullscreen, fitting
windows to a smaller screen, the mobile layout, and windows shown in another tab before.
A shell changes the defaults with `setWindowPolicy`, called once before windows arrive:

```ts
setWindowPolicy({
  // Where a new window goes (its frame's top left). Its size isn't known
  // yet; cascade() is the default place.
  place: (w, desk, cascade) => ({ x: desk.workArea.x + 16, y: desk.workArea.y + 16 }),
  // The area a maximized window fills, its title bar included.
  maximizedArea: (w, desk) => ({ ...desk.workArea, y: desk.workArea.y + 40, h: desk.workArea.h - 40 }),
  // Whether dragging a window to a screen edge snaps it (asked as each drag
  // starts; snapped halves and quarters are parts of maximizedArea).
  snapping: () => true,
  // Whether what has the keyboard in the page keeps it when a window takes
  // the focus by itself (an app opens one while you type in a menu). Call
  // returnFocusToApp when the menu closes.
  keepsKeyboard: (el) => !!el.closest('.my-menu'),
  // What a full-screen window fills, if that's more than the desktop (the
  // shell's bars hide for it). Apps are told the screen is this big.
  fullscreenSize: () => {
    const r = document.documentElement.getBoundingClientRect();
    return { w: r.width, h: r.height };
  },
});
```

`desk` has the desktop's `width`, `height`, `workArea` (what apps' bars leave free) and
`mobile`. `place` isn't asked for windows restored as they were in another tab, X11 windows
that chose their own place, or on mobile; dialogs are centred on their parent once their
size is known. A shell's own bars are best kept outside the desktop element, so the library
never places windows under them.

## Settings

Each shell keeps its own settings on the server, by an id of its choosing (small letters,
digits, `-` and `_`):

```ts
const { defaults, user } = await api.shell('myshell'); // the system's defaults, your changes
await api.changeShell(patch(user, changes), 'myshell'); // save what you changed
```

The shell has its own built-in defaults; it merges built-in ← `defaults` ← `user` and saves
only what differs from the first two (`diff`, `merge` and `equal` in the library help).
`changeShell` takes a JSON merge patch (`patch(from, to)` makes one) and answers with `user` as it is
now, so two browsers open at once don't undo each other's changes. `saveShell` replaces everything.
They're saved in `shell-<id>.json` next to `config.toml`; an administrator sets system
defaults under `[shells.<id>]` in the defaults file, or as `WEBDE__SHELLS__<ID>__<name>`
variables. The default shell has no id: `shell.json` and `[shell]`.

Settings that belong to one browser (sound devices, stream quality, the Mac Command key)
are kept in the browser by the library: `loadStreamPrefs`, `devicePrefs`, `keyPrefs` and
the like.

## Versions

The library checks the server's and each session's protocol version (`PROTOCOL`) and
tells the user when one is older. The API and the wire protocol only change incompatibly
with a new version; new fields and messages can appear at any time, so ignore what you
don't know. The versioning rules: [HTTP API](reference/http-api.md#versions).

## Beyond the example

The default shell does much more, all through the library; look there for how. Its UI is
built from a small component kit (`web/packages/kit`, `@webde/kit`: buttons, fields, lists, menus,
popovers, dialogs, setting rows, and the tokens they're styled with); open `#gallery` on a
WebDE page to see them all.

Its bars are rows of **modules** (`components/bar/modules.tsx`). A module is a name, a
description, an icon, on/off options with their defaults, and a view; `MODULES` lists them
by type, and Settings builds the bar editor from it. A view gets the session shown, whether
the bar is vertical, its size, the widget's options (the defaults filled in) and the bar:

```tsx
export const MODULES: Record<BarWidgetType, BarModule> = {
  clock: { name: 'Clock', description: 'Time and date, with a calendar', icon: Clock,
    options: { seconds: { label: 'Seconds', default: false } }, View: ClockModule },
  // …
};

function ClockModule({ s, vertical, size, props, bar }: ModuleProps) { /* … */ }
```

To add one, add its type to `BarWidgetType` (`shell/config.ts`) and its entry to `MODULES`.

Its **widgets** (`components/widgets/`) are for the desktop and the panel over games. One entry in
`WIDGETS` (`registry.tsx`) is all a new one takes: the picker, both boards and Settings go by that list.

```tsx
export const WIDGETS: Record<string, WidgetDef> = {
  timer: { name: 'Timer', description: 'Counts down, then tells you.', icon: TimerIcon,
    category: 'time', sizes: ['M', 'S'], props: { minutes: 25, label: 'Focus' }, View: Timer, Settings: TimerSettings },
  // …
};

function Timer({ s, size, props, set, sample, over }: WidgetProps) { /* … */ }
```

- **Sizes** are cells of 160 px with 16 px between them: `S` is one, `M` two side by side, `L` two by
  two; `XS` is a single line, as small as its text. The first is the usual one. A view fills its frame;
  the frame has the dragging, the settings button and the removing.
- **`props`** are the defaults of what's kept with each widget; `set` changes some of them. They're part
  of the shell's settings, the same in every browser, so keep a browser's own things elsewhere.
- **`sample`** is set in the picker's pictures: show something made up, and don't ask anybody for data.
- **`when`** (in the entry) says whether the picker offers it now: for one that needs something switched on.
- **`over`** is set over a game. A widget pinned there stays while it's played and gets no clicks.
- One that fails shows a message in its own frame. One of a kind this version doesn't know does too,
  and keeps its settings.

| Feature | Library | Default shell |
|---|---|---|
| Sessions: switch, start, end, rename | `manager`, `api.sessions`, `createSession`, `renameSession`, `endSession` | `components/bar/Sessions.tsx` |
| Sessions' quick stats, who has each open, and a still of each | `api.sessionUsage`; `viewers` and `preview_at` in `manager.list`; `manager.onLeave` (just before a session stops being shown), `session.desktopElement`, `sendPreview`, `previewUrl` | `components/bar/Sessions.tsx`, `components/windows/stills.ts` |
| Apps' windows grouped by app, with stills | `session.appWindows`, `focus`, `minimize`, `close` | `components/bar/TaskManager.tsx`, `apps.tsx`, `components/windows/thumb.tsx` |
| Apps' global shortcuts (GlobalShortcuts portal) | `session.appShortcuts`, `shortcutRequests`, `appShortcutsDone`, `setAppShortcut`, `forgetAppShortcuts`; the library catches the keys; `fromXdgTrigger` for an app's suggested keys | `components/dialogs/AppShortcuts.tsx` |
| Whether an app may use the camera (Access portal). Without it, apps that ask wait for ever | `session.accessRequests`, `accessDone` (`null`: no answer); the answers kept: `askCameraApps`, `cameraApps` | `components/dialogs/AccessRequests.tsx`, `components/settings/sound.tsx` |
| An AI assistant at work in a session (MCP), and its question whether it may use the user's. Without it, the assistant is told nobody answered | `session.assistant`, `assistantGo`, `assistantMay`; adding them: `api.assistants`, `addAssistant`, `changeAssistant`, `removeAssistant` | `components/Assistant.tsx`, `components/settings/assistants.tsx` |
| The chat with an assistant, where one is set up | `chat` (`on`, `conversations`, `follow`, `read`, `ask`, `answer`, `stop`, `remove`; an emitter); the programs for it: `api.chatPrograms`, `programOffers`, `installProgram`, `removeProgram` | `components/chat/`, `components/settings/chatPrograms.tsx` |
| Apps that share the screen (ScreenCast portal). Without it, they wait for ever | `session.screenRequests`, `shareScreen` (from a click), `refuseScreen`; `sharesScreen`, `stopScreens`; `canShareScreen` | `components/dialogs/ScreenRequests.tsx`, `components/bar/Sound.tsx` (`ScreenShared`) |
| A screensaver | `manager.setCovered` (the windows aren't sent while nobody sees them), `session.needsScreen` (a video, a call, a full-screen app: keep it away); the page's `webde-controller` event (a controller is used) | `components/saver/` |
| Window switcher (Alt+Tab) | `session.appWindows` (most recent first), `focus`, `close`; `shortcuts.grab` to have every key while it's open, `shortcuts.match` to know its own keys | `components/windows/WindowSwitcher.tsx` |
| Sound: volumes, apps, microphone | `session.mixer`, `setVolume`, `audioDevices` | `components/bar/Sound.tsx` |
| Whose speakers, microphone and camera: this device's, another's, or off | `session.place`, `setPlace`, `useShared`, `shared`; `cameraAvailable`, `cameraUsed`, `canSendCamera`; `manager.sharedDevices` | `components/bar/SoundDevices.tsx` |
| Sharing this device's with a session elsewhere | `sharing` (`start`, `stop`, `set`, `state`, `use`; an emitter), on a page that attaches no session | `components/share/Share.tsx` |
| Media players | `session.media`, `mediaAction` | `components/bar/Media.tsx` |
| Tray icons and their menus | `session.tray`, `trayActivate`, `trayMenu` | `components/bar/Tray.tsx` |
| Connection and stream numbers | `session.status`, `stats`, `net` | `components/bar/Status.tsx` |
| Streaming choices (this browser's, over the server's defaults) | `streamPrefs` (`prefs`, `update`, `setResolution`, `reset`; an emitter) | `components/bar/QuickSettings.tsx`, `components/settings/streaming.tsx` |
| Notifications | `session.notifications` (popped up now), `notificationList` (all still open, newest first), `notificationAction`, `hideNotification`, `closeNotification`, `clearNotifications` | `components/Notifications.tsx` |
| Files an app drags, to download | `session.draggedFiles`, `describeFiles`, `downloadFiles` (copied ones: the library's own toast) | `components/dialogs/DropToDevice.tsx` |
| Apps' file dialogs | `session.fileDialogs`, `fileDialogOf(window)`, `fileDialogDone` | `components/dialogs/FileDialog.tsx` |
| Password prompts (polkit) | the HTTP API ([`/api/auth`](reference/http-api.md#password-prompts)) | `components/dialogs/Auth.tsx` |
| Installed apps and icons | `api.apps` (with what runs a `terminal` app), `iconUrl`, `launch(session, command)` | `components/bar/AppMenu.tsx` |
| Shell shortcuts (keys the apps don't get) | `shortcuts.define(actions, defaults)`: the library catches the keys before apps get them, keeps each browser's keys, and gives the app back keys it already had; `keyNames` to show them, the kit's `KeyField` to record them. A binding carries what its action needs (`command`; `app` and `send`; `steps`; `notify`), and the action gets it as `binding`. An action with `sharesKeys` (a multibind) makes its keys run every binding and app's shortcut on them; `shortcuts.trigger(keys)` does the same without the keys. An action runs once however long its keys are held, unless it `repeats`. Defaults added to `define` later reach changed lists too. `shortcutsFile()` gives this browser's list as a file's text; `parseShortcuts(text)` reads one, for `shortcuts.set(list, offered)` or `addShortcuts(list)`; `runsCommands` tells which to warn about | `shell/shortcuts.ts`, `components/settings/shortcuts.tsx` |
| Keys sent to an app (global keys for apps without the portal) | `session.sendKeys(windowId, keyCodes('Ctrl+Shift+KeyM'))`: the window gets them though another has the keyboard | `shell/shortcuts.ts` (`send`), `components/bar/apps.tsx` (`windowsOf`) |
| Phones and tablets | `session.mobile`, `setOverlay`, `appWindows` | `components/Mobile.tsx` |
| Installing it as an app | nothing: a web app manifest, icons and a service worker are the shell's own files (`sw.js` must only touch its own) | `public/`, `shell/installed.ts` |
| Settings | `api.config`, `api.patchConfig` | `components/settings/` |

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

Never develop against the WebDE you use: run one of your own on a spare port, with its own
folders.

```sh
WEBDE_LISTEN=127.0.0.1:18080 WEBDE_RUNTIME_DIR=/tmp/webde-dev/run \
  WEBDE_CONFIG=/tmp/webde-dev/config.toml cargo run --release
```

### With hot reload

In your shell's folder, `WEBDE_DEV_TARGET=127.0.0.1:18080 npm run dev`
(the example's `vite.config.ts` forwards the API, the session sockets and the login pages to
WebDE), then open the login link WebDE printed with the dev server's address instead
(`http://localhost:5173/login?t=…`).

### As it will be served

`npm run build` in your shell's folder, then start WebDE with
`--shell-dir path/to/dist`.

### Testing

[`minimal-shell.spec.ts`](../tests/browser/example-shell/minimal-shell.spec.ts)
uses the example in headless Chromium (log in, open an app, move it, type into it, close it,
settings, no page errors); copy it for your own shell. Run it with
`nix develop -c ./tests/browser.sh minimal-shell`.

## Without a server

A shell can run as a plain web page, for a demo or a website, if the page itself answers what a
server would. A shell on the client library asks in three ways. Answer them in a script that runs
before the shell's first line:

1. **Requests to `/api/…`.** Replace `window.fetch` with a function that answers those itself and
   passes the rest on. The default shell needs `me`, `config`, `shell`, `sessions` and `apps` to start
   ([the HTTP API](reference/http-api.md) has their answers' form); the others can answer 404.
2. **The session's connection.** The library starts a `Worker` from `net-worker.js`, which holds the
   WebSocket. Replace `window.Worker` for that address:

   ```ts
   class SessionWorker {
     onmessage: ((e: { data: unknown }) => void) | null = null;
     private say(data: unknown) { setTimeout(() => this.onmessage?.({ data })); }
     postMessage(m: { t: string; data?: unknown }) {
       if (m.t === 'connect') {
         this.say({ t: 'open' });
         this.say({ t: 'text', data: JSON.stringify({ t: 'hello', protocol: 1, socket: '', audio: false }) });
       } else if (m.t === 'send' && typeof m.data === 'string') {
         const said = JSON.parse(m.data);
         if (said.t === 'spawn') openSomething(said.cmd); // an app was started
       }
     }
     terminate() { this.onmessage = null; }
   }
   ```

   The messages are [the wire protocol](reference/wire-protocol.md)'s. Most can be ignored.
3. **Pictures** at `/api/icon/…` and `/api/wallpaper`, asked for by `<img>` and CSS. Put files there,
   or leave them out: an app without an icon gets its first letter.

`mobile: true`, in the session's entry in `sessions` and in its `hello`, gives the phone's shell.

To open a session at once, without the picker, put it in `sessionStorage` first, with the same
`server_start` as in the answer to `sessions`:
`webde.tab` = `{"attached": ["demo"], "active": "demo", "server": "…"}`.

There are no apps to show, so the windows are the shell's own: `session.openWeb` ([web apps in the
shell](APPS.md#web-apps-in-the-shell)). In the default shell, add their content to `moreWebApps`
(`components/WebApps.tsx`) and their names and icons to `SHELL_APPS` (`components/bar/apps.tsx`).
Settings, buttons and menus that need a server stay where they are; take out those you don't want.

[WebDE's website](reference/website.md) does all of this: `web/packages/site/src/server.ts` has
the answers.
