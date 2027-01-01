# The desktop: bars, launcher, settings

This page covers WebDE's own desktop: Settings, the bars and their widgets, the app menu, quick
settings, notifications, the system monitor and the appearance. See also [Windows](windows.md),
[Keyboard shortcuts](shortcuts.md) and [Screenshots](screenshots.md).

You can customize all of it in Settings, or by right-clicking the bars, the desktop, icons and title
bars. The layout and appearance are stored on the server, so they're the same in every browser. If WebDE
is open in several, a change shows in the others after a few seconds.
They're in `shell.json`, next to `config.toml`. The file only contains what differs from the
defaults, which are either built in or set by the system (`[shell]`).

## Welcome tour

The first time you open the desktop, a short tour shows where things are. It opens once on the
desktop and once on a phone, not on every device you add. If you skip it, it doesn't open again. To
see it again, go to Settings → About and choose **Start the tour**.

To turn it off for new users, set it as seen in the system's defaults:

```toml
[shell.tour]
desktop = true
phone = true
```

## Settings

Settings opens in a window. When you open a section, its groups appear below it as links, and a note
at the top says where its settings apply. Settings that you rarely need are folded at the end of
their group.

To find a setting, use the search field above the sections, or press Ctrl+F. It searches names,
descriptions, choices and related words in all sections. You can change the settings directly in the
results. Press Enter to show the first result in its section, or Escape to clear the search.

In the results, a badge shows where a setting applies:

