# Screenshots

Taking a picture of an area, a window or the whole screen, what each can capture where, and the
editor.

## Taking one

**Print Screen**, the **Screenshot** bar widget (in the default bar), **Screenshot** in Apps or
**Take a screenshot…** in the desktop's menu. Choose an area, a window or the whole screen, with a
delay to open a menu first. **Alt+Print Screen** and the window menu's **Take a screenshot** capture
that window at once. Many systems keep Print Screen for themselves; then use the others, or set
other keys.

## What's captured

| | The kiosk | Other browsers | Phones |
|---|---|---|---|
| Window | whole, even if covered | whole, even if covered | the app in front, at once |
| Area | the real screen | the desktop: wallpaper, widgets and windows, not bars or menus | no |
| Whole screen | the real screen | the tab, after the browser asks to share it | no |

A page can't photograph itself, so outside the kiosk the desktop is put together again: app windows
are exact; the shell's own (Settings…) are close, without gradients. A wallpaper from another site
shows only if that site allows it.

## The editor

The picture opens in an editor: crop, draw, highlight, arrow, box, text, and Hide, which covers a
part with solid black (blurred text can be worked back; this can't). Select moves a mark, changes
its colour and thickness, or deletes it (**Delete**); undo and redo are **Ctrl+Z** and
**Ctrl+Shift+Z**. **Copy** (**Ctrl+C**) puts it on the clipboard of the browser and of the session's
apps (over 15 MB, only the browser's), **Save to Pictures** (**Ctrl+S**) saves it on the server
(`session.screenshot_dir`), **Download** on this device. Closing the editor discards a picture that
wasn't kept.
