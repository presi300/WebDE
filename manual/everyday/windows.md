<!-- covers: docs/guide/windows.md -->

# Arrange your windows

Windows work as they do on Windows or KDE, so you can start right away. This page shows what else they
can do.

## Move and resize

Drag a window by its title bar to move it, and by its edges to resize it.

> [!TIP]
> Hold **Alt** and you don't have to aim: drag anywhere in a window to move it, or drag with the right
> mouse button to resize it.

Double-click the title bar to fill the screen, and again to go back.

## Put two windows side by side

Drag a window to the left or right edge of the screen. An outline shows where it will go. Let go, and
it fills that half.

![A window dragged to the left edge, with an outline over the left half](../images/snap.webp)

| Drag it to | It fills |
|---|---|
| the left or right edge | that half |
| a corner | that quarter |
| the top | the whole screen |

Drag the window away again, and it gets its old size back. With the keyboard, press **Super+Left** or
**Super+Right**. (Super is the Windows key.)

## Find a window

**All windows** shows everything that's open, side by side. Press **Super+W**, or right-click the desktop
and choose **Show all windows**.

![Three windows side by side, with a search field and the desktops above them](../images/all-windows.webp)

Click a window to go to it, or type a few letters of its name.

To only switch quickly, hold **Alt** and press **Tab** until the right window is selected. Then let go.

![The window switcher, with the second of three windows selected](../images/switcher.webp)

<details>
<summary>If your own computer reacts to these keys</summary>

Turn on **Full screen** in the quick settings. In Chrome and Edge, WebDE then gets all keys. In other
browsers, use **Alt+`** in place of Alt+Tab.

</details>

## Use several desktops

If the screen gets crowded, put some windows on another desktop. You can have up to 20.

1. Press **Super+W**.
2. Click **+** at the top to add a desktop.
3. Drag a window onto it.

Switch desktops with **Ctrl+Super+Left** and **Ctrl+Super+Right**, or with the **Desktops** widget in the
bar.

To remove a desktop, click **×** on it. Its windows move to the desktop before it.

## Everything else is in the menu

Right-click a window's title bar for all it can do.

![A window's menu, from Minimize to Close](../images/window-menu.webp)

**Full screen** hides the bars. Move the pointer to the edge of the screen to see them.

**Open in its own tab** gives the window a browser tab of its own. That's handy for a second monitor: drag
the tab there. To get the window back, close the tab.

## Play in full screen

Press **Super+G** over a full-screen game to open its settings. The game keeps running behind them.

![The game settings over a card game: statistics, widgets and streaming settings](../images/game-settings.webp)

Here you can see the frame rate, lower the resolution on a slow connection, or keep a widget on screen
while you play. Press **Super+G** again to close it.

## Change how windows look and behave

Go to **Settings → Appearance**. Under **Windows**, you can move the window buttons to the other side,
change their style, and choose what a double-click on the title bar does. You can also turn off snapping.

## Good to know

<details>
<summary>What WebDE remembers</summary>

Each window's place and size, whether it's minimized, maximized, snapped or full screen, and which desktop
it's on. It's all the same when you come back, also on another device. If the screen is smaller, the
windows are adjusted to fit.

</details>

<details>
<summary>More about windows in their own tab</summary>

- The app sees the tab as a second monitor.
- Move the pointer to the middle of the top edge for **Full screen** and **Return to the desktop**.
- WebDE's shortcuts don't work there, because the app gets every key.
- On the desktop, the app's icon in the bar is marked. Click it to go to the tab.
- When an app goes full screen, WebDE offers it a tab. To stop that, turn off **Offer full-screen apps
  their own tab** under **Settings → Appearance**.
- It isn't available on phones, or on the server's own screen.

</details>

<details>
<summary>All keys in All windows and the window switcher</summary>

| In All windows | |
|---|---|
| Arrow keys, then Enter | go to a window |
| Middle-click | close a window |
| Right-click | open a window's menu |
| Escape | clear the search, and then close |

| In the switcher, while you hold Alt | |
|---|---|
| Tab | next window |
| Shift+Tab | previous window |
| Q | close the selected window |
| Escape | cancel |

</details>

<details>
<summary>A window looks or behaves differently from the others</summary>

- **It has no WebDE title bar:** some apps draw their own. It works the same way.
- **It doesn't come to the front by itself:** a window in the background can't do that by going full
  screen. Click it in the bar.
- **It looks soft in its own tab:** some older apps (X11) can only follow the desktop's scale.
- **It shook:** that's the app's bell, as in a terminal.

</details>

For developers: [windows in detail](../../docs/guide/windows.md).
