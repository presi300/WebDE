# Meetings: camera, microphone, speakers and screen sharing

Use a laptop's camera, microphone and speakers, or the earbuds connected to it, in a session that's
open on your desktop computer: for a meeting, for example. This page also covers the camera of the
device you're on, what apps need to see one, and sharing your screen.

## Share the device

1. On the laptop, open WebDE and log in. In the list of sessions, click **Share this device**. (If a
   session is open there: Settings → Sound → **Share with another device**.)
2. Give it a name, and choose what it shares: the microphone, the speakers and the camera, and which
   ones. Earbuds connected to the laptop are in these lists too.
3. Click **Start sharing**, and allow the microphone and the camera if the browser asks.

Nothing is recorded yet. The page says when a session uses the device, and which one. Keep it open:
closing it stops sharing. Another tab or app may be in front of it.

The microphone and the camera need [HTTPS](other-devices.md), as always.

## Use it in a session

On the desktop computer, open the sound menu in the taskbar or Settings → Sound. The laptop is at the
top: **Use** takes everything it shares, and **Stop using** gives it back.

**Speakers**, **Microphone** and **Camera** below it can be changed one by one: **This device**, the
laptop, or **Off**. Keep the speakers and the microphone on the same device if you can. Otherwise the
microphone may pick up what the speakers play, and the others in the meeting hear an echo.

While a microphone is on, the taskbar says **Microphone on**; while an app uses the camera,
**Camera on**.

## The camera

Every session has one camera for apps, called **WebDE camera**. It shows what you chose under
**Camera**, also when you change that during a meeting, and black when it's **Off**. The chosen
camera only runs while an app uses it.

The first time an app wants it, WebDE asks whether it may. The answer is kept: Settings → Sound lists
the **Apps that asked for the camera**, and **Ask again** there forgets one's answer. Apps that don't
say who they are, such as browsers that aren't Flatpaks, share one answer; the browser's own question
for each website comes on top.

### What apps need

The camera is a PipeWire one, so it needs PipeWire and xdg-desktop-portal on the server, and an app
that can use such cameras:

| App | What to do |
|---|---|
| Chromium, Chrome, Brave, Edge, Vivaldi | nothing: WebDE starts them with the setting it takes (`--enable-features=WebRtcPipeWireCamera`). One that was running already has to be started again |
| Firefox | open `about:config`, set `media.webrtc.camera.allow-pipewire` to `true`, and restart it |
| other apps that use the camera portal | nothing |
| Electron apps (Fluxer, Element, Discord, Slack…), also as Flatpaks | nothing: WebDE starts them with Chromium's setting. One that was running already, also just in the tray, has to be quit and started again. Tried with Fluxer. An app that sets Chromium's features itself may drop the setting |
| OBS Studio | add a **Video Capture Device (PipeWire)**, and choose "WebDE camera" and its format |
| apps that open `/dev/video0` themselves | they don't see it |

## Share your screen

Share the screen in the meeting app as usual. WebDE says which app asks; click **Choose what to
share**, and your browser asks which screen, window or tab of this device:

- **this WebDE tab**: the whole session, as you see it (not in Firefox, which shares no tabs: pick
  its window);
- another tab, a window or a screen of the device you're on.

While the WebDE tab itself is shared, Chromium doesn't let the page go full screen, and ends it if it
was. Its own full screen still works: click **Full screen** in the quick settings, then press F11
(Control+Command+F on a Mac) within 10 seconds; the same again leaves it. Chromium's strip that says
the tab is shared stays at the top, and the browser keeps shortcuts such as Ctrl+W. To keep WebDE's
usual full screen, share the whole screen instead of the tab.

The taskbar says **Sharing your screen: stop** until you click it or the app ends it. Reloading the
WebDE tab ends it too.

This needs HTTPS, a browser on a computer (phones can't share theirs), and PipeWire and
xdg-desktop-portal on the server. Apps that only share X11 screens see X11 windows at most.

## When the connection is lost

If the laptop goes to sleep or loses its network, the sound comes back to the desktop computer, and
the microphone and the camera go **off**. A notice says so, and has a button to use the desktop's own
microphone. If the laptop is back within a minute, it's used again as before.

## Good to know

- One session at a time can use a device.
- What's shared goes up to 1920×1080 at 30 pictures a second, without its sound. On a slow connection
  there are fewer pictures, not older ones.
- The laptop plays everything the session plays, not only the meeting.
- Bluetooth earbuds play in lower quality while their microphone is on. That's Bluetooth, not
  WebDE: use the laptop's own microphone with the earbuds to avoid it.
- Sound and picture take [two trips](../reference/sound.md#from-another-device): from the server to
  the laptop and back. On a home network you won't notice.
