# Wire protocol

What a page and a session say to each other over the session's WebSocket: JSON messages in both
directions, by topic, and the binary ones. It shares its version number with the
[HTTP API](http-api.md#versions): a page ignores messages and fields it doesn't know.

Each JSON message has its name in `t`: `{"t": "focus", "id": 3}`. A window's `id` is the session's
number for it. Names in the code: `src/session/messages.rs` (from the browser) and
`web/packages/client/src/session/Session.ts` (from the session).

## Connections

A page with the desktop connects to `/s/<id>`, one at a time: a new one takes over, and the old one
gets `replaced`.

### A window in a tab of its own

It has a second connection, `/s/<id>?window=<n>`, with its own `caps`, `stream`, `output`, `visible`
and `net`.

- It gets that window and what hangs off it (menus, dialogs), their frames and their requests, and
  only it decides about them. The desktop still hears the window's title, icon and end.
- What isn't about a window (the tray, notifications, the mixer) goes to the desktop, and answers go
  to whoever asked.
- The cursor, the pointer lock, the clipboard, file dialogs and controllers (with their rumble) go
  to the tab that's used.
- Only one page plays the sound: the desktop's, or the own tab while no page has the desktop.
- Closing the connection brings the window back to the desktop after 3 s, so a reload doesn't. When
  the window closes, its app's next one has 5 s to take the tab.

### Its screen

Each own tab is a second screen to the apps (a Wayland output and X11 monitor named `WEB-2`,
`WEB-3`…, to the right of the desktop's `WEB-1`) with the size and scale its page sends in `output`;
a game that goes full screen there gets that size. While X11 windows have own tabs, the screen of
the last one is X11's primary monitor: many games look at no other. X11 apps all share one scale,
the desktop's. The screen goes 10 s after its tab does.

### A device that shares its own

A device can lend its microphone, speakers and camera to a session that's open on another one
([how it works](sound.md#from-another-device)). Its page has two connections. Names in the code:
`src/server/sharing.rs`, `src/session/shared.rs` and `web/packages/client/src/sharing.ts`.

**With the server**, `/share`, for as long as it shares. JSON only:

| From | Message | Fields | Meaning |
|---|---|---|---|
| page | `offer` | `name`, `microphone`, `speakers`, `camera`, `using` | what it shares; again when that changes. `using`: the use it knows of (`session`, `by`, `server`, `microphone`, `speakers`, `camera`), so that one survives a restart of the server |
| page | `bye` |  | it stopped sharing |
| page | `pong` |  | the answer to `ping` |
| server | `use` | `id`, `session`, `name`, `by`, `microphone`, `speakers`, `camera`, `server` | a session uses it: the device's own ID, the session and its name, the device it was chosen on, what's used, and which start of the server this is |
| server | `unused` |  | not any more |
| server | `replaced` |  | another tab of the same browser shares now |
| server | `ping` |  | every 5 s. 16 s without a word, and either side takes the connection for lost |

**With the session**, `/s/<session>?share=<id>`, while it's used. The server lets only the device
itself in, and only to the session that uses it (403 otherwise). It isn't a viewer: it gets no
windows, and nothing else it sends counts.

| From | Message | Fields | Meaning |
|---|---|---|---|
| page | `device` | `name`, `microphone`, `speakers`, `camera`, `opus`, `sound` | what's used of it; `opus` and `sound` as in `audio` and `stream` |
| page | `bye` |  | it isn't used any more |
| page | `pong` |  | the answer to `ping` |
| page | binary 2, 7 |  | the [microphone](#clipboard-image-microphone-and-files) |
| page | binary 5 |  | the [camera](#camera-and-shared-screens) |
| session | `microphone` | `opus` | after a `device` with its microphone: whether it can come as Opus |
| session | `camera` | `on` | send the camera's pictures from now, beginning with a key picture, or stop |
| session | `ping` |  | every second; after 5 s without a word the device is lost |
| session | binary 4, 8 |  | the [sound](#sound) |

The desktop's page hears of it in [`shared`](#sound-media-and-camera).

### The chat

[The chat with an assistant](../guide/assistants.md#chat-with-one-in-webde) is the server's, not a
session's: `/chat`, JSON only, for a page that shows it. Names in the code: `src/server/chat/` and
`web/packages/client/src/chat.ts`.

| From | Message | Fields | Meaning |
|---|---|---|---|
| server | `chat` | `name`, `list` | first, and again when something in it changes: what the program is called, and the conversations, the latest first: `{id, title, changed, busy, stopping, asks, works_in, at, over}` |
| server | `conversation` | `id`, `items` | all of one, as asked for with `open` |
| server | `item` | `id`, `n`, `item` | its item `n` is new or changed |
| server | `more` | `id`, `n`, `text` | words to add to its item `n` |
| server | `asked` | `ref`, `id` | the answer to `ask`: which conversation it's in |
| server | `failed` | `ref`, `error` | or why not |
| server | `gone` | `id` | that conversation was deleted |
| server | `ping` |  | every 5 s. 16 s without a word, and either side takes the connection for lost |
| page | `open` | `id` | send all of a conversation |
| page | `ask` | `ref`, `id`, `text`, `works_in` | a message, in a conversation or (`id` null) a new one. `ref`: any number, for the answer; `works_in`: a session of the user's that it may ask to use, or null |
| page | `answer` | `id`, `n`, `option` | the answer to a question: the option's `id` |
| page | `stop` | `id` | stop what it's doing |
| page | `remove` | `id` | delete a conversation |
| page | `pong` |  | the answer to `ping` |

In `list`, `asks` is how many questions wait, `at` the session it works in now (or null), and `over`
that the program can't go on with it. An item has a `kind`:

| Kind | Fields | What it is |
|---|---|---|
| `me` | `text`, `at` | what the user wrote, and when |
| `said` | `text` | the assistant's words, in Markdown |
| `did` | `text`, `app`, `state` | something it did, in which app if that was in WebDE. `state`: `now`, `done` or `failed` |
| `ask` | `what`, `text`, `about`, `options`, `answer` | it wants to be allowed something. `what`: `webde` (WebDE's tools) or the protocol's kind of tool (`execute`, `edit`…); `about`: the command or files; `options`: `{id, name, kind}`; `answer`: null while it waits, then the option's kind, or `cancelled` |
| `note` | `text`, `bad` | WebDE's own words; `bad`: something failed |

## Browser to session

### The page

| Message | Fields | Meaning |
|---|---|---|
| `output` | `w`, `h`, `scale`, `full` | the desktop area's size in CSS pixels, and its scale. `full`: a full-screen window's size, `[w, h]`, if that's more |
| `visible` | `on` | the page shows this session |
| `active` |  | the user went to this tab: the keyboard goes to the window it last gave it. A click or key does the same |
| `caps` | `h264`, `hevc`, `webp`, `shape`, `parts` | what the browser decodes. `shape`: the page applies a window's shape to its video (see the [frame region](#frame-region)'s flags); without it windows that aren't all solid are never video. `parts`: it follows `video_parts`. Sent again, without `hevc`, once HEVC failed to decode |
| `stream` | the `[stream]` settings, `games` | this browser's streaming settings. `games`: what differs for games, videos and full-screen windows, `max_fps`, `resolution`, `codec` and `max_kbps`, each left out where it's the same (their quality is `games_quality`) |
| `appearance` | dark, accent, animations, cursor, `icon_theme`, `font` ("Noto Sans 11"), `colors` (the scheme's sixteen), `terminals`, `apps` | the shell's look, for the Settings portal, `XCURSOR_*` and, with `terminals`, the terminals' colours. `apps`: GTK and KDE apps get the colours too (false: their own again; left out: as it is); `app_colors` answers |
| `desks` | `s` | the virtual desktops, `count` and `current`; kept for the next page, at most 4 KB |

### Windows

| Message | Fields | Meaning |
|---|---|---|
| `focus` | `id` | the keyboard goes to this window (null: none) |
| `configure` | `id`, `w`, `h`, `maximized`, `fullscreen`, `tiled` | a window's size and state. `tiled`: the screen edges a snapped window touches (top 1, bottom 2, left 4, right 8) |
| `position` | `id`, `x`, `y` | where the page put a window |
| `close` | `id` | ask it to close |
| `hidden` | `id`, `on` | whether a window can't be seen |
| `wm` | `id`, `s` | how the page shows a window, `desk` included (-1: every desktop): kept for the next page, which gets it back as `wm` in `new_toplevel` |
| `dismiss_popups` |  | close the open menus |
| `own_tab_end` | `id` | bring the window back from its tab |

### Frames

| Message | Fields | Meaning |
|---|---|---|
| `ack` | `id`, `seq`, `held` | frame `seq` is shown. `held`: ms the browser kept it before (decoding) |
| `keyframe` | `id` | the video decoder needs one |
| `shown` | `drawn`, `refreshes`, `skipped`, `bunched` | once a second while video plays: pictures drawn, the screen's refreshes, pictures skipped (replaced before any refresh) and how many of those had come bunched up (not counted while the browser itself is held up). Only to sessions whose `net` has `slow` |
| `start` | `id`, `rested`, `came`, `drawn`, `refreshes`, `slowest` | a window moved again after at least 5 s at rest (`rested`, in s; null: it's new on this page). Its first 6 seconds, a number for each: pictures that came, that were drawn, refreshes of the screen, and the longest from coming to drawn (ms). Only goes to the log |
| `pong` | `n` | the answer to `ping`, with its `n` |

### Pointer, touch and pen

Coordinates are relative to the window.

| Message | Fields | Meaning |
|---|---|---|
| `motion` | `id`, `x`, `y`, `dx`, `dy` | the pointer over a window; `dx`, `dy`: the raw movement |
| `rel` | `dx`, `dy` | movement during a pointer lock |
| `pointer_lock_lost` |  | the browser ended the pointer lock |
| `leave` |  | the pointer left the windows |
| `button` | `button`, `pressed` | a mouse button (evdev code) |
| `release_buttons` |  | the browser lost a release: pointer lock ended, the page lost focus |
| `axis` | `dx`, `dy`, `discrete` | scrolling |
| `axis_stop` | `h`, `v` | a touchpad scroll ended, on these axes |
| `pinch` | `scale`, `rotation`, `end` | a touchpad pinch: `scale` since it began, `rotation` since the last one |
| `touch` | `kind`, `id`, `slot`, `x`, `y` | a finger. `kind`: `down`, `motion`, `up`, `cancel` |
| `pen` | `id`, `x`, `y`, `dx`, `dy`, `buttons`, `pressure`, `tilt`, `twist`, `ago` | the whole state of a pen over a window. `buttons` as in Pointer Events; `ago`: ms before the message |
| `pen_away` |  | the pen left the window, or the screen |

### Keyboard and text

| Message | Fields | Meaning |
|---|---|---|
| `key` | `code`, `pressed` | a key (evdev code) |
| `send_keys` | `id`, `codes` | up to 8 evdev codes, pressed in order then released backwards, with the keyboard lent to that window meanwhile |
| `ime_preedit` | `text`, `cursor`, `replaces`, `n` | text being composed. `replaces`: `[before, after]`, the bytes of the app's text it takes the place of, on either side of the caret; `n`: the page's number for this edit |
| `ime_commit` | `text`, `replaces`, `n` | composed text, done, or a correction |
| `text` | `text`, `n` | from a phone keyboard: committed to a text-input app, typed as keys otherwise (`n` as above) |

### Clipboard and drag and drop

| Message | Fields | Meaning |
|---|---|---|
| `set_clipboard` | `text`, `html` | text on the browser's clipboard, and the same formatted if it is (images: [binary](#clipboard-image-microphone-and-files)) |
| `paste_begin` | `files` | files pasted: their names; their contents follow as [binary](#clipboard-image-microphone-and-files) |
| `paste_end` |  | all of the files' contents are sent: they're on the apps' clipboard, before the paste itself |
| `drag_start` | `files`, `text`, `uri` | something dragged from the browser's machine over a window, and what it has |
| `drag_cancel` |  | it left again |
| `drop_begin` | `files`, `text`, `uris` | dropped on a window: the files' names; their contents follow as [binary](#clipboard-image-microphone-and-files) |
| `drop_end` |  | all of the files' contents are sent |

### Apps

| Message | Fields | Meaning |
|---|---|---|
| `spawn` | `cmd` | run a command in the session |
| `list_apps` |  | ask for `apps_running` |
| `app_signal` | `pid`, `kill` | end an app (all its processes): SIGTERM, or SIGKILL with `kill` |

### Sound, media, camera and controllers

| Message | Fields | Meaning |
|---|---|---|
| `audio` | `on`, `opus` | playback on or off; `opus`: the page decodes Opus |
| `mic_off` |  | the microphone was switched off |
| `camera` | `on` | this page's camera is the session's, or not any more. Pictures ([binary](#camera-and-shared-screens)) only when the session asks |
| `screen_share` | `id`, `w`, `h`, `screen` | the answer to `screen_request`: the size captured (even, at most 1920×1080 pixels, no side over 1920), and whether it's a whole screen. Only `id`: no |
| `screen_stop` | `id` | the user stopped sharing, or this page doesn't have what `screens` lists |
| `volume` | `target`, `id`, `volume`, `mute` | the mixer. `target`: `sink`, `source`, `sink_input`, `source_output`; `id`: for app streams; `volume`: percent |
| `media` | `player`, `action`, `position` | a media player. `action`: `play_pause`, `play`, `pause`, `next`, `previous`, `stop`, or `seek` to `position` (s) |
| `pad_add` | `i` | a controller, by its index |
| `pad_remove` | `i` | it's gone |
| `pad` | `i`, `b`, `a` | its state: buttons 0..1, axes -1..1 |

### Tray and notifications

| Message | Fields | Meaning |
|---|---|---|
| `tray_activate` | `id`, `kind`, `x`, `y` | an item was clicked. `kind`: `primary`, `secondary`, `context` |
| `tray_scroll` | `id`, `delta`, `horizontal` | scrolled on it |
| `tray_menu` | `id` | ask for its menu |
| `tray_menu_event` | `id`, `item` | a menu item was chosen |
| `notification_closed` | `id`, `reason` | `reason`: 1 it expired, 2 the user closed it |
| `notification_action` | `id`, `action` | one of its actions was chosen |

### File dialogs

`req` is the page's number for a question; the answer carries it.

| Message | Fields | Meaning |
|---|---|---|
| `file_chooser_done` | `id`, `paths`, `choices`, `filter` | a dialog's answer (no `paths`: cancelled) |
| `fs_list` | `req`, `path`, `hidden`, `names` | list a folder. `names`: only these entries, hidden or not. An older session ignores it and lists the whole folder |
| `fs_places` | `req` | the places to start from |
| `fs_mkdir` | `req`, `path` | make a folder |
| `fs_find` | `req`, `path`, `query`, `hidden` | find names below a folder |

### Apps' global shortcuts

| Message | Fields | Meaning |
|---|---|---|
| `app_shortcuts_done` | `id`, `shortcuts` | the keys the user gave an app that asked: `[{id, keys, label}]`, `keys` "" for none; `null`: not now |
| `app_shortcut` | `app`, `id`, `pressed` | one was pressed or let go |
| `app_shortcut_set` | `app`, `id`, `keys`, `label` | new keys for one |
| `app_shortcuts_forget` | `app` | forget an app's shortcuts (it asks again next time) |

### Permission questions

| Message | Fields | Meaning |
|---|---|---|
| `access_done` | `id`, `allow`, `choices` | the answer to `access`. No `allow`: closed without one, so the app's next try asks again; `choices`: each choice's id and the option chosen |
| `camera_apps` | `forget` | ask for `camera_apps`, after forgetting an app's answer (`forget`, optional) |

### AI assistants

| Message | Fields | Meaning |
|---|---|---|
| `assistant_may` | `n`, `allow` | the answer to the question `n` in `assistant`. Not allowed: it isn't asked again for 5 minutes |
| `assistant_go` | `go` | `on`, `paused` or `stopped`: what the assistant working here may do from now on |

## Session to browser

### The session

| Message | Fields | Meaning |
|---|---|---|
| `hello` | `protocol`, `socket`, `audio`, `microphone_opus`, `tray`, `mobile`, `desktop`, `window`, `app_shortcuts_problem` | the first message. `protocol`: the [version](http-api.md#versions); `socket`: its `WAYLAND_DISPLAY`; `audio`, `tray`: whether they're available; `microphone_opus`: the microphone can come as Opus; `mobile`: a mobile session; `desktop`: a page has the desktop; `window`: whose own tab this is; `app_shortcuts_problem`: why apps can't ask for global shortcuts here (`dbus_off`, `no_bus`, `no_backend`, `no_portal`: xdg-desktop-portal isn't installed), or null |
| `replaced` |  | another tab took the session |
| `desktop` | `on` | to own tabs: a page took or left the desktop |
| `desks` | `s` | the desktops as the last page left them, after `hello` and before the windows |
| `work_area` | `x`, `y`, `w`, `h` | the desktop minus layer surfaces' exclusive zones |
| `net` | `bw_kbps`, `rtt_ms`, `min_rtt_ms`, `congested`, `queue_ms`, `spread_ms`, `carried_kbps`, `prefs`, `games`, `encoder`, `slow` | every second: the bandwidth estimate, round-trip times, congestion, the settings in effect (`prefs`, and `games` for what differs in games), what encodes the video sent in the last 3 seconds (`encoder`: `vaapi`, `vulkan`, `x264`, or null without video), and the last slowdown or null (`slow`, below) |
| `ping` | `n` | to be answered with `pong` at once, to measure the latency |
| `error` | `msg` | something failed; shown to the user |

`slow` is `{cause, sure, window, ago}`. `cause`: `gpu`, `cpu`, `encoder`, `network`, `browser`,
`screen`, `app` or `webde`; `window`: its id, or null; `ago`: in seconds.

### Windows appear and go

| Message | Fields | Meaning |
|---|---|---|
| `new_toplevel` | `id`, `title`, `app_id`, `ssd`, `parent`, `fullscreen`, `maximized`, `wm`, `drag`, `own_tab`, `x11`, `x`, `y` | a window. `ssd`: it wants the shell's title bar; `fullscreen`, `maximized`: the app asked before it was shown; `wm`: what the last page kept; `drag`: see `drag_window`; `own_tab`: it has a tab of its own; `x11`, `x`, `y`: an X11 window, and where it asked to be |
| `new_popup` | `id`, `parent`, `x`, `y` | a menu or tooltip, placed in its parent |
| `popup_moved` | `id`, `x`, `y` | it moved |
| `new_override` | `id`, `x`, `y` | an X11 menu or tooltip, in desktop coordinates |
| `override_moved` | `id`, `x`, `y` | it moved |
| `new_layer` | `id`, `x`, `y`, `layer`, `keyboard`, `namespace` | a layer surface, in desktop coordinates. `layer`: 0–3; `keyboard`: `none`, `exclusive`, `on_demand` |
| `layer_moved` | as `new_layer` | it moved or changed |
| `own_tab` | `id`, `on`, `w`, `h`, `fullscreen` | a window moved to a tab of its own or came back. To that tab: it's its window, or isn't any more and the tab is over. Coming back, the desktop gets `w`, `h`: its size before it left, and `fullscreen`: whether it's full screen now |
| `destroy` | `id` | it's gone |

### What windows are like

| Message | Fields | Meaning |
|---|---|---|
| `title` | `id`, `title`, `app_id` | its title or app id changed |
| `geometry` | `id`, `x`, `y`, `w`, `h`, `sw`, `sh`, `ix`, `iy`, `iw`, `ih`, `min_w`, `min_h`, `max_w`, `max_h` | in CSS pixels: the window in its surface (without shadows), the surface's size, the box of the input region, the smallest and largest size |
| `decorations` | `id`, `ssd` | whether it wants the shell's title bar |
| `parent` | `id`, `parent` | it became another's dialog, or none's |
| `modal` | `id`, `on` | a dialog that blocks its parent |
| `video_parts` | `id`, `parts` | from the window's next video frame on, the page draws only these parts of it, `[x, y, w, h]` each in device pixels; `null`: all of it. Only to pages whose `caps` say `parts` |
| `bell` | `id` | the system bell |

### What apps ask for

| Message | Fields | Meaning |
|---|---|---|
| `activate` | `id` | come to the front |
| `focused` | `id` | the window that has the keyboard |
| `move_request` | `id` | the user drags it by its own title bar |
| `resize_request` | `id`, `edges` | the same for its edges (top 1, bottom 2, left 4, right 8) |
| `maximize_request` | `id`, `on` | maximize, or restore |
| `minimize_request` | `id`, `on` | minimize |
| `fullscreen_request` | `id`, `on` | full screen, or leave it. The app may be in the background, and is best left there |
| `set_position` | `id`, `x`, `y` | an X11 app moved its window |
| `drag_window` | `id`, `drag` | the window goes with the app's drag; `drag`: the point in it the pointer holds |
| `wake_lock` | `on` | keep the screen awake (also sent to each new page) |

### Pointer, text and clipboard

| Message | Fields | Meaning |
|---|---|---|
| `cursor` | `name` | the CSS name of the cursor, or `none` (its own image: [binary](#cursor-and-drag-icon)) |
| `pointer_lock` | `id`, `on` | an app locks the pointer, or lets go |
| `ime` | `on`, `id`, `x`, `y`, `w`, `h`, `around`, `edit` | an app takes text input, and where its caret is. `around`: `{text, cursor, anchor}`, the text there and its selection, in UTF-16 units (`null`: the app didn't say); `edit`: the last of the page's edits it has in it |
| `clipboard` | `text`, `html`, `files` | an app copied text, and the same formatted if it gave that; `files`: it copied files, `{id, name, count}`, the first one's name and an `id` to [download](http-api.md#sessions) them with (mostly there's their paths as `text` too) (images: [binary](#clipboard-image-and-window-icon)) |
| `clipboard_cleared` |  | nothing is on the apps' clipboard |
| `dnd` | `on` | an app's drag started or ended |
| `dnd_files` | `id`, `name`, `count` | that drag has files, as in `clipboard`'s `files` |

### Apps running

| Message | Fields | Meaning |
|---|---|---|
| `apps_running` | `apps` | the session's apps, with or without windows |
| `spawn_exit` | `cmd`, `code`, `secs` | a launch ended within seconds |

### Tray items and notifications

| Message | Fields | Meaning |
|---|---|---|
| `tray` | `items` | all items: `id`, `title`, `app`, `status`, `icon`, `tooltip`, `menu`, `item_is_menu` |
| `tray_menu` | `id`, `items` | an item's menu tree |
| `notify` | `id`, `app`, `summary`, `body`, `image`, `actions`, `urgency`, `timeout`, `resident`, `time` | a notification; `time`: when it came |
| `notify_close` | `id` | an app closed one |
| `notifications` | `list` | the open ones, oldest first, when a page attaches |

### Sound, media and camera

| Message | Fields | Meaning |
|---|---|---|
| `mixer` | `output`, `input`, `apps`, `recording` | the session's volume and mute, and the app streams playing (`apps`) and recording: `id`, name, title, icon, pid, volume, mute, corked |
| `shared` | `state`, `id`, `name`, `microphone`, `speakers`, `camera` | another device's microphone, speakers or camera are used (`on`), it can't be reached (`lost`: the sound plays here again, the microphone and camera are off), or it isn't used any more (`off`) |
| `app_colors` | `gtk_managed` | something else looks after the user's `gtk.css`, so GTK apps keep the colours they have |
| `camera_state` | `available`, `used` | whether apps can find the session's camera, and whether one uses it |
| `camera` | `on` | send this page's camera's pictures from now, beginning with a key picture, or stop |
| `screen_request` | `id`, `app`, `cursor` | an app wants to share the screen; `cursor`: with the pointer in it |
| `screen_request_close` | `id` | the app took it back |
| `screens` | `list` | all that's shared now, `{id, on}` each, on every change and when a page attaches. `on`: send its pictures ([binary](#camera-and-shared-screens)), beginning with a key picture. The page ends what it shares that isn't listed any more |
| `screen_key` | `id` | send a key picture next |
| `media` | `players` | the players, the one to show first: `id`, `app`, `desktop`, `status`, `title`, `artist`, `album`, `track`, `art`, `length`, `position`, `rate`, and what it can do (`can_play`, `can_pause`, `can_next`, `can_prev`, `can_seek`) |

### Controllers

| Message | Fields | Meaning |
|---|---|---|
| `rumble` | `pad`, `strong`, `weak`, `ms` | a game rumbles a controller; strength 0..1 |
| `pad_error` | `i`, `error` | the session can't make a virtual controller |

### File dialogs opened by apps

| Message | Fields | Meaning |
|---|---|---|
| `file_chooser` | `id`, `window`, `mode`, `app`, `title`, `accept`, `multiple`, `directory`, `filters`, `filter`, `choices`, `folder`, `name`, `file`, `home` | an app's file dialog. `window`: the one that asked (`null`: the app didn't say) |
| `file_chooser_close` | `id` | the app took it back |
| `fs_list` | `req`, `path`, `parent`, `entries`, `error` | the answer to the page's `fs_list`. Each entry: `name`, `dir`, `size`, `mtime` |
| `fs_places` | `req`, `places` | the answer to `fs_places`: each with `name`, `path`, `icon` |
| `fs_mkdir` | `req`, `path`, `error` | the answer to `fs_mkdir`; `error`: null if it worked |
| `fs_find` | `req`, `path`, `query`, `entries`, `complete` | the answer to `fs_find`: entries as in `fs_list`, with their `path` in the folder; `complete`: that's all of them |

### Shortcuts apps ask for

| Message | Fields | Meaning |
|---|---|---|
| `app_shortcuts` | `apps` | every app's kept shortcuts: app, then id, keys, label, description, and `active` while a running app has bound it. On every change and when a page attaches |
| `app_shortcuts_request` | `id`, `app`, `shortcuts` | an app asks for shortcuts: each one's id, description, `preferred` keys (the XDG shortcuts spec's form) and `keys` kept from before |
| `app_shortcuts_request_close` | `id` | it took that back |

### Permission questions from apps

| Message | Fields | Meaning |
|---|---|---|
| `access` | `id`, `app`, `title`, `subtitle`, `body`, `camera`, `allow`, `deny`, `choices` | may an app do something? `camera`: it's about the camera; `allow`, `deny`: the buttons' words ("" for the usual); `choices`: each with `id`, `label`, `options` (`[id, label]`; none: yes or no) and `default` |
| `access_close` | `id` | the app took it back |
| `camera_apps` | `apps` | the apps that asked for the camera: `app`, `allowed` |

### An AI assistant at work

| Message | Fields | Meaning |
|---|---|---|
| `assistant` | `on`, `name`, `own`, `go`, `wait`, `log`, `at`, `asks` | who works in the session, when a page attaches and on every change. `on`: somebody does (without: only `asks`); `own`: the session is the assistant's, not the user's; `go`: as in `assistant_go`; `wait`: seconds it waits after the user clicked or typed; `log`: the last things it did, `{at, text}` (`at`: in ms since 1970); `at`: where it last pointed, `{id, x, y}`, or null; `asks`: a question for the user, may this assistant use the session? `{n, name}` |

## Binary messages

Both directions begin with a byte for the kind; numbers are little-endian.

| From | Kind | What it is |
|---|---|---|
| browser | 1 | [clipboard image](#clipboard-image-microphone-and-files) |
| browser | 2, 7 | [microphone](#clipboard-image-microphone-and-files) |
| browser | 3, 4 | [dropped and pasted file data](#clipboard-image-microphone-and-files) |
| browser | 5, 6 | [pictures of the camera and of shared screens](#camera-and-shared-screens) |
| session | 2 | [cursor image](#cursor-and-drag-icon) |
| session | 3 | [clipboard image](#clipboard-image-and-window-icon) |
| session | 4, 8 | [sound](#sound) |
| session | 5 | [window icon](#clipboard-image-and-window-icon) |
| session | 6 | [drag icon](#cursor-and-drag-icon) |
| session | 7 | [frame region](#frame-region) |

### Frame region

```text
u8 7 | u32 id | u32 seq | u32 bufW | u32 bufH | u8 codec | u8 flags | u16 0 |
u32 x | u32 y | u32 w | u32 h | data
```

In device pixels.

| Codec | |
|---|---|
| 1 | PNG |
| 2 | WebP |
| 3 | JPEG (1 to 3: premultiplied RGBA images) |
| 4 | H.264 |
| 5 | HEVC |

Video (4, 5) is Annex B with the parameter sets before each keyframe, the whole window,
limited-range BT.601 colours and marked so; a window's video changes codec only at a keyframe.

| Flag | |
|---|---|
| 1 | a keyframe |
| 2 | more regions of this frame follow (the browser acknowledges a frame at its last region) |
| 4 | not a region of the picture but of the window's shape: a PNG or WebP that's as opaque as the window is see-through there |

Shape regions come before their frame's video, which has no transparency: they're erased from that
video frame and those after it (canvas: `destination-out`), until a frame brings others. One with no
data: the window is all solid.

### Cursor and drag icon

- cursor image: `u8 2 | u32 w | u32 h | i32 hotspotX | i32 hotspotY | RGBA`
- drag icon: `u8 6 | u32 w | u32 h | i32 -offsetX | i32 -offsetY | RGBA` (0×0: none)

### Clipboard image and window icon

- clipboard image: `u8 3 | PNG`
- window icon: `u8 5 | u32 id | u8 mimeLen | mime | data` (SVG or PNG; no mime: no icon any more)

### Sound

- `u8 4 | s16le stereo 48 kHz` (10 ms chunks), or
- `u8 8 | u8 flags | Opus packet`, when the page said it decodes Opus and its settings ask for it:
  one per 10 ms; flags: 1 = the first packet of a new stream, for a new decoder. After sound stops,
  100 ms of silence is still encoded, then nothing until sound comes back.

### Clipboard image, microphone and files

From the browser:

- clipboard image: `u8 1 | PNG`
- microphone: `u8 2 | s16le mono 48 kHz`, or `u8 7 | u8 flags | Opus packet` when the session said it takes that
  (`microphone_opus` in `hello`; `microphone` to a shared device); flags: 1 = the first packet of a new stream
- dropped file data: `u8 3 | u32 file index | bytes`; pasted, the same with `u8 4`

### Camera and shared screens

From the browser, only while the session asks for them:

- camera: `u8 5 | u8 flags | u8 codec | data`
- a shared screen: `u8 6 | u32 id | u8 flags | u8 codec | data`

Flags: 1 = a key picture. Codec: 0 = H.264 (Annex B, parameter sets before each key picture), 1 = VP8.
Any size; the session fits it into what apps get ([Camera and screen sharing](camera.md)).
