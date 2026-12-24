# Meetings: camera, microphone, speakers and screen sharing

You can use the camera, microphone and speakers of one device in a session that's open on another.
For example, you can join a meeting on your desktop computer with your laptop's camera and the
earbuds connected to it. This page explains how to do that, what apps need to see a camera, and how
to share your screen.

## Share the device

1. On the laptop, open WebDE and log in. In the list of sessions, click **Share this device**. If a
   session is already open there, go to Settings → Sound → **Share with another device** instead.
2. Enter a name, and choose which microphone, speakers and camera to share. Earbuds connected to the
   laptop appear in these lists too.
3. Click **Start sharing**, and allow the microphone and the camera if the browser asks.

Nothing is sent until a session uses the device. The page then shows which session it is.

Keep the page open, because closing it stops sharing. You can use other tabs and apps in front of
it.

The microphone and the camera require [HTTPS](other-devices.md#https).

## Use it in a session

On the desktop computer, open the sound menu in the bar or Settings → Sound. The laptop appears at
the top. Choose **Use** to use everything it shares, and **Stop using** to switch back.

Below it, you can choose the **Speakers**, **Microphone** and **Camera** separately: **This
device**, the laptop, or **Off**. If possible, use the speakers and the microphone of the same
device. Otherwise, the microphone may pick up the speakers, and others in the meeting hear an echo.

The bar shows **Microphone on** while a microphone is on, and **Camera on** while an app uses the
camera.

## The camera

Every session provides one camera to apps, called **WebDE camera**. It shows the camera you chose
under **Camera**. You can change this during a meeting. If you choose **Off**, the picture is black.
Your actual camera only runs while an app uses it.

WebDE asks for your permission the first time an app wants to use the camera, and remembers the
answer. To be asked again, go to Settings → Sound → **Camera permissions** and choose **Ask again**
next to the app. Apps that don't identify themselves, such as browsers that aren't Flatpaks, share
one permission. Browsers also ask separately for each website.

### What apps need

The camera uses PipeWire. It requires PipeWire and xdg-desktop-portal on the server, and an app that
supports PipeWire cameras:

| App | What to do |
|---|---|
| Chromium, Chrome, Brave, Edge, Vivaldi | Nothing. WebDE starts them with the required option (`--enable-features=WebRtcPipeWireCamera`). If the browser was already running, restart it. |
| Firefox | Open `about:config`, set `media.webrtc.camera.allow-pipewire` to `true`, and restart Firefox. |
| Electron apps (Fluxer, Element, Discord, Slack and others), including Flatpaks | Nothing. WebDE starts them with Chromium's option. If the app was already running, even if only in the tray, quit it and start it again. Tested with Fluxer. An app that sets Chromium's features itself may ignore the option. |
| OBS Studio | Add a **Video Capture Device (PipeWire)**, and choose "WebDE camera" and its format. |
| Other apps that use the camera portal | Nothing. |
| Apps that open `/dev/video0` directly | Not supported. These apps don't see the camera. |

## Share your screen

Start sharing in the meeting app as usual. WebDE tells you which app is asking. Click **Choose what
to share**, and your browser asks which screen, window or tab of your device to share:

- To share the whole session as you see it, choose **the WebDE tab**. Firefox can't share tabs, so
  choose its window instead.
- You can also choose another tab, a window or a screen of the device you're using.

To stop, click **Stop sharing** in the bar. Sharing also ends when the app stops it, or when you
reload the WebDE tab.

Screen sharing requires HTTPS, a browser on a computer (phones can't share their screen), and
PipeWire and xdg-desktop-portal on the server. Apps that can only share X11 screens see X11 windows
at most.

### Full screen while you share the WebDE tab

While you share the WebDE tab, Chromium-based browsers don't let the page go full screen, and leave
full screen if it's on. You can use the browser's own full screen instead:

1. Click **Full screen** in the quick settings.
2. Within 10 seconds, press F11, or Control+Command+F on a Mac.

Do the same to leave full screen. The browser's message about sharing stays at the top, and the
browser keeps shortcuts such as Ctrl+W for itself. To use WebDE's normal full screen, share the
whole screen instead of the tab.

## When the connection is lost

If the laptop goes to sleep or loses its network, sound plays on the desktop computer again, and the
microphone and the camera turn **off**. A notice tells you this, with a button to use the desktop
computer's own microphone. If the laptop is back within a minute, the session uses it again as
before.

## Good to know

- Only one session can use a shared device at a time.
- The laptop plays all of the session's sound, not only the meeting.
- A shared screen is sent at up to 1920×1080 and 30 frames a second, without sound. On a slow
  connection, the frame rate drops, but the picture isn't delayed.
- Bluetooth earbuds play at a lower quality while their microphone is on. This is a limitation of
  Bluetooth. To avoid it, use the laptop's own microphone with the earbuds.
- Sound and picture travel [twice](../reference/sound.md#from-another-device): from the server to
  the laptop, and back. You won't notice this on a home network.
