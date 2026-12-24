# Keyboard, mouse and shortcuts

This page covers WebDE's keyboard shortcuts, creating your own, Mac keyboards, and what to check if
keys or the mouse don't work as expected.

## Default shortcuts

| Keys | What they do |
|---|---|
| Super on its own, Alt+F1 | Open the [app menu](desktop.md#app-menu) |
| Alt+Tab, Alt+` | [Switch windows](windows.md#window-switcher). Add Shift to go backwards |
| Super+Left, Super+Right | Snap the window to the left or right half |
| Super+Up | Maximize or restore the window |
| Super+W | Show [all windows](windows.md#all-windows) |
| Super+G | Open [Game settings](windows.md#game-settings) over a full-screen window |
| Ctrl+Super+Left, Ctrl+Super+Right | Go to the [desktop](windows.md#desktops) on the left or right |
| Print Screen | Take a [screenshot](screenshots.md) |
| Alt+Print Screen | Take a screenshot of the current window |

Other actions have no keys by default. These include closing or minimizing the window, making it
full screen, moving it to the desktop on the left or right, and logging out.

Browsers and operating systems reserve some keys, such as Alt+Tab, Super and Ctrl+W. Settings marks
these. They only reach WebDE in full screen in Chromium-based browsers, which can lock the keyboard,
or in the kiosk.

## Changing them

Settings → Keyboard shortcuts lists all shortcuts with their keys, what they do and their kind.
They're grouped by app: WebDE's own come first, followed by the shortcuts of each app and the keys
sent to it.

- To see one kind only, use the buttons above the list.
- To add a shortcut, click **Add a shortcut** and choose a kind.
- To change or delete a shortcut, click it.
- To set the keys, press them. A modifier on its own, such as Super, is recorded when you release
  it. Press Escape to cancel, or Backspace to clear the keys.
- To undo your changes in this browser, click **Reset to the default shortcuts**.

Shortcuts are saved in each browser. The exceptions are shortcuts from apps, which the server keeps
for all browsers, and those of the [kiosk](install.md#the-kiosk-webde-on-the-servers-own-screen),
which are in `config.toml`.

Shortcuts use the physical keys, so they stay in the same place with any keyboard layout. Keys that
aren't in the list go to the app. If you delete a shortcut, apps receive its keys again.

## Kinds of shortcut

| Kind | What it does |
|---|---|
| **WebDE action** | Controls WebDE, for example switches windows, opens the app menu, closes, minimizes or maximizes the current window, or logs out. |
| **Send keys to an app** | Presses keys, such as Ctrl+Shift+M, in a running app, even when it isn't in front. |
| **Command** | Runs a command in the current session. |
| **Sequence** | Runs several steps one after another. |
| **Multibind** | Runs every shortcut that uses the same keys, instead of only the first. |
| **From an app** | A shortcut that an app asked for itself. See [Global shortcuts](../reference/dbus.md#global-shortcuts). |

### Send keys to an app

This is for apps that can't ask for shortcuts themselves. The app's front window receives the
keyboard for a moment, and then returns it. Nothing moves on the screen. If the app isn't running, a
message tells you.

The keys are pressed and released immediately, so you can't hold them. For push to talk, use a
shortcut from the app itself. Some games pause for a moment when they lose the keyboard.

### Sequence

The steps can be WebDE actions (except switching windows), keys sent to an app, commands,
multibinds, and pauses of up to 10 seconds. A sequence can also show a notification when it runs.

### Multibind

A multibind runs WebDE's shortcuts and those of all apps that use its keys. Apps' own shortcuts stay
held for as long as you hold the keys. A multibind can also show a notification each time.

If a sequence runs a multibind, apps' own shortcuts are pressed and released immediately. If the
multibind includes the same sequence, the sequence isn't started again.

## New defaults, export and import

When a new version of WebDE adds default shortcuts, they're added to your list too, unless you
already use their keys or have assigned the action to other keys. Defaults that you deleted stay
deleted.

To copy your shortcuts to another browser, click **Export**, which saves `webde-shortcuts.json`, and
then **Import…** in the other browser. You can replace the shortcuts there or add to them. If you
add them, keys that are already in use there keep their function. Shortcuts from apps and those of
the kiosk aren't included.

A file can contain commands to run. WebDE tells you how many when you import it, so only import
files that you trust.

The file is JSON with these fields:

| Field | What it contains |
|---|---|
| `webde` | `"shortcuts"` |
| `version` | `1` |
| `shortcuts` | The shortcuts. |
| `offered` | The defaults that have already been added to this list. If the file is from an older version of WebDE, this is how the newer defaults are recognized. |

## Mac keyboards

On a Mac, the Command key works as Ctrl, so that Command+C copies, for example. In terminals, it
works as Ctrl+Shift. To use it as Super instead, change **Command (⌘) key** under Settings →
Displays & input. Each browser has its own setting.

| Mac keys | What apps receive |
|---|---|
| Cmd+←, Cmd+→ | Go to the start or end of the line |
| Cmd+↑, Cmd+↓ | Go to the start or end of the document |
| Option+←, Option+→, Option+⌫ | Move or delete by word |
| Cmd+⌫ | Delete to the start of the line |
| Control, Option | Ctrl, Alt |

## When keys or the mouse misbehave

Under Tests in Settings → Displays & input:

- **Key test** shows what the browser reports for each key. Use it if a keyboard or an input method
  doesn't work as expected.
- **Mouse capture test** shows whether the browser lets games capture the mouse (pointer lock), and
  what movement it reports.

If a game captures the mouse but the browser doesn't allow it, the game still receives the movement,
although its pointer stays in place. This keeps the camera from jumping when the game centres the
pointer again. Click the window to capture the mouse.
