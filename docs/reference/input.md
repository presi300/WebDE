# Input and clipboard

How the browser's keyboard, mouse, touch, pens and clipboard reach apps, with drag and drop, input
methods and pointer lock. Controllers have [a page of their own](../guide/controllers.md).

## Keyboard layout

Keys are sent as physical key codes and translated by the host's keymap, so set the layout of the
browser's machine (Settings → Displays & input → Keyboard layout for apps, or `--xkb-layout de`,
`--xkb-variant`, `--xkb-options`). Xwayland uses the same keymap.

## Input methods

This is for input methods (IME; the protocol is `text-input-v3`). When the focused app takes text
input, the browser's input method (CJK, emoji pickers, phone keyboards) composes in the hidden
textarea, which is moved to the app's caret so candidate windows appear in the right place; preedit
and committed text go to the app. GTK and Qt use it by default; Chromium needs
`--enable-wayland-ime --wayland-text-input-version=3`. X11 apps only get keys.

If the app says what text is around its caret, the textarea holds it (up to 200 characters on
either side; never a password's). So the input method can go by it, correct a word that's there, or
compose it anew. The page compares what the input method made of the text with what it was
(`textEdit.ts`) and sends the difference: text, and how much it replaces on either side of the
caret (`delete_surrounding_text`). Backspace stays a key.

## Mouse buttons

Left, middle, right and the two side buttons (back and forward, sent as `BTN_SIDE`/`BTN_EXTRA`, X
buttons 8 and 9), also pressed together (holding one while clicking another), all reach apps. The
browser doesn't go back or forward a page on the side ones.

## Touch

Touches on a window are sent as `wl_touch` (multi-touch), not emulated mouse. See also
[Touch screens](../guide/desktop.md#touch-screens).

## Touchpad pinch

Two fingers pinching over a window reach its app as a pinch (`pointer-gestures`), so it zooms;
Safari also says how far they turn. Browsers don't report other gestures (swipes with three fingers,
resting fingers).

## Pens

In the code: `src/input/pen.rs`; the protocol: `tablet-v2`.

An app that knows pens gets the pen's pressure, tilt, turn, side buttons and eraser, and every
movement the browser saw between frames. Any other app gets a mouse: the tip is the left button, the
side button the right. When an app starts a drag and drop with its pen, the pen leaves it and is a
mouse until it's lifted (smithay only takes drags from a mouse or a finger). Not done: the buttons
and dials on a drawing tablet itself (browsers don't report them).

## Pointer lock

When an app (typically a game) locks the pointer, the page requests the browser's Pointer Lock and
sends raw movement as relative-pointer events (unaccelerated where the browser supports it).
Browsers only grant this right after a click or a key press, always release it on Esc, and may show
a banner. Only
the window in front can hold the mouse: it's let go when another window comes forward or the shell
opens something (all windows, the launcher, a dialog). When refused or released, the lock is paused
until the next click or key press in the window (Esc and modifiers don't count; Chromium refuses for
about a second after Esc). Confinement isn't enforced (the browser can't confine the real
cursor).

## Clipboard

The clipboard is bridged to the browser in both directions: text, plain and formatted (HTML), and PNG
images. Files cross from the browser to apps:

- *App → browser*: when an app copies, the host reads the data and the page writes it to the system
  clipboard. If the browser refuses (no recent user gesture), it retries on the next click or key
  press.
- *Browser → app*: while an app window is focused, keyboard focus sits on a hidden textarea, so
  paste shortcuts (Ctrl+V, Ctrl+Shift+V, Shift+Insert) produce a real browser `paste` event. Its
  contents are sent to the host first, then the key is forwarded, so the app pastes the browser's
  clipboard.
- *Files, browser → app*: files copied in the device's file manager and pasted into an app are
  uploaded, saved in the drop folder as [dropped ones](#drag-and-drop) are, and put on the clipboard as
  a file manager puts them (a single PNG as a picture too). The paste keys reach the app once all of
  it is there; if another window has the keyboard by then, the page says the files can be pasted.
- *Files, app → browser*: a page can't put files on the browser's clipboard, so it says that they're
  copied, with a button to [download](../guide/other-devices.md#files-between-the-device-and-apps)
  them. The session writes down what may be downloaded, under a random name that only the page is
  told; it works once, within ten minutes, for a logged-in device.
- Pastes the browser can't see (an app's "Paste" menu item) use whatever the host clipboard holds.
  **Paste to apps** in the quick settings (or **Send the clipboard to apps** in the status menu)
  pulls the browser clipboard in on demand; once clipboard permission is granted it also syncs
  whenever the tab regains focus.
- Text both sides already agree on isn't sent back, so copy-paste within one app keeps its rich
  formats.

## Drag and drop

- Between Wayland apps, with the drag icon shown next to the pointer; with a mouse, a finger or a pen.
- From the browser's machine: files from its file manager (and text or links from other pages) can
  be dropped onto an app. On drop the files are uploaded and saved on the host in the drop
  folder (`--drop-dir`, default `~/Downloads/WebDE`, never overwriting), and the app gets their
  paths as `text/uri-list`, like a drop from a local file manager. Folders can't be dropped.
- Between X11 apps and Wayland ones, both ways, and from the browser's machine onto X11 apps. Smithay
  0.7 can't, so WebDE takes the other side's part in X11's own protocol for it (XDND), as an X11 client
  (`src/wayland/xdnd.rs`): over anything that isn't an X11 window, an X11 app's drag finds an invisible
  window of WebDE's, and an X11 app under a Wayland app's drag is told of it by WebDE. When a Wayland app's
  drag is dropped on an X11 app, its end is kept back until that app has the data, or for 5 seconds.
- To the browser's machine: while an app drags files, the page shows a place to drop them that
  downloads them (as with copied ones). For the app it's a drag dropped on nothing.

What doesn't work: [Known limitations](../guide/limitations.md#clipboard-drag-and-drop).
