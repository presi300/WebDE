# Windows

This page covers moving, resizing and snapping windows, full screen and game settings, windows in
their own browser tab, virtual desktops, the window switcher and All windows.

## Moving and resizing

- **Move** a window by dragging its title bar, or hold **Alt** and drag anywhere in it.
- **Resize** a window by dragging its edges, or hold **Alt** and drag anywhere in it with the right
  button. The nearest edge or corner moves.
- **Maximize or restore** a window by double-clicking its title bar, whether it's WebDE's or the
  app's own. Under Settings → Appearance, you can choose to minimize the window instead, or do
  nothing.
- **Open the window's menu** by right-clicking its title bar.

## Full screen

Apps can switch to full screen themselves, for example when you press F11 or start a game. You can
also choose **Full screen** in the window's menu. The bars are hidden and slide in when you move the
pointer to the edge of the screen. The browser goes full screen too, if it allows this. While you
[share the WebDE tab](meetings.md#share-your-screen), press F11 to do that yourself.

A window in the background can't come to the front by going full screen. For example, a game that
you left with Alt+Tab doesn't return by itself.

### Game settings

Press **Super+G** to open a panel over a full-screen window, such as a game. The game keeps running.
You can also open the panel with:

- **Game settings…** in the window's menu;
- **Game settings** in the small bar of a [window in its own tab](#a-window-in-its-own-browser-tab);
- the controller button on a phone.

To close it, press Super+G again or Escape, or click the game.

- **Statistics** shows the frame rate, the latency, how much data is received and how the picture is
  sent, such as "H.264 (Vulkan)": the codec and the encoder in use. To see them while you play, turn on **Keep statistics on screen**.
- **Widgets** can be placed anywhere over the game. They're the same ones as [on the
  desktop](desktop.md#desktop-icons-and-widgets), and appear together with the panel. To keep one
  visible while you play, turn on **Keep on screen while playing** in its settings. Clicks then go
  through it to the game. Widgets aren't available here on phones.
- **Streaming settings** (quality, frame rate, resolution, codec and bandwidth limit) apply to
  games, videos and full-screen windows in this browser. See [what they
  do](../reference/streaming.md#games-videos-and-full-screen).

## Snapping

Drag a window by its title bar to snap it:

- to a side of the screen, to fill that half;
- near a corner, to fill that quarter;
- to the top, to maximize it.

An outline shows where the window will go before you release it. When you drag it away again, it
returns to its previous size.

You can also use **Left half** and **Right half** in the window's menu, or press **Super+Left**,
**Super+Right** or **Super+Up** (maximize) if your browser passes these keys to WebDE. To turn off
snapping by dragging, use **Snap windows to screen edges** under Settings → Appearance.

Apps are told when their window is snapped (xdg-shell's tiled states), so that those that draw their
own frame can use square corners.

## Places are kept

The session remembers the position of each window, its size before you maximized or snapped it, the
order of the windows, and whether each is minimized, maximized, snapped or full screen. When you
reconnect, or open the session on another device, the windows return to the same places, adjusted to
fit the screen.

## Title bars

By default, the window buttons are on the left, in the order close, maximize, minimize, and the
app's icon is on the right. If you move the buttons to the right, the order is minimize, maximize,
close, and the icon is on the left. Clicking a button doesn't take the keyboard away from the app.

To change this, go to Settings → Appearance → Windows. With **Window button style** set to
**Coloured circles**, the symbols appear when you point at the buttons, and the buttons of windows
in the background are grey.

Title bars are tinted with the accent colour, most strongly for the current window.

Apps that draw their own title bar keep it. See
[Decorations](../reference/protocols.md#decorations).

## A window in its own browser tab

To give a window its own browser tab, choose **Open in its own tab** in its menu. WebDE also offers
this when an app goes full screen. To stop these offers, turn off **Offer full-screen apps their own
tab** under Settings → Appearance.

### In the tab

- The window fills the tab, without a bar or frame, at the tab's size and scale. Its menus and
  dialogs appear there too. While you're in the tab, the keyboard, mouse capture and controllers
  belong to the window.
- Apps see the tab as a second monitor. An app that asked for full screen is told that it's full
  screen. Other apps are told that they're maximized.
- A small bar appears at first, and when you move the pointer to the middle of the top edge. It has
  **Full screen**, which browsers only allow after a click, and **Return to the desktop**.
- WebDE's shortcuts don't work in the tab, because the app receives every key.

### Going back

To return the window to its place on the desktop, choose **Return to the desktop** or close the tab.
Reloading the tab keeps the window there.

### On the desktop

The app's icon in the bar is marked, and its preview says **Open in its own tab**. Click either to
go to the tab. Sound plays in the desktop's tab, or in the window's own tab if no desktop is open.
If the app replaces its window, as games do when they go full screen, the new window takes over the
tab.

### Limits

- The kiosk has no tabs, so this isn't available there. It isn't available in mobile sessions
  either.
- X11 apps all use the desktop's scale, so they can look soft in a tab with a different one.

## Desktops

Each session can have up to 20 virtual desktops. Each window is on one of them, or on all of them.

- **Switch desktops** with the **Desktops** bar widget, or press **Ctrl+Super+Left** and
  **Ctrl+Super+Right**. The widget is in the default bar, and appears when you have more than one
  desktop.
- **Add a desktop** in [All windows](#all-windows), or right-click a desktop in the bar widget. You
  can also remove one there.
- **Move a window** with **Move to desktop** in its menu: to one desktop, to every desktop or to a
  new one. Its dialogs move with it.

New windows open on the current desktop, and dialogs on the desktop of their parent window. The
taskbar, the window switcher and All windows show the windows of the current desktop. If something
brings a window on another desktop to the front, such as a notification, WebDE goes to that desktop.
Apps on hidden desktops are told that they aren't visible, as if they were minimized.

When you remove a desktop, its windows move to the one before it. The windows of the first desktop
move to the next one.

The session remembers the desktops, which one is current, and where each window is.

## Window switcher

Press **Alt+`** or **Alt+Tab** (see [Keyboard shortcuts](shortcuts.md)) to show the session's
windows, with the most recently used first. Minimized windows are included and marked. The window
you used before the current one is selected.

| Key | What it does |
|---|---|
| Tab, or the shortcut again | Selects the next window |
| Shift+Tab | Selects the previous window |
| Releasing Alt | Switches to the selected window, and restores it if it's minimized |
| Q | Closes the selected window |
| Esc | Closes the switcher |

If you press and release the keys quickly, WebDE switches windows without showing the switcher. If
there are many windows, the cards get smaller and use up to four rows. After that, the list scrolls.
On phones, the shortcut opens the app switcher.

## All windows

All windows shows every window on the current desktop side by side. To open it, press **Super+W**,
choose **Show all windows** in the desktop's menu, or use the **All windows** bar widget. Each
window is shown as large as possible, but never larger than it is. Minimized windows are dimmed. On
phones, the app switcher opens instead.

- **Find a window** by typing its title or its app's name.
- **Go to a window** by clicking it, or select it with the arrow keys and press Enter.
- **Close a window** by middle-clicking it.
- **Open a window's menu** by right-clicking it.
- **Close All windows** by clicking an empty area or pressing Escape. If you've typed something,
  Escape clears that first.

The session's desktops are at the top, each with a small picture of its windows. Click one to go
there, or drag a window onto one to move it. Use × to remove a desktop and + to add one.

## Icons, dialogs and pop-ups

- **Icons** in the taskbar and title bars come from the apps' `.desktop` files, or from the app
  itself (`xdg-toplevel-icon`, by name or as a picture at 128 px).
- **Dialogs** are centred on their parent window, stay above it, and don't appear in the taskbar. A
  modal dialog blocks its parent. A dialog can also belong to another app's window (`xdg-foreign`),
  such as a portal's prompt for the app that asked.
- **Detached tabs:** when you drag a browser tab or a dock out of its window, it becomes a window
  under the pointer. It can snap where you release it (`xdg-toplevel-drag`).
- **The system bell** shakes the window.
- **Pop-ups,** such as menus and tooltips, move or flip to stay on the screen, following the app's
  own rules. For this, the browser reports the windows' positions to the session.
