# Camera

How a browser's camera reaches the session's apps. Using it: [Meetings](../guide/meetings.md#the-camera).

## The session's camera

Each session offers one camera in the server's PipeWire (`Video/Source`, `media.role=Camera`, named
`webde_<socket>_camera`, "WebDE camera" to people): 1280×720, 30 pictures a second, I420. It's there
from the session's start to its end, so a meeting finds it without a reload and goes on when another
camera is chosen. If PipeWire isn't there or restarts, WebDE tries again every 5 s. `session.camera`
turns it off, for sessions started afterwards.

The server's PipeWire is shared by all that run on it: apps outside the session see the camera too, as
they'd see one plugged in. WebDE loads no kernel module, so there's no `/dev/video` device.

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
([Access](dbus.md#permission-questions)). Chromium-based browsers use the portal only with
`--enable-features=WebRtcPipeWireCamera`, which WebDE adds to the commands it starts, also to a switch
of that name already there.
