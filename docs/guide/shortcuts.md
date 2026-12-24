# Keyboard, mouse and shortcuts

WebDE's keyboard shortcuts and how to make your own, Mac keyboards, and what to check when keys or
the mouse misbehave.

## Default shortcuts

| Keys | What they do |
|---|---|
| Super on its own, Alt+F1 | [Apps](desktop.md#app-menu) |
| Alt+Tab, Alt+` | [switch windows](windows.md#window-switcher) (with Shift, backwards) |
| Super+Left, Super+Right | snap the window to a half |
| Super+Up | maximize or restore the window |
| Super+W | [all windows](windows.md#all-windows) |
| Super+G | [Game settings](windows.md#game-settings), over a full-screen window |
| Ctrl+Super+Left, Ctrl+Super+Right | the [desktop](windows.md#desktops) on either side |
| Print Screen | take a [screenshot](screenshots.md) |
| Alt+Print Screen | take a screenshot of the window in front |

Moving the window to the desktop on either side has no keys by default, nor have the other shell
actions (close, minimize, full screen, log out…).

**Keys browsers and systems usually keep** (Alt+Tab, Super, Ctrl+W…) are marked in Settings: they
reach WebDE only in full screen in Chromium (keyboard lock) or on the machine's own screen.

## Changing them

Settings → Keyboard shortcuts has one list of every shortcut, each with its keys, what it does and
its kind, grouped by app (WebDE's own first, then each app's: its own and keys sent to it). Chips
show one kind, **Add a shortcut** lists them all, and clicking one opens it to change or delete. All
are kept per browser, except apps' own and the
[kiosk's](install.md#the-kiosk-webde-on-the-servers-own-screen).

A key is recorded by pressing it (a modifier on its own counts once it's let go; Escape cancels,
Backspace clears). Keys are the physical keys, so they stay put on any layout. Any key not listed
goes to the app, so removing a shortcut gives its keys back to apps. **Reset to
the default shortcuts** undoes this browser's changes.

## Kinds of shortcut

- **WebDE action**: something WebDE does: switch windows, open Apps, close, maximize or restore,
  minimize the window in front or make it full screen, log out.
- **Send keys to an app**: presses keys (Ctrl+Shift+M) in a running app, wherever you are, for apps
  that can't ask for shortcuts. The app's front window gets the keyboard for a moment and gives it
  straight back; nothing moves on screen. The keys are pressed then let go at once, so holding them
  down doesn't work (push to talk needs the app's own), and some games pause for a moment when they
  lose the keyboard. When the app isn't running, a message says so.
- **Command**: runs a command in the session in front, as a launcher entry does.
- **Sequence**: several steps in turn from one shortcut: WebDE actions (not the switcher), keys sent
  to an app, commands, multibinds, and waits (up to 10 s each). It can show a notification when it
  runs.
- **Multibind**: its keys run every shortcut on them at once, not only the first: WebDE's own and
  apps' own (across apps; held down, they stay held). Without one, only the first shortcut on some
  keys works. It can show a notification each time; a sequence's step runs it (apps' own get a press
  and an immediate release), and a sequence it runs again doesn't loop.
- **From an app**: see [Global shortcuts](../reference/dbus.md#global-shortcuts); apps ask for these
  themselves.

## New defaults, export and import

A changed list still gets the defaults a newer WebDE adds, unless it already uses their keys or has
the action on other keys; defaults deleted here stay deleted. **Export** saves this browser's list
as `webde-shortcuts.json`, and **Import…** reads one, to replace this browser's or add to it (keys
already in use here keep what they do). Apps' own shortcuts aren't in the file (the server keeps
them for every browser), nor the kiosk's (`config.toml`). The file is JSON: `webde` ("shortcuts"),
`version` (1), `shortcuts` (the bindings) and `offered` (the defaults the list has been offered, so
that one from an older WebDE gets the newer ones). It can hold commands to run, and the import says
how many.

## Mac keyboards

On a Mac (Settings → Displays & input, per browser), Command acts as Ctrl: copy, paste, save…; in
terminals Ctrl+Shift.

| Mac keys | Apps get |
|---|---|
| Cmd+←/→ | the start/end of the line |
| Cmd+↑/↓ | the start/end of the document |
| Option+←/→, Option+⌫ | by word |
| Cmd+⌫ | delete to the line's start |
| Control, Option | Ctrl, Alt |

Or make Command Super.

## When keys or the mouse misbehave

Under Advanced in Displays & input:

- The **Key test** shows what the browser reports, for keyboards and input methods that misbehave.
- The **Mouse capture test** shows whether the browser grants pointer lock (games) and what movement
  it reports.

When a game locks the pointer and the browser won't capture the mouse, the game still gets the
movement (only its pointer stays put), so a camera doesn't jump when the game re-centres the
pointer; clicking the window captures it.
