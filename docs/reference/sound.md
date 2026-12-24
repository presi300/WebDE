# Sound

How apps' sound reaches the browser and its microphone reaches apps. The controls are in
[Sound widget and mixer](../guide/desktop.md#sound-widget-and-mixer).

## The session's devices

Needs PulseAudio or PipeWire with pipewire-pulse, and `pactl`/`parec`/`pacat`, all in the devshell.
Each session creates a virtual sink "WebDE (`<socket>`)" and a virtual microphone; they're removed
when it ends.

- Apps launched from WebDE play into the sink (`PULSE_SINK`) and record from the
  microphone (`PULSE_SOURCE`), which the browser's microphone feeds.
- Apps that pick a device themselves (the sound server's default: cpal, some players and games) or
  use PipeWire directly (mpv, SDL 3) skip those variables. Their new streams are moved to the
  session's devices as they appear, and looked at again for a moment, as the sound server may undo a
  move that early. (A move by hand later on stays.)
- The devices start unmuted (the sound server would otherwise bring back a mute from another
  session), they don't become the server's default speaker or microphone, and WebDE's own streams
  stay on them (its capture never records the server's speakers).

## Sent to the browser

The sink's output is streamed to the page in 10 ms chunks of 48 kHz stereo (silence is not sent) and
played with a jitter buffer: 40 ms ahead, more (up to 500 ms) each time the connection holds sound
up until it runs out, as a lost packet on a lossy link does. 10 s after that it shrinks again, by
10 ms each second: the sound skips ahead where it's quiet, and plays 1 % faster otherwise. While
the connection keeps stalling, it waits longer before it shrinks (up to 160 s). The whole way from an
app to the browser's speakers takes about 80 ms on a good connection.

**Sound quality** (Settings → Streaming, per browser; `stream.sound`) says how it's sent:

| Setting | `stream.sound` | Sent as |
|---|---|---|
| High (the default) | `high` | Opus at 160 kbit/s |
| Standard | `standard` | Opus at 96 kbit/s |
| Low | `low` | Opus at 48 kbit/s |
| Uncompressed | `uncompressed` | PCM, about 1.5 Mbit/s while something plays |

Opus is encoded with FFmpeg's libopus and decoded by the browser with WebCodecs, which needs a
secure page. Without it, or when a browser's decoder keeps failing, the sound comes uncompressed.

## The microphone

It's sent in mono, compressed as the browser's sound quality says: Opus at 64 (High), 40 (Standard) or
24 kbit/s (Low), or as PCM (Uncompressed, about 770 kbit/s while it's on). The browser encodes it with
WebCodecs and the session decodes it with FFmpeg's libopus. It's sent as PCM where either can't, and to a
session that was started before an update brought this. Compressed, it arrives up to 10 ms later, as a
packet holds 20 ms of sound.

## From another device

A device's page (`/?share`) can offer its microphone, speakers and [camera](camera.md) to the sessions
open on other devices ([how to use it](../guide/meetings.md)).

- The page tells the server what it offers. When a session uses it, the page connects to that
  session itself, for sound and the camera only: the session's sound goes there instead of to the
  desktop's page, and its microphone and camera feed the session's.
- A device is used by one session at a time, and a session uses one device. The speakers and the
  microphone can be chosen apart, but together the device's browser can cancel the echo.
- Only a device that offers can be used, and only what it offers. Its browser records nothing until
  a session uses the microphone, and films nothing until an app uses the camera.
- After 5 s without an answer the session plays on the desktop's page again, and the microphone
  and camera stay off: nobody's room should be heard or seen because a laptop went away. The device gets its place back
  if it returns within a minute.

## Volumes

The volumes are the session's. A thread follows `pactl subscribe` and lists the streams on the
session's sink and source (the `mixer` [message](wire-protocol.md#sound-media-and-camera)); the page's
changes (`volume`) are applied with `pactl`.
