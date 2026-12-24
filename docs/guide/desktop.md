# The desktop: bars, launcher, settings

WebDE's own shell: the bars and their widgets, the app menu, quick settings, notifications, the
system monitor and the look. See also [Windows](windows.md), [Keyboard shortcuts](shortcuts.md) and
[Screenshots](screenshots.md).

Everything is customizable, from Settings or by right-clicking bars, the desktop, icons and title
bars. The layout and appearance are stored on the server (`shell.json` next to `config.toml`,
holding only what differs from the defaults, built-in or the system's `[shell]`), so they follow you
to any browser.

## Settings

A window like any other, with sections for Appearance, Fonts & cursors, Desktop & bars,
Displays & input, Keyboard shortcuts, Sound, Streaming, Apps, Sessions, Assistants, Devices & login,
Remote access, System and About. The open section lists its groups under it, as links to them, and
says at the top where its settings apply. Rarely needed settings are folded away at the end of their
group. The search above the sections (Ctrl+F) looks through every setting by its
name, description, other words for it and its choices, and shows the matches from all sections with
their controls, the words marked; Enter shows the first one in its section, Escape clears the
search. Badges in the results say where a setting is kept: *This browser*, *This session*, *Server* (config.toml, saved with
the Save bar that appears when one changed), *Kiosk*; the rest are the same in every browser (shell.json).

### Streaming, Sessions and System

- **Streaming** is per browser: see [Streaming](../reference/streaming.md).
- **Sessions** lists, starts, renames and ends [sessions](sessions.md).
- **System** has the server's settings. Each shows whether it's a system default, set on the command
  line or set by the system, and Reset goes back to the system's default. It also says whether
  [password prompts](../reference/polkit.md) come to WebDE, and has **Restart WebDE**, which
  restarts the server with the build on disk while sessions keep running.

## Bars

Bars can be on any screen edge (several are fine), each with a chosen size and widgets in any order:
app menu (installed apps from `.desktop` files, search, run a command), the taskbar's windows, pinned apps,
run box, clock with calendar, sessions, sound (with the microphone), status, tray, on-screen
keyboard (touch screens only), now playing (media controls), clipboard sync, settings, spacers and
separators. The default bar has the app menu, the open windows, now playing, tray, keyboard, sound,
status, sessions and clock. Windows are maximized into the space between the bars, which is also the
output size apps see.

## App menu

The launcher. **Super** on its own or **Alt+F1** opens and closes it, where the browser and the
system let those keys through (see [Keyboard shortcuts](shortcuts.md)). It lists the installed apps
by category (Internet, Games, Sound & video, Graphics, Office, Development, Education & science,
Accessories, System, Settings, Other; an app is listed under the first that fits from its `.desktop`
categories), with a **Frequent** row above all apps: those started from it most, and lately (kept in
this browser). The search looks through names, `GenericName`, `Keywords`, descriptions and commands,
marks the words, finds WebDE's own Settings and System monitor too, and always offers to run what
was typed as a command. With [the chat](assistants.md#chat-with-one-in-webde) on, it also offers to ask
the assistant: first if it reads like a sentence ("put some music on"), after the command if not.

Keys: typing searches; the arrows move through the Frequent row and the list (PageUp/PageDown,
Home/End too); Enter starts; Shift+F10 or the Menu key opens an app's menu (its own actions from its
desktop file, such as "New private window"; pin; add to the desktop); Tab goes to the categories
(the arrows pick one, typing searches again); Escape clears the search, then closes.

## Taskbar

The window list: an icon per app, pinned and running together, with a mark for each open window (a
count past three). Hovering over an icon shows the app's windows, each with a still of it, its title
and a close button; clicking starts the app, brings its window forward (or minimizes it, if it's in
front), or with several lists them to choose from. Middle-click opens another window; right-click
offers the app's own actions (from its desktop file), pins or unpins it, opens a new window, and has
the window's menu (or closes all its windows). Its option **Separate windows** shows a button per
window instead (with **Show window titles** on or off). A Pinned apps widget on the same bar hides while
the icons are shown, as they include the pinned apps.

An app with a window [in its own browser tab](windows.md#a-window-in-its-own-browser-tab) has a mark
on its icon.

## Quick settings

In the default bar, in place of Sound and Status: the connection's dot, the speaker, and marks for a
microphone or camera that's on and Do not disturb; scroll on it to change the volume. Click it for one panel: the
connection and its numbers; **Send clipboard to apps**, the system monitor, Settings and **Log out** (when
WebDE is the login's desktop); tiles for this browser's sound, the microphone, **Do not disturb**
and full screen (and the on-screen keyboard on touch screens); the session's volume; this browser's
**Streaming quality** (Auto, Best, High, Balanced, Saver; **More settings** opens the rest); and the
mixer, the running apps and the sessions, each opening in place.

## Status

The connection's dot in the bar (and, with **Show statistics**, the frame rate and bandwidth);
click it for the connection, the stream's numbers, **Send clipboard to apps**, the streaming
settings, the system monitor and Settings.

## Tray and running apps

The tray has apps' status icons (StatusNotifierItem: Qt/KDE, Electron, Steam, Ayatana indicators…).
Click to activate, middle-click for the secondary action, scroll, and right-click for the app's menu
(drawn as a web menu). Next to them, **Running apps** lists the session's apps, including those
running in the background without windows, with their processes and memory, to show, close, end or
force-quit them.

## Media

What apps play (MPRIS: music and video players, browsers, Spotify…) shows in the bar with play/pause
and skip buttons; click it for cover art, progress and seeking, and every player. It's passed to the
browser's Media Session too, so the media controls of the machine you browse from work the session's
players: hardware media keys, the lock screen, a phone's notification shade. Media keys pressed in
the page go to the player in front as well.

## Sound widget and mixer

The speaker in the taskbar, Settings → Sound and the quick settings show the same controls:

- where the sound plays, which microphone apps hear and which camera they see: **This device**
  (browsers need a click first), [another device](meetings.md) that shares its own, or **Off**;
- the session's volume, and a volume and mute for **every app playing**;
- the microphone's level, and each app recording.

Scroll on the speaker to change the volume, middle-click to mute; **Microphone on** next to it shows
that apps can hear one, **Camera on** that an app uses the camera. Volumes are the session's (every device connected hears the same mix); which
speakers and microphone of the device, and the microphone's echo cancellation, noise suppression and
automatic level, are per browser.

How the sound gets to the browser: [Sound](../reference/sound.md).

## Notifications

Notifications from apps appear at the top right, with their actions; in a background tab, also as
browser notifications if the site may show them. One that goes away by itself (after 6 s, unless the
app set its own time, which closes it) waits in the clock's menu, beside the calendar, until it's
dismissed or its app closes it; a dot on the clock shows there are some (on a phone: Notifications
in the panel). The session keeps them (at most 50), so they're still there after a reload or on
another device. Do not disturb (in that menu, per browser) lets only critical ones pop up; the rest
go straight to the list.

## Menus, dialogs and messages

Right-click menus work by keyboard (arrows, Enter, Escape; Right and Left open and leave submenus,
such as tray apps' own). Escape closes the innermost thing open: a search's text first, then a
dialog, then the menu or panel under it. Short messages (toasts) appear at the bottom and can be
dismissed. Apps' notifications show at the top right with their actions and a Dismiss button, and
wait in the clock's menu after they go.

## When a session ends

A session that ends shows why: stopped by the user, or crashed (with the reason and its crash
report, and Restore, which starts it again with its apps and windows, when it was saved).

## System monitor

In the app menu and the status menu, laid out like Windows' Task Manager:

- *Processes*: every app and process in one table, in groups (apps with windows, background
  processes, WebDE's own, and other users' with *Other users*), with CPU, memory and disk use,
  sortable by any column and searchable by name, command line or PID. An app opens to show its
  processes. **End task** (the button, Delete, or the right-click menu) closes an app's windows or
  ends a process; *Force quit* (Shift+Delete) stops it at once. Only WebDE's user's processes can be
  ended, and not WebDE itself or a session's compositor (end the session instead).
- *Performance*: CPU (per core), memory, each disk (activity, read and write, and its filesystems),
  network, GPU and WebDE's streaming, each with a graph of the last minute; the one picked is shown
  in large with its details.
- *Sessions*: each session with its status, what it sends to and receives from browsers, and its CPU
  and memory; the one picked with a graph, its apps (each can be ended), and *Open in this tab* and
  *End session*.

## Desktop icons and widgets

App shortcuts (from the app menu, "Add to desktop", or any command), arranged by dragging.

**Add widgets…** in the desktop's menu (or Settings → Desktop) shows every widget, in each of its sizes:

| Widget | What it shows |
|---|---|
| Clock | the time, digital or analog, or the time in other places |
| Weather | now, the next hours and the next days |
| System | CPU, memory, disk and network, the large one also the apps using the most |
| Calendar | the month, or today's date |
| Now playing | what's playing, with its controls |
| Timer | counts down, then says so, also when it can't be seen |
| Storage | how full each drive is |
| Note | text or a checklist, in four colours |
| Stream monitor | the session's frame rate, bandwidth and latency |
| Assistant | asks [the chat](assistants.md#chat-with-one-in-webde), the large one also shows the answer. Only there while the chat is on |

Drag a widget to move it. Point at it for its buttons: the handle (the arrow keys move it), its
settings, and remove. They're the same in every browser. The same widgets can be put
[over games](windows.md#game-settings).

**Weather** asks nobody anything until you pick a place. Then the browser itself asks
[Open-Meteo](https://open-meteo.com), which sees the place, to about a kilometre, and that browser's
address; while you look for a place, it also gets what you type.

## Appearance

- **Colour scheme:** WebDE's own dark and light, Nord, Gruvbox dark, Catppuccin Latte, the system's if
  it sets one ([Stylix](install.md#stylix), say), or your own: *Add a scheme* takes a
  [base16](https://github.com/tinted-theming/schemes) file or its text. A scheme brings its own accent
  colour; choose another of its colours, or any, under **Accent colour**. Text is made lighter or
  darker where a scheme's own couldn't be read. Apps follow dark or light, and the accent (the
  [Settings portal](../reference/dbus.md#settings)).
- **Apply the colour scheme to terminals** (off until you turn it on): terminals get the scheme's colours, open ones at
  once. Nothing in their own settings changes, and they get their own colours back when it's turned
  off. One in a sandbox (a Flatpak) keeps its own.
- **Apply the colour scheme to GTK and KDE apps** (off until you turn it on): they get the scheme's colours when they next
  open.
  - GTK reads them only from your own settings, so WebDE adds `webde.css` to `~/.config/gtk-3.0` and
    `gtk-4.0`, and a first line to `gtk.css` there that includes it; both go again when it's turned
    off. GTK apps have the colours in your other desktops too. A `gtk.css` that's a link or can't be
    written (Stylix, Home Manager) is left alone, and Settings says so.
  - It works for libadwaita apps, and for GTK 3 apps with the
    [adw-gtk3](https://github.com/lassekongo83/adw-gtk3) theme. GTK's own older theme has fixed
    colours. Flatpaks need to be let in: `flatpak override --user --filesystem=xdg-config/gtk-4.0:ro
    --filesystem=xdg-config/gtk-3.0:ro`.
  - KDE apps get them only inside WebDE. Other Qt apps follow just dark or light.
- **Icons:** an installed icon theme, for apps and for their icons in the bars, menus and launcher.
  GTK 4 apps change at once, KDE apps when they next open (unless one is set in their own
  `kdeglobals`). GTK 3 apps keep the one in their own settings.
- **App font:** a font installed on the server and its size, for GTK 4 apps, at once.
- **Wallpaper:** a list of saved ones to choose from, the same in every browser; a card's ✕ (or
  Delete) removes one. Add more with:
  - *Add from the server*: the pictures installed there (the `backgrounds` and `wallpapers` folders of
    the data dirs, such as `/usr/share/backgrounds` and `~/.local/share/backgrounds`), the built-in
    ones you removed, or any picture with *Browse files*, which can upload one from this device too.
    Each browser gets it scaled down to its screen. JPEG XL needs an FFmpeg built with it.
  - *Add a link or colour*: a picture's URL, a colour, or any CSS background.
  - *Add a shader*: an animated one of your own ([below](#shaders-of-your-own)).
- **Animated wallpapers** (Tides, Northern lights): drawn by the browser, so nothing is streamed. They
  move as the [screensaver](#screensaver), on the [login screen](#login-screen) and while you choose a
  session, and stand still while you work. **Animate the wallpaper**
  is this browser's own choice: *Automatic* keeps them still on a device too slow for them, *On*
  always moves them, *Off* never. Both use fewer pixels where the full size is too much. **Animation speed**
  is kept for each wallpaper, on all your devices, from a tenth of its usual speed to twice that; the
  wallpaper moves for a few seconds to show it. (Shaders that go on from their own last frame get choppy
  when they're very slow.) **Performance on
  this device** tests the one in use. (These settings only show while the wallpaper is an animated one.) They also stay still when the system asks for reduced motion, and are a plain picture
  in a browser without WebGL.
- **Screensaver:** when it starts, and whether it shows the time.
- **Login screen:** its wallpaper, the time and the greeting ([below](#login-screen)).
- **Windows:** corner radius, the title bar buttons' side and look, title alignment, and what
  double-clicking a title bar does.
- **Translucent panels** is this browser's own choice too. *Automatic* draws the whole shell solid once
  this browser has fallen behind for several seconds while something moved (fewer than 25 frames a
  second), and says so; **Try again** in Settings gives them another go. *Off* is the first thing to
  try on a slow device: blurring what's behind the panels is most of what drawing the shell costs a
  browser without a graphics card.
- **Animations:** windows opening, closing and minimizing, menus, dialogs, the mobile shell. Off
  when the system asks for reduced motion.
- **Clock:** 12 or 24 hours.

## Shaders of your own

Settings → Appearance → Wallpaper → *Add a shader…* takes shaders in GLSL, the language of
[shadertoy.com](https://www.shadertoy.com) and [The Book of Shaders](https://thebookofshaders.com).
Paste one or open its files. It's compiled as you type: a mistake is shown with its line, otherwise you
see it move, and how heavy it is on this device. The editor is a window like any other, so code can be copied over from a
browser next to it; closed with something unsaved, it asks first. The pencil on its card (or F2) changes a
shader later.

- **Two kinds work:** with a `mainImage` function, as on shadertoy.com (`iTime`, `iResolution`,
  `iTimeDelta`, `iFrameRate`, `iFrame`, `iDate`), or with a `main` function and the uniforms of The Book of
  Shaders (`u_time`, `u_resolution`) or GLSL Sandbox (`time`, `resolution`). The mouse is always at 0.
  Shaders that make sound are refused, and nothing gives them sound, video, a camera or the keyboard. The
  browser needs WebGL 2.
- **Still picture:** wherever it stops, or at a moment you choose: after moving, it slows down and fades to
  that picture.
- **The files** are in `~/.local/share/webde/shaders/`, one `.glsl` or `.frag` each, or a folder for one
  made of several. You can also edit them there (reload the page to see it), or put some in and choose
  them in *Add from the server*. Removing a card keeps the files.

### Shaders in several files

`#include "noise.glsl"` takes in another file. It's looked for next to the file that asks, next to the
shader, and from the top of the shaders' folder, so a library such as [LYGIA](https://lygia.xyz) can be
put there once for all. *Open files…* opens all of a shader's files together.

### Pictures and passes

Where a shader reads `iChannel0` to `iChannel3`, choose under **Inputs** what they are: a picture from this
device, another pass (a shader whose picture this one reads; shadertoy.com calls them buffers), or its own
last frame. It's written into the code as VS Code's Shader Toy extension has it:

```glsl
#iChannel0 "noise.png"
#iChannel0::WrapMode "Clamp"     // or Repeat (a picture's default), Mirror
#iChannel0::MagFilter "Nearest"  // or Linear (the default)
#iChannel1 "bufferA.glsl"
#iChannel2 "self"
```

To bring one over from shadertoy.com: save each of its tabs as a file (`Image.glsl`, `Buffer A.glsl`,
`Common.glsl`), open them together, and choose each one's inputs as they are there. Pictures from other
sites aren't loaded: save them first.

Passes are drawn with a bit more pixels than 1080p has at most. A shader that reads its own last frame, such
as smoke or water, can't jump to a moment: it runs there from its start, up to 15 seconds long, and after a
reload it stands still at its 24th second, unless you chose another.

### Heavy shaders and licences

- **Heavy ones:** a shader can't read anything or reach the network, but it can keep a graphics card
  busy. Each browser tests one with small pictures before it draws it, uses fewer pixels for slow ones, and
  doesn't move those that are hopeless there. If one stops the browser's graphics, that browser shows a plain
  picture from then on; *Test again* under *Performance on this device* gives it another try.
- **Licences:** code from shadertoy.com keeps its author's, by default one that doesn't allow
  commercial use.

## Screensaver

After five minutes without you (Settings → Appearance → Screensaver: another time, or never), the
shell fades away and leaves the wallpaper, with the time. An animated wallpaper starts to move. A
key, a click, the mouse, a touch or a controller brings the desktop back, at once; the picture slows
to a stop behind it. What ended the screensaver doesn't reach an app.

It doesn't start while an app keeps the screen on (a video), records sound or uses the camera (a
call), or fills the screen (a game), nor while you use WebDE in another tab of the same browser. The
windows aren't streamed meanwhile; sound goes on. It doesn't lock WebDE: devices lock as set in
[Devices & login](logging-in.md).

## Login screen

A paired device that's [locked](logging-in.md#the-password) shows the login screen: the desktop's
wallpaper or another of the saved ones, the time, a greeting and the password. Settings → Appearance
→ Login screen changes them, for all devices, and shows a preview. The desktop appears without a
reload, and an animated wallpaper slows to a stop behind it.

Until it's unlocked, a device gets from the server only how this screen looks and its picture or shader. A
device that isn't paired gets nothing of it: it shows the plain pairing screen.

## Fonts and cursors

- **Text:** size and font.
- **Cursor theme and size:** the shell's cursors and apps' named ones are drawn from the theme; new
  apps get `XCURSOR_THEME`/`XCURSOR_SIZE` and the Settings portal.

## Touch screens

A finger taps, drags and scrolls in apps as a touchscreen (Wayland touch; X11 apps get it through
Xwayland), and moves and resizes windows by their title bars and (larger) edges. The on-screen
keyboard doesn't pop up on every tap: the keyboard widget shows it, and it comes up by itself when
an app's text field takes focus (apps with text-input). Apps without text-input (X11 apps, most
terminals) get the typed text as key presses, in the session's keyboard layout; words the phone
keyboard is still composing are typed as they change.

A phone gets a shell of its own: see [Mobile sessions](sessions.md#mobile-sessions).
