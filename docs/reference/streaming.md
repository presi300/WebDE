# Streaming

How windows are sent to the browser, and the settings that change it: codecs, quality, flow control,
resolution. Windows are sent with the cheapest encoding that looks right, adapting to each window
and to the link. The settings are in Settings → Streaming; their names are in
[Options](../guide/options.md#streaming). For the path of one frame through the code see
[ARCHITECTURE.md](../ARCHITECTURE.md#life-of-a-frame).

## Still updates

Small changes (typing, menus, a little scrolling) are sent as lossless PNG or WebP for the changed
rectangles. Big changes on a slow link are sent as JPEG first, then sharpened to lossless once the
window settles. So is a small part that keeps moving (a little video in a page), on any link, unless
the quality is Best.

## Video

Busy windows (games, video, animations, scrolling: three large changes within 0.4 s) switch to H.264
video, and a window that was video in the last 30 s goes straight back on its next big change. Video
is encoded by the GPU where it can be, with VAAPI (AMD, Intel) or else Vulkan Video, otherwise with
x264, and decoded by the browser's WebCodecs.

What holds still in such a window is sharpened to lossless while the rest moves on: the text next to
a playing video is sharp. A window returns to lossless updates when it calms down.

### HEVC or H.264

Video is HEVC (`stream.codec`) where the GPU encodes it and the browser decodes it (Safari; Chrome
and Edge with a GPU that decodes it): about a third less data than H.264 for a film or a game, and
far less at low bit rates (measured on an RX 6800 XT: a detailed scene in motion at 0.8 Mbit/s where
H.264 can't go below 4.7).

By default only games, videos and full-screen windows get it: that GPU's HEVC encoder loses track of
fast scrolling (6× the data at 10 px a frame) where H.264 doesn't. Only the GPU encodes HEVC; with
x264 it's H.264.

A browser that says it decodes HEVC and then doesn't (Chromium on Linux, with VAAPI forced on) gives
it up after three failed decoders, and gets H.264. Settings → Streaming says which one plays, and
why it isn't HEVC.

## On the GPU

With VAAPI or Vulkan, the frames of a busy window never reach the CPU. The GPU draws the window, scales it,
converts its colours and encodes it. That needs a window that has its contents in GPU buffers and is
solid but for its edges, as its app describes it (shadows, round corners: only those are read back,
to notice when they change). A surface on top that's solid counts too: Wine's games on Wayland
(`PROTON_ENABLE_WAYLAND=1`) cover an otherwise empty window with one. Others (shared memory,
windows see-through all over) are composited on the CPU first. A hardware-decoded video goes from the decoder to the encoder this way,
with the colours the player describes (`color-representation`: BT.601, BT.709 or BT.2020, limited or
full range; undescribed ones count as BT.709 from 720 lines up, as BT.601 below). After 30 frames
with nothing new in them, an app that keeps redrawing is compared pixel by pixel, so its window can
settle. `--check-damage` also compares each frame the GPU draws with what the CPU would. The
session's log (at `debug`) says how many of a window's frames were read back and how many the GPU
composed.

x264 takes its frames from memory. The GPU draws those windows too, and copies them there while the
session goes on; the encoder's own thread waits for them and converts the colours. So it goes for a
window whose size the GPU can't encode, and for a GPU whose encoder doesn't take the buffers windows
are drawn into. The log's `fetched for it` counts these frames.

FFmpeg gives the GPU's encoders another bitrate only with a full picture (a keyframe), which for a
big, detailed window can be a second's worth of data. So the bitrate follows the connection only when
it has been well off for a while (2 s of motion to lower it, 5 s to raise it, 20 s after it was
lowered), and only if the video uses what it has, or sends more than it should. If data queued on the connection
meanwhile, little may have got through because the connection held it back: then it's lowered anyway,
to about 85 % of what did get through. x264 changes it as it runs.

A big game or video (over 1.6 MP) whose bitrate falls below 0.03 bits per pixel goes on at half its
width and height until the bitrate is raised again (`softer` in `src/picture/bitrate.rs`): the full
picture that comes with the fall is about a third as big, just when the connection has no room for
it. Not with Motion at *Prefer sharpness*.

## Quality

`stream.quality` says how much video may use, if the link has it:

| Level | Bits per pixel | 2560×1440 at 60 fps | Big still changes |
|---|---|---|---|
| Automatic | 0.68 (0.3 if the CPU encodes) | 150 Mbit/s | JPEG first, by the link |
| Best | 0.68 | 150 Mbit/s | always lossless |
| High | 0.45 | 100 Mbit/s | JPEG at 90 first |
| Balanced | 0.225 | 50 Mbit/s | JPEG at 80 first |
| Data saver (`low`) | 0.045 | 10 Mbit/s | JPEG at 45 first |

That's for games, videos (apps that say so: content-type) and full-screen windows, which can have a
level of their own (`stream.games_quality`). They get at most three quarters of the link. Other
windows move briefly and are sharpened losslessly when they settle: they get at most 0.2 bits per
pixel (0.12 or 0.3 with Motion at Smoothness or Sharpness) and half the link. No video gets more
than 200 Mbit/s.

## Games, videos and full screen

These can also have a frame rate, a resolution, a codec and a bandwidth limit of their own, each the
same as everything else's until it's changed: Settings → Streaming → Games, videos and full screen,
or [Game settings](../guide/windows.md#game-settings) over the game (Super+G), in each browser. The page sends them as `games` in its `stream` message; the server has no defaults
for them (only for the quality). "Games" are full-screen windows, and windows whose app says it shows
a game or a video (`Win::is_game`).

Their resolution is about full-screen windows only: the share of the pixels Resolution (below)
leaves that they're sent with. The app isn't told, so a game goes on as it was; its frames are drawn
smaller before they're encoded, and the page enlarges them, sharply if it's set to.

## Motion

Settings → Streaming; the default for every browser is there too, under Defaults. Full-screen windows (games)
aren't affected, but for the last row's last point.

| Choice | What it does |
|---|---|
| Prefer smoothness | switches to video after two quick big changes, on 2× screens sends big windows (over about 1.6 MP) at half resolution while they move, and waits a little longer before sharpening |
| Balanced | the default |
| Prefer sharpness | uses video only for lasting motion (sooner where the connection can't keep up with still pictures), at a higher bitrate, sharpens sooner, and never halves a game's size on a slow connection |

## Resolution

Settings → Streaming, per browser (`stream.resolution`): the share of the screen's pixels windows
are sent at, 25 % to 100 %; 50 % is a quarter of the data, a little softer. Down to 1× (50 % on a 2×
screen) apps draw at that scale. Below 1× they still draw at 1× and their frames are scaled down
(averaged) before they're sent: apps get scales below 1 wrong (VSCode drew itself small, and its
clicks were off).

### Full-screen windows with fewer pixels

A full-screen window with fewer pixels than the screen (a game set to a lower resolution, one that
started before the resolution was raised, a film) is sent at its own size, and the page enlarges it:
enlarged before, it would cost more to encode and send and show no more (`frame::own_scale`).

### Sharp upscaling

Settings → Streaming, per browser (`stream.sharp_upscaling`); on by default. A full-screen window
that has been video for about three seconds and has fewer pixels than the screen (the resolution
above, or its own) is enlarged with AMD's FSR 1 (`web/packages/client/src/enlarge.js`, in WebGL),
until it leaves full screen. Other windows are enlarged by the browser, softly: text would look
sharpened. The browser does it for games too without WebGL 2, or where FSR takes over 4 ms a picture
(tried as it starts).

## Window resizing

Settings → Streaming; the default for every browser is there too, under Defaults (`stream.resize`). Each new
size means a redraw and a full frame at that size, so resizing live trails the pointer on a slow
link.

| Choice | When the app is told its size |
|---|---|
| Automatic (the default) | live on this machine, in the kiosk, and when the round trip is 10 ms or less without congestion; when paused otherwise |
| Live | every size as you drag |
| When paused | once the pointer has stood still for 250 ms, and on release |
| On release | only then |

Until the app has drawn the size shown, the window shows its last frame stretched to that size,
dimmed, with the app's icon. WebDE's own windows (Settings) always resize live.

Maximized, snapped and full-screen windows follow the desktop's size. When it changes (the browser's
window is resized), they're told live too, or else once it has held still for 150 ms. If only the
height changes, by up to 80 px, it has to last 700 ms: that's most often a browser in full screen
sliding its bar in and out as the pointer touches the top edge.

## Flow control

### Frames in flight

A window has only a few frames in flight; the browser acknowledges each, and apps get their frame
callbacks as acknowledgements come in, so they render at what the link and the browser can show.
Games and videos (full-screen windows, and those that say so) aren't held back that way: they draw
on at the screen's rate, and frames the link has no room for aren't sent, only the newest.

### Measuring the link

The link's capacity is measured from how fast big frames arrive (a high percentile of the last 10
s); one that arrives at once counts as having taken 2 ms, so the fastest links show as at least that
fast. The base latency comes from a small message before a frame, twice a second. While nothing
queues, the estimate falls slowly: a frame that's late now and then isn't a slower link. A round
trip starts when a frame is handed to the connection (encoding time isn't the network's), and time
the browser spends decoding isn't counted either, so a slow decoder lowers the frame rate rather
than the picture quality.

### Congestion

The link is congested when round trips exceed the base latency by more than the frames' own size and
the link's usual unevenness explain, and even the least of the last half second's did, for over 150
ms (Wi-Fi's brief spikes and a mobile link's swings don't count; the usual unevenness is how far
small messages sent while nothing else is on the way come back late, three times in four, over 30
s). While it isn't congested the estimate is never below what just got through, so a link that
answers unevenly isn't taken for a slow one, and up to 30 frames may be in flight, a half-second's
worth on a train. Then fewer frames are in flight and they're planned smaller. What got through just
before is remembered: for a while no more than 85 % of that is planned with, rising by 4 % a second,
and half as fast each time the link chokes again at about the same rate. If it chokes with much less
(under 70 %), it got slower, and the rise starts at 4 % again: so a bad spell, in which a link chokes
many times in a few seconds, is left behind about half a minute after it ends. If data had flowed for less than 2 seconds, that's
only a guess (TCP starts slowly, so data queues on a fast link too): it's dropped as soon as a
window's share of it (40 %) gets through for a second without a queue. What gets through is counted
over the last second, or since data began to flow if that's less (at least 250 ms): a scroll that
began 0.4 s ago hasn't had a second to send. The session's log says at `debug` when data queues, with
what got through and what's planned with.

## Pacing

An app is told to draw its next frame (frame callback) as soon as its frame arrives, like a
display's vsync, if another frame may follow in flight and a frame interval has passed: drawing and
WebDE's work overlap instead of taking turns. Frames in flight follow the actual round trip (with
Wi-Fi's variation), at least three. A window sent as video skips the exact pixel comparison while
composing.

### Even pictures

An uneven connection delivers video in bunches. While two pictures come for one refresh of the
screen more than about twice a second, the page shows one per refresh and keeps up to two for the
next ones, so they're seen up to two refreshes later (about 15 ms on average). On an even connection
each is drawn as it comes.

### Frames apply whole

A frame's regions are drawn together once all are decoded, and a window's new size and position take
effect with the frame drawn at that size (no tearing while scrolling, no stretched flashes while
resizing).

## Hidden windows

Hidden windows (minimized, or under a maximized or fullscreen window) aren't streamed: their changes
add up and go out when they show again. Their apps are told to draw at most once a second and, with
xdg-shell 6, that they're suspended, so a music player in the background doesn't keep redrawing at
60 fps.

## In the browser

Decoding and drawing happen in a worker (`web/packages/client/src/net-worker.js`) on
`OffscreenCanvas`es, off the page's main thread.

If the browser decodes video too slowly (over 25 ms a frame, seen in Firefox on some systems), a
notice says so; Chromium-based browsers decode with the GPU.

## Measurements

Measured on a 1080p animation (localhost): before, 14 fps at ~22 MiB/s; now 60 fps at ~1 MiB/s.
Scrolling GNOME Files maximized on a 2× screen over a throttled 60 Mbit/s link with Wi-Fi-like
jitter: 1.5–3.8 MiB/s and congestion flagged before; ~0.5 MiB/s settled, no congestion, after (~0.25
MiB/s at 1×). Touchpad-style scrolling: 60 fps at 1×; at 2× 40–60 fps (Files' own drawing at
2560×1512 is then the limit), ~0.3 MiB/s with *Prefer smoothness*. Busy UI (gtk3-widget-factory with
spinners): 1.5 MiB/s → 60 KiB/s. Over a 4 Mbit/s link with 60 ms latency the same animation runs at
~60 fps within the link.