| Badge | Where the setting applies |
|---|---|
| **This browser** | Only in this browser. |
| **This session** | Only in the current session. |
| **Server** | On the server (`config.toml`). When you change one, a bar with a **Save** button appears. |
| **Kiosk** | Only in the [kiosk](install.md#the-kiosk-webde-on-the-servers-own-screen). |
| None | In every browser (`shell.json`). |

### Streaming, Sessions and System

- **Streaming** settings apply to each browser separately. See
  [Streaming](../reference/streaming.md).
- **Sessions** lists your [sessions](sessions.md), where you can start, rename and end them.
- **System** contains the server's settings and **Restart WebDE**, which starts the currently
  installed version while your sessions keep running.

Settings that are kept on the server show whether their value is a system default, was set on the
command line, or is fixed by the system. **Reset** returns a setting to the system's default.

Whether [password prompts](../reference/polkit.md) appear in WebDE is shown under Devices & login.

## Bars

You can place bars at any edge of the screen, and use several. Each bar has its own size and
widgets, in any order:

- the app menu, the taskbar, pinned apps and a run box;
- quick settings, sound, status, the tray, the clock (with a calendar and notifications) and
  sessions;
- now playing, desktops, all windows, screenshot, clipboard and settings;
- the on-screen keyboard, which only appears on touch screens;
- spacers and separators.

The default bar contains the app menu, the taskbar, now playing, desktops, the tray, screenshot, the
on-screen keyboard, quick settings, sessions and the clock.

Maximized windows fill the space between the bars. Apps see this space as the size of the screen.

## App menu

Press **Super** or **Alt+F1** to open and close the app menu, if your browser and operating system
pass these keys to WebDE (see [Keyboard shortcuts](shortcuts.md)).

The menu lists the installed apps by category: Internet, Games, Sound & video, Graphics, Office,
Development, Education & science, Accessories, System, Settings and Other. Each app is in one
category, chosen from those in its `.desktop` file. Above all apps, **Frequent** shows the apps
you've started most often and most recently from this menu, in this browser.

The search finds apps by name, `GenericName`, `Keywords`, description and command. It also finds
WebDE's own windows, such as Settings and the system monitor. You can always run what you typed as a
command. If [the chat](assistants.md#chat-with-one-in-webde) is set up, you can also send it to the
assistant. This is the first result if your text reads like a sentence, such as "put some music on".

| Key | What it does |
|---|---|
| Any text | Searches |
| Arrows, Page Up, Page Down, Home, End | Move through the frequent apps and the list |
| Enter | Starts the selected app |
| Shift+F10, Menu | Opens the app's menu, with its own actions (such as "New private window"), and options to pin it or add it to the desktop |
| Tab | Goes to the categories, where the arrows select one |
| Escape | Clears the search, and then closes the menu |

## Taskbar

The taskbar shows one icon for each pinned or running app, with a mark for each open window. If an
app has more than three, it shows the number instead. An app with a window [in its own browser
tab](windows.md#a-window-in-its-own-browser-tab) has a special mark.

- **Point at an icon** to see the app's windows. Each has a picture, its title and a close button.
- **Click** to start the app or bring its window to the front. If the window is already in front,
  it's minimized. If there are several windows, you can choose one.
- **Middle-click** to open another window.
- **Right-click** for the app's own actions, to pin or unpin it, to open a new window, and for the
  window's menu. If there are several windows, you can close them all.

To show a button for each window instead, turn on **Separate windows** in the widget's options.
**Show window titles** then controls whether the buttons have titles.

The taskbar includes your pinned apps, so a Pinned apps widget on the same bar is hidden while the
taskbar shows icons.

## Quick settings

In the default bar, the quick settings show the connection indicator and the speaker. Symbols appear
when a microphone or camera is on, and when Do not disturb is on. Scroll on the widget to change the
volume, or click it to open a panel with:

- the connection and its statistics;
- **Send clipboard to apps**, the system monitor, Settings and, if WebDE is the login's desktop,
  **Log out**;
- tiles for this browser's sound, the microphone, **Do not disturb** and full screen. On touch
  screens, there's one for the on-screen keyboard;
- the volume of the session;
- this browser's **Streaming quality** (Auto, Best, High, Balanced or Saver). **More settings**
  opens the rest;
- the volume mixer, the running apps and the sessions, which open within the panel.

## Status

This widget shows the connection indicator. With **Show statistics**, it also shows the frame rate
and bandwidth. Click it for details about the connection and the stream, and for **Send clipboard to
apps**, the streaming settings, the system monitor and Settings.

The quick settings include all of this, so the default bar doesn't have a separate Status widget.

## Tray and running apps

The tray shows the status icons of apps that support StatusNotifierItem, such as Qt, KDE and
Electron apps, Steam and Ayatana indicators. Click an icon to activate it, middle-click for its
secondary action, scroll on it, or right-click for the app's menu.

Next to the icons, **Running apps** lists all apps in the session with their processes and memory,
including those that run in the background without a window. You can show, close, end or force quit
them.

## Media

When an app plays music or video, the bar shows it with buttons to play, pause and skip. Click it
for the cover art, the progress, and all players. This works with apps that support MPRIS, such as
music and video players, browsers and Spotify.

WebDE also passes this information to your browser. You can therefore control the session's players
with the media controls of your own device, such as its media keys, the lock screen or a phone's
notifications. Media keys that you press in the page go to the current player.

## Sound widget and mixer

The sound controls are the same in the bar, the quick settings and Settings → Sound:

- **Devices:** where the sound plays, and which microphone and camera apps use. Choose **This
  device**, [another device](meetings.md) that's shared, or **Off**. Browsers only play sound after
  you click in the page.
- **Volume:** for the session, and separately for each app that's playing. You can also mute them.
- **Microphone:** its level, and the apps that are using it.

Scroll on the speaker to change the volume, and middle-click it to mute the sound. Next to it,
**Microphone on** tells you that apps can hear a microphone, and **Camera on** that an app is using
the camera.

The volumes belong to the session, so every connected device plays the same mix. Each browser has
its own choice of speakers and microphone, and its own echo cancellation, noise suppression and
automatic gain.

For how the sound reaches the browser, see [Sound](../reference/sound.md).

## Notifications

Notifications from apps appear at the top right, with their actions. If the WebDE tab is in the
background, they also appear as browser notifications, provided that you allowed these.

After 6 seconds, a notification moves to the clock's menu, next to the calendar. It stays there
until you dismiss it or its app closes it. If the app set its own time, the notification closes
after that time instead. A dot on the clock shows that there are notifications. On a phone, they're
under Notifications in the quick settings.

The session keeps up to 50 notifications, so they're still there after you reload the page or switch
to another device.

**Do not disturb**, in the same menu, applies to this browser. While it's on, only critical
notifications appear on the screen. The others go directly to the list.

## Menus, dialogs and messages

You can use menus with the keyboard: the arrows, Enter and Escape. Right and Left open and close
submenus.

Escape closes one thing at a time, starting with the innermost: it clears a search first, then
closes a dialog, and then the menu or panel below it.

Short messages from WebDE appear at the bottom of the screen, and you can dismiss them.

## When a session ends

If a session ends, the desktop says why. If it crashed, you see the reason and a link to the crash
report. If the session was saved, you can choose **Restore** to start it again [with its apps and
windows](sessions.md#windows-come-back-after-a-crash-or-a-shutdown).

## System monitor

The system monitor is in the app menu, the quick settings and the status menu. Its layout is similar
to the Task Manager in Windows.

### Processes

This page shows all apps and processes in one table, with their processor, memory and disk use.
They're grouped into apps with windows, background processes and WebDE's own processes. Turn on
**Other users** to include those of other users. You can sort by any column, and search by name,
command line or process ID. Expand an app to see its processes.

- **End task** closes an app's windows or ends a process. You can also press Delete, or right-click.
- **Force quit** (Shift+Delete) stops it immediately. Unsaved work is lost.

You can only end processes of the user that WebDE runs as. You can't end WebDE itself or a session's
compositor. End the session instead.

### Performance

This page shows the processor (including each core), memory, disks, network, GPU and WebDE's
streaming, each with a graph of the last minute. For disks, you see their activity, how much is read
and written, and their file systems. Select one to see a larger graph and more details.

### Sessions

This page shows each session's status, processor and memory use, and the data it exchanges with
browsers. Select a session to see a graph and its apps, which you can end individually. You can also
choose **Open in this tab** or **End session**.

## Desktop icons and widgets

To add an app to the desktop, right-click it in the app menu and choose **Add to the desktop**. To
add a shortcut to any command, right-click the desktop and choose **Add a shortcut…**. Drag icons to
arrange them.

To add a widget, right-click the desktop and choose **Add widgets…**, or go to Settings → Desktop &
bars. Each widget is shown in all its sizes:

| Widget | What it shows |
|---|---|
| Clock | The time, as a digital or analog clock, or the time in other places. |
| Weather | The current weather, the next hours and the next days. |
| System | Processor, memory, disk and network. The large size also shows the apps that use the most. |
| Calendar | The month, or today's date. |
| Now playing | What's playing, with controls. |
| Timer | A countdown. It notifies you at the end, even if you can't see it. |
| Storage | How full each drive is. |
| Note | Text or a checklist, in four colours. |
| Stream monitor | The session's frame rate, bandwidth and latency. |
| Assistant | A field to ask [the assistant](assistants.md#chat-with-one-in-webde). The large size also shows the answer. Only available if the chat is set up. |

Drag a widget to move it. When you point at a widget, buttons appear to move it (with the arrow
keys), change its settings and remove it. Widgets are the same in every browser. You can also place
them [over games](windows.md#game-settings).

The **Weather** widget doesn't contact any service until you choose a place. Your browser then gets
the weather from [Open-Meteo](https://open-meteo.com), which receives the place, accurate to about a
kilometre, and your browser's IP address. While you search for a place, it also receives what you
type.

## Appearance

### Colour schemes

You can choose WebDE's own dark and light schemes, Nord, Gruvbox dark or Catppuccin Latte. If the
system provides a scheme, such as [Stylix](nixos.md#stylix), it's listed too. To add your own,
choose **Add a scheme…** and open a [base16](https://github.com/tinted-theming/schemes) file or
paste its text.

Each scheme has its own accent colour. You can choose another one under **Accent colour**. Where a
scheme's text would be hard to read, WebDE makes it lighter or darker.

Apps follow the choice of dark or light and the accent colour, through the [Settings
portal](../reference/dbus.md#settings). Two more settings, both off by default, apply the whole
scheme to apps.

**Apply the colour scheme to terminals** changes the colours of terminals, including open ones,
immediately. It doesn't modify the terminal app's own settings, and the terminals return to their
own colours when you turn it off. Terminals in a sandbox, such as Flatpaks, keep their own colours.

**Apply the colour scheme to GTK and KDE apps** takes effect the next time an app opens:

- **GTK** only reads colours from your personal settings. WebDE therefore adds `webde.css` to
  `~/.config/gtk-3.0` and `~/.config/gtk-4.0`, and a line that includes it at the start of `gtk.css`
  there. Both are removed when you turn the setting off. GTK apps also use these colours in your
  other desktops. If `gtk.css` is a link or can't be written, as with Stylix or Home Manager, WebDE
  doesn't change it, and Settings tells you.
- **GTK 3** apps need the [adw-gtk3](https://github.com/lassekongo83/adw-gtk3) theme, because GTK's
  older theme has fixed colours. Libadwaita apps work without it.
- **Flatpaks** need access to the files: `flatpak override --user --filesystem=xdg-config/gtk-4.0:ro
  --filesystem=xdg-config/gtk-3.0:ro`.
- **KDE** apps only use the colours inside WebDE. Other Qt apps only follow dark or light.

### Wallpaper

Choose a wallpaper from the saved ones, which are the same in every browser. To remove one, click ✕
on it or press Delete. To add more:

- **Add from the server…** shows the pictures installed on the server and the built-in ones that you
  removed. Installed pictures come from the `backgrounds` and `wallpapers` folders in the data
  directories, such as `/usr/share/backgrounds` and `~/.local/share/backgrounds`. Choose **Browse
  files…** for any other picture, or to upload one from this device. Each browser receives the
  picture scaled to its screen. JPEG XL pictures require an FFmpeg that supports them.
- **Add a link or colour…** accepts the address of a picture, a colour, or any CSS background.
- **Add a shader…** adds an animated wallpaper [of your own](#shaders-of-your-own).

### Animated wallpapers

Tides, Northern lights and your own shaders are animated. Your browser draws them, so nothing is
streamed. They move in the [screensaver](#screensaver), on the [login screen](#login-screen) and
while you choose a session, and stay still while you work.

These settings appear when you use an animated wallpaper:

- **Animate the wallpaper** applies to this browser. **Automatic** keeps the wallpaper still if the
  device is too slow, **On** always animates it, and **Off** never does. Both Automatic and On
  reduce the resolution if necessary.
- **Animation speed** is saved for each wallpaper, on all your devices. It ranges from a tenth of
  the original speed to twice that. The wallpaper moves for a few seconds to show the result.
  Shaders that continue from their previous frame can look choppy at very low speeds.
- **Performance on this device** tests the current wallpaper.

Wallpapers also stay still if your system asks for reduced motion. In a browser without WebGL, a
plain picture is shown instead.

### Effects

- **Translucent panels** applies to this browser. **Automatic** switches to solid panels, and tells
  you, if the browser falls below 25 frames a second for several seconds while something moves. To
  try them again, choose **Try again** in Settings. On a slow device, set this to **Off** first:
  without a graphics card, blurring the background is most of the work of drawing the desktop.
- **Animations** applies to windows, menus, dialogs and mobile sessions. They're always off if your
  system asks for reduced motion.

### Windows

You can change the rounding of window corners, the style and placement of the window buttons, the
alignment of the title, and what double-clicking a title bar does. See [Title
bars](windows.md#title-bars).

### Apps

- **Icon theme** is used in apps, and for their icons in the bars and menus. You can choose any
  theme installed on the server. GTK 4 apps change immediately. KDE apps change the next time they
  open, unless their own `kdeglobals` sets a theme. GTK 3 apps keep the theme from their own
  settings.
- **App font** sets the font and size for GTK 4 apps, and applies immediately. You can choose any
  font installed on the server.

### Other settings

- **Clock:** 12-hour or 24-hour time.
- **[Screensaver](#screensaver):** when it starts, and whether it shows the time.
- **[Login screen](#login-screen):** its wallpaper, the time and the greeting.

## Shaders of your own

Animated wallpapers can be shaders in GLSL, the language used by
[shadertoy.com](https://www.shadertoy.com) and [The Book of Shaders](https://thebookofshaders.com).
To add one, go to Settings → Appearance → Wallpaper and choose **Add a shader…**. Then paste the
code or open its files.

WebDE checks the shader as you type. If there's a mistake, you see the line it's on. Otherwise, you
see the animation and how demanding it is for this device. The editor is a normal window, so you can
keep a browser next to it to copy code. If you close it with unsaved changes, it asks first. To edit
a shader later, click the pencil on its wallpaper or press F2.

- **Supported shaders** have one of the following:
  - a `mainImage` function, as on shadertoy.com, with `iTime`, `iResolution`, `iTimeDelta`,
    `iFrameRate`, `iFrame` and `iDate`;
  - a `main` function, with the uniforms of The Book of Shaders (`u_time`, `u_resolution`) or GLSL
    Sandbox (`time`, `resolution`).
- **Not supported:** shaders that produce sound are rejected. Sound, video, camera and keyboard
  inputs aren't available, and the mouse position is always 0.
- **Browser:** WebGL 2 is required.
- **Still picture:** choose whether the animation stops where it is or at a certain moment. When it
  stops, it slows down and fades to that picture.
- **Files:** shaders are stored in `~/.local/share/webde/shaders/`, each as a `.glsl` or `.frag`
  file, or as a folder if it has several files. You can edit them there, and then reload the page.
  You can also copy shaders into this folder and add them with **Add from the server…**. Removing a
  wallpaper keeps its files.

### Shaders in several files

A shader can include another file with `#include "noise.glsl"`. WebDE looks for it next to the file
that includes it, next to the shader, and in the shaders folder itself. You can therefore put a
library such as [LYGIA](https://lygia.xyz) in the shaders folder once and use it in all shaders.

**Open files…** opens all of a shader's files together.

### Pictures and passes

If a shader reads `iChannel0` to `iChannel3`, choose what each of them is under **Inputs**:

- a picture from this device;
- another pass, which is a shader whose picture this one reads. On shadertoy.com, these are called
  buffers;
- the shader's own previous frame.

WebDE saves your choices in the code, in the format of VS Code's Shader Toy extension:

```glsl
#iChannel0 "noise.png"
#iChannel0::WrapMode "Clamp"     // or Repeat (a picture's default), Mirror
#iChannel0::MagFilter "Nearest"  // or Linear (the default)
#iChannel1 "bufferA.glsl"
#iChannel2 "self"
```

To use a shader from shadertoy.com:

1. Save each of its tabs as a file: `Image.glsl`, `Buffer A.glsl`, `Common.glsl` and so on. Also
   save the pictures it uses, because WebDE doesn't load pictures from other sites.
2. Open all the files together.
3. For each file, choose the same inputs as on shadertoy.com.

The resolution of passes is limited to slightly more than 1080p.

A shader that reads its own previous frame, such as smoke or water, can't jump to a certain moment.
It has to run from its beginning, for up to 15 seconds. After you reload the page, it shows its 24th
second as the still picture, unless you chose another moment.

### Heavy shaders and licences

- **Demanding shaders:** a shader can't read your data or use the network, but it can keep the
  graphics card busy. Each browser therefore tests a shader with small pictures first. It draws slow
  shaders at a lower resolution, and doesn't animate those that are far too slow.
- **Shaders that crash the browser's graphics:** the browser shows a plain picture from then on. To
  try the shader again, choose **Test again** next to **Performance on this device**.
- **Licences:** code from shadertoy.com remains under its author's licence. The default one doesn't
  allow commercial use.

## Screensaver

When you haven't used WebDE for five minutes, the desktop fades out and leaves the wallpaper and the
time. An animated wallpaper starts to move. To change the time or turn the screensaver off, go to
Settings → Appearance → Screensaver.

Press a key, or use the mouse, a touch screen or a controller, to return to the desktop immediately.
Apps don't receive this input. An animated wallpaper slows to a stop in the background.

The screensaver doesn't start:

- while an app keeps the screen on, for example during a video;
- while an app records sound or uses the camera, for example during a call;
- while an app is full screen, such as a game;
- while you use WebDE in another tab of the same browser.

While it's on, windows aren't streamed, but sound continues. The screensaver doesn't lock WebDE. To
set when devices lock, see [Logging in](logging-in.md#the-password).

## Login screen

A paired device that's [locked](logging-in.md#the-password) shows the login screen, with a
wallpaper, the time, a greeting and a field for the password. You can change these for all devices,
and preview the result, under Settings → Appearance → Login screen. After you unlock the device, the
desktop appears without reloading the page.

While a device is locked, the server only sends it what this screen needs: its settings and its
picture or shader. Devices that aren't paired don't receive any of this, and show the plain pairing
screen.

## Fonts and cursors

Under Settings → Fonts & cursors, you can change:

- the size and font of WebDE's own text;
- the cursor theme and size, for WebDE and for apps. New apps receive them through `XCURSOR_THEME`
  and `XCURSOR_SIZE`, and through the Settings portal.

## Touch screens

You can tap, drag and scroll in apps with your fingers. Apps receive this as input from a touch
screen, and X11 apps receive it through Xwayland. You can also move windows by their title bars, and
resize them by their edges, which are larger for touch.

The on-screen keyboard opens when you select a text field, in apps that support this (text-input).
It doesn't open each time you tap. You can also open it with the keyboard widget. Other apps, such
as X11 apps and most terminals, receive your text as key presses in the session's keyboard layout.
Words that the phone's keyboard is still completing are typed as they change.

On a phone, you can use a [mobile session](sessions.md#mobile-sessions).
