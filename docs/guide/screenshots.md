# Screenshots

This page covers taking a picture of an area, a window or the whole screen, what each option can
capture on different devices, and the editor.

## Taking one

To choose what to capture, do one of the following:

- Press **Print Screen**.
- Click **Screenshot** in the bar or in the app menu.
- Right-click the desktop and choose **Take a screenshot…**.

Then select an area, a window or the whole screen. You can set a delay, for example to open a menu
first.

To capture one window immediately, press **Alt+Print Screen** or choose **Take a screenshot** in the
window's menu.

Many systems reserve Print Screen for themselves. In that case, use one of the other ways, or choose
different keys under Settings → Keyboard shortcuts.

## What's captured

| | The kiosk | Other browsers | Phones |
|---|---|---|---|
| Window | The whole window, even if it's covered | The whole window, even if it's covered | The current app, immediately |
| Area | The actual screen | The wallpaper, widgets and windows, without bars and menus | Not available |
| Whole screen | The actual screen | The browser tab, after the browser asks for permission to share it | Not available |

A web page can't take a picture of itself, so outside the kiosk WebDE redraws the desktop for the
screenshot. App windows are exact. WebDE's own windows, such as Settings, are close but have no
gradients. A wallpaper from another website only appears if that website allows it.

## The editor

The screenshot opens in an editor, where you can crop it, draw, highlight, and add arrows, boxes and
text. **Hide** covers a part with solid black. Unlike blurred text, it can't be recovered. Use
**Select** to move a mark, change its colour or thickness, or delete it.

| To | Choose | Keys |
|---|---|---|
| Copy the picture to the clipboard of your browser and of the session's apps | **Copy** | Ctrl+C |
| Save it on the server, in the folder set as `session.screenshot_dir` | **Save to Pictures** | Ctrl+S |
| Save it on this device | **Download** | |
| Undo or redo | | Ctrl+Z, Ctrl+Shift+Z |
| Delete the selected mark | | Delete |

Pictures larger than 15 MB are only copied to the browser's clipboard. If you close the editor
without copying, saving or downloading the picture, it's discarded.
