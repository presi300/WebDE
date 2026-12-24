# Windows

Moving, resizing and snapping windows, a window in its own browser tab, virtual desktops, the window
switcher and All windows.

## Moving and resizing

- Drag by the title bar, or anywhere with **Alt+drag**; a drag only starts once the pointer moves.
- Resize from the edges, or anywhere with **Alt+right-drag** (the nearest edge or corner moves; the
  browser's context menu and Alt menu bar stay out of it).
- Double-clicking a title bar (WebDE's or an app's own) maximizes and restores. Appearance can make
  it minimize, or do nothing.
- Right-clicking a title bar gives the window's menu.

## Full screen

Apps can ask for it (F11, a game), and the window menu has it. It hides the bars, which slide in at
the screen edge, and makes the browser full screen too if it allows. (While you
[share the WebDE tab](meetings.md#share-your-screen), press F11 for that.) A window in the background
that asks for it stays there: a game left with Alt+Tab doesn't come back by itself.

### Game settings

**Super+G** opens a panel over a full-screen window, such as a game, which keeps running. **Game
settings…** in the window's menu does too, and so do **Game settings** in the small bar of a window's
[own tab](#a-window-in-its-own-browser-tab) and the controller button on a phone. Super+G again, Escape
or a click on the game closes it.

- **Statistics:** frame rate, latency, what's received, and how it's sent. *Keep statistics on screen*
  leaves them in a corner while you play.
- **Widgets:** the [desktop's](desktop.md#desktop-icons-and-widgets), anywhere over the game. They
  show with the panel; *Keep on screen while playing*, in a widget's settings, leaves it there, with
  clicks going through to the game. A phone has no widgets here.
- **Streaming settings of games' own:** quality, frame rate, resolution, codec and bandwidth limit, for
  games, videos and full-screen windows in this browser
  ([what they do](../reference/streaming.md#games-videos-and-full-screen)).

## Snapping

Drag a window by its title bar to a side of the screen for that half, near a corner for that
quarter, or to the top to maximize it; an outline shows where it will go before you let go. Dragged
away, it gets its own size back.

It's also in the window menu (Left half, Right half) and on **Super+Left**, **Super+Right** and
**Super+Up** (maximize) where those keys reach the page. Appearance → Snap windows to the screen's
edges turns it off. Snapped windows are told so (xdg-shell's tiled states, so apps that draw their
own frame square their corners).

## Places are kept

The session keeps each window's place, size before maximizing or snapping, stacking, and whether
it's minimized, maximized, snapped or full screen. A tab that reconnects (or another device) shows
the windows as they were, kept within its own screen.

## Title bars

The buttons are on the left by default, as traffic lights (close, maximize, minimize; their symbols
show on hover, and they're grey on windows in the back), with the app's icon on the right. On the
right they're minimize, maximize, close, with the icon on the left. Set in Appearance → Window
buttons. Pressing one leaves the keyboard with the app. Title bars take a tint of the accent colour,
the focused window's more.

Apps that draw their own title bar keep it: see
[Decorations](../reference/protocols.md#decorations).

## A window in its own browser tab

**Open in its own tab** in an app window's menu gives the window a browser tab of its own. It's also
offered when an app goes full screen, unless Appearance → Offer full-screen apps their own tab is
off.

**In the tab:**

- The window fills the tab, at the tab's size and scale, with no bar or frame. Its menus and dialogs
  go along, and so do the keyboard, mouse capture and controllers while you're there.
- Apps see the tab as a second monitor. One that asked to be full screen is told it is; others are
  told they're maximized.
- A small bar shows at first, and when the pointer reaches the middle of the top edge: **Full
  screen** (browsers need a click for it) and **Return to the desktop**.
- Shell shortcuts don't work there: every key is the app's.

**Going back:** **Return to the desktop**, or closing the tab, returns the window to its place. A reload
keeps it in its tab.

**On the desktop,** the app's icon in the bar has a mark, its preview says **In its own tab**, and
clicking either goes to the tab. Sound plays in the desktop's tab, or in the window's own while no
desktop is open.

If the app replaces its window (games do, going full screen), the new one takes the tab.

**Limits:** not in the kiosk, which has no tabs, nor in mobile sessions. X11 apps share one scale,
the desktop's, so they can look soft in a tab with another.

## Desktops

Virtual desktops, up to 20 in each session (sessions stay separate from them). Each window is on one
desktop, or on every desktop.

- New windows open on the desktop you're on, dialogs on their parent's.
- Going to another desktop hides the rest (their apps are told nobody sees them, as for a minimized
  window). The task bar, the window switcher and All windows show the windows of the desktop you're
  on; bringing forward a window on another desktop (from a notification, say) goes there.
- Add desktops in [All windows](#all-windows). The **Desktops** bar widget (in the default bar;
  hidden while there's only one) shows a button per desktop; right-click one to remove it or add
  another. **Ctrl+Super+Left** and **Ctrl+Super+Right** go to the one on either side.
- The window menu's **Move to desktop** moves a window (and its dialogs) to one, to every desktop,
  or to a new one.
- Removing a desktop moves its windows to the one before it (the first's to the next).

The session keeps the desktops, the one you're on, and each window's.

## Window switcher

**Alt+`** or **Alt+Tab** (see [Keyboard shortcuts](shortcuts.md)) shows the session's windows, most
recent first, minimized ones too (dimmed, marked "Minimized"), with the window before the one in
front picked.

| Key | What it does |
|---|---|
| Tab, or the shortcut again | the next window |
| Shift+Tab | the one before |
| letting go of Alt | switches, bringing a minimized window back |
| Q | closes the picked window |
| Esc | closes the switcher |

Pressed and let go at once, it switches without showing anything. Many windows make the cards
smaller, in up to four rows, then the list scrolls. On phones the shortcut opens the app switcher.

## All windows

The overview: **Super+W**, **Show all windows** in the desktop's menu, or the **All windows** bar
widget. It shows every window of the session side by side over the dimmed desktop, each as large as
fits and never larger than it is, minimized ones dimmed. Typing finds windows by title or app; the
arrows pick one and Enter brings it forward, as does a click; middle-click closes one, right-click
gives its menu. Escape clears the search, then closes; so does a click on the empty space. (A phone
shows its switcher.)

Along the top are the session's desktops, each with a small picture of its windows: click one to go
there, drag a window onto one to move it, × removes one, + adds one.

## Icons, dialogs and pop-ups

- **Icons** in the taskbar and title bars come from the apps' `.desktop` files, or from the app
  itself (`xdg-toplevel-icon`, by name or 128 px pixels).
- **Dialogs** are centred on their parent, stay above it and are hidden from the taskbar; a modal
  dialog blocks its parent. An app's window can be another app's dialog (`xdg-foreign`: a portal's
  prompt, for the window that asked).
- **Pulled-out tabs:** a browser tab or dock pulled out of its window becomes a window under the
  pointer, which snaps where it's let go (`xdg-toplevel-drag`).
- **The system bell** shakes the window.
- **Pop-ups** (menus, tooltips) are slid or flipped by the app's positioner rules to stay on screen
  (the browser reports window positions to the session for this).
