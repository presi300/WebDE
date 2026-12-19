# Camera and screen sharing

How a browser's camera and screen reach the session's apps. Using them:
[Meetings](../guide/meetings.md#the-camera).

## The session's camera

Each session offers one camera in the server's PipeWire (`Video/Source`, `media.role=Camera`, named
`webde_<socket>_camera`, "WebDE camera" to people): 1280×720, 30 pictures a second, YUY2. It's there
from the session's start to its end, so a meeting finds it without a reload and goes on when another
camera is chosen. If PipeWire isn't there or restarts, WebDE tries again every 5 s. `session.camera`
turns it off, for sessions started afterwards.

The server's PipeWire is shared by all that run on it: apps outside the session see the camera too, as
they'd see one plugged in. WebDE loads no kernel module, so there's no `/dev/video` device.

There's one format only, so several apps can use the camera at once: PipeWire gives them all the same.
YUY2 is what most webcams send, so apps know it; OBS can't use I420. Each picture has a header (its
time and number), which Chromium 152 crashes without.

## The pictures

1. An app starts using the camera. PipeWire tells the session, which asks the chosen page for
   pictures (the `camera` [message](wire-protocol.md#sound-media-and-camera)): the desktop's, or that of
   a [device that shares its own](sound.md#from-another-device). Until then no camera runs.
2. The page opens the camera and compresses it with WebCodecs: H.264, or VP8 where the browser can't,
   at 2.5 Mbit/s. Pictures the encoder has no time for are skipped, not queued.
3. The session decompresses them (FFmpeg), fits them into 16:9 with black bars, and gives each to
   PipeWire as it comes. A damaged one makes it ask for a key picture.
4. When the last app stops, the page is told to stop, and switches the camera off.

With no camera chosen, apps get black, and the page offers to use this device's.

## Whether an app may

Apps ask through the desktop portal, which asks WebDE's backend
([Access](dbus.md#permission-questions)). Chromium-based browsers and Electron apps use the portal only
with `--enable-features=WebRtcPipeWireCamera`, which WebDE adds to the commands it starts, also to a
switch of that name already there. It knows the browsers by name, and an Electron app by its code,
`resources/app.asar`: next to the program, named in the script that starts it, or in the Flatpak's
files.

## Screen sharing

An app asks through the ScreenCast portal ([its backend](dbus.md#screen-sharing)). The page asks the
user, and the browser (`getDisplayMedia`) which screen, window or tab. The session makes a PipeWire
node for it (`Stream/Output/Video`, `webde_<socket>_screen_<id>`, BGRx, up to 1920×1080) and gives the
app its id. Nothing is drawn or sent twice: sharing the WebDE tab sends back what the browser already
shows.

The pictures travel as the camera's do, at up to 6 Mbit/s, while the app takes them. Three things
differ:

- A screen that stands still gives no new pictures. The page sends the last one again a few times,
  each sharper than the one before, and the session repeats the last to the app.
- Its size is fixed when sharing starts; a window resized later is fitted into it.
- The page is told [the whole list](wire-protocol.md#sound-media-and-camera) of what's shared, on every
  change and when it connects. It stops what isn't in it, and gives back what it doesn't have: after a
  lost connection sharing goes on, after a reload it ends.

## Which device an app's streams use

Apps aren't given `PIPEWIRE_NODE`, which would send their sound to the session: it would point their
video streams at a sound device too, and they'd find neither the shared screen nor the chosen camera.
[Their sound](sound.md#the-sessions-devices) is moved instead.
