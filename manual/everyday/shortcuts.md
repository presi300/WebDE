<!-- covers: docs/guide/shortcuts.md -->

# Use keyboard shortcuts

## The ones that are there

| Press | To |
|---|---|
| Super, or Alt+F1 | open Apps |
| Alt+Tab, or Alt+` | switch windows. Add Shift to go backwards |
| Super+Left, Super+Right | put the window on the left or right half |
| Super+Up | maximize the window, or restore it |
| Super+W | see all windows |
| Super+G | open the game settings over a full-screen window |
| Ctrl+Super+Left, Ctrl+Super+Right | go to the desktop on the left or right |
| Print Screen | take a screenshot |
| Alt+Print Screen | take a screenshot of this window |

Super is the Windows key. On a Mac, see [below](#on-a-mac).

> [!TIP]
> Does your own computer react instead? Turn on **Full screen** in the quick settings. In Chrome and Edge, WebDE then
> gets all keys. Other browsers keep some for themselves.

## Change them, or add your own

Go to **Settings → Keyboard shortcuts**.

![The list of shortcuts in Settings, each with its keys and what it does](../images/set-shortcuts.webp)

- **To change one,** click it, and press the new keys.
- **To add one,** click **Add a shortcut**, and choose what it should do.
- **To start over,** click **Reset to the default shortcuts**.

If you delete a shortcut, your apps get its keys again. Each browser has its own shortcuts.

## What a shortcut can do

| Kind | For example |
|---|---|
| **WebDE action** | close the window, or move it to the next desktop |
| **Send keys to an app** | mute yourself in a meeting while you're in another window |
| **Command** | start a program with your favourite options |
| **Sequence** | several of these, one after the other |
| **Multibind** | one key for everything that uses it, in WebDE and in your apps |
| **From an app** | push to talk. The app asks for these itself |

<details>
<summary>Good to know about these</summary>

- **Keys sent to an app** are pressed and released at once. To hold a key, as for push to talk, use the app's own shortcut.
  Some games pause for a moment.
- **A sequence** can also have pauses of up to 10 seconds, and show a notification when it runs. It can't switch windows.
- **A multibind** keeps apps' own shortcuts held for as long as you hold the keys.
- **Shortcuts from apps** are the same in every browser.

</details>

## Take them to another browser

Click **Export** to save your shortcuts as a file. In the other browser, click **Import…**, and choose it. You can replace
what's there, or add to it.

> [!WARNING]
> Such a file can contain commands that run on your server. Only import files that you trust. WebDE tells you how many
> commands are in it.

## On a Mac

**Command** works as Ctrl, so Command+C copies as usual, also in terminals. To use it as Super instead, change
**Command (⌘) key** under **Settings → Displays & input**.

<details>
<summary>All Mac keys</summary>

| You press | Apps do |
|---|---|
| Cmd+←, Cmd+→ | go to the start or end of the line |
| Cmd+↑, Cmd+↓ | go to the start or end of the document |
| Option+←, Option+→ | move by a word |
| Option+⌫ | delete a word |
| Cmd+⌫ | delete to the start of the line |

Control and Option are Ctrl and Alt. macOS keeps Cmd+Q, Cmd+Tab and Cmd+Space for itself. The browser keeps Cmd+W, Cmd+T
and Cmd+N, unless it's in full screen.

</details>

## The letters are in the wrong places

Your apps use another keyboard layout than your keyboard has. Go to **Settings → Displays & input**, and set **Keyboard
layout for apps**, such as `de` for German. Then start a new session.

<details>
<summary>A key does nothing, or something odd</summary>

Under **Tests** on the same page, **Key test** shows which keys reach WebDE. If a key doesn't appear there, your computer
or browser keeps it.

</details>

For developers: [shortcuts in detail](../../docs/guide/shortcuts.md).
