<!-- covers: docs/guide/meetings.md -->

# Join a meeting

Your meeting app runs on the server, and uses the microphone and camera of the device in front of you.

## Turn on the microphone and the camera

1. In WebDE, click the speaker in the bar, and turn on **Microphone**. Allow it in the browser.
2. Start the meeting. When the app wants the camera, WebDE asks whether it may have it.
3. In the app, choose **WebDE camera** if it lets you choose.

The bar shows **Microphone on** and **Camera on** for as long as an app can hear or see you.

> [!TIP]
> Firefox needs one change first, for the camera: open `about:config` in it, set `media.webrtc.camera.allow-pipewire` to
> `true`, and start it again.

## Share your screen

1. Start sharing in the meeting app, as usual.
2. WebDE tells you which app is asking. Click **Choose what to share**.
3. Your browser asks what to show. For your WebDE desktop, choose **the WebDE tab**. In Firefox, choose its window.

To stop, click **Stop sharing** in the bar.

<details>
<summary>Full screen ends while I share</summary>

Chrome and Edge don't let a tab that's being shared go full screen. Share the whole screen instead. Or click **Full screen**
in the quick settings, and press F11 within 10 seconds (Control+Command+F on a Mac).

</details>

## Use your laptop's camera with the big computer

You sit at a computer without a camera, and your laptop is next to it? WebDE can use the laptop's camera, microphone and
speakers, and the earbuds connected to it.

**On the laptop:**

1. Open WebDE, and click **Share this device** in the list of sessions.
2. Give it a name, and choose what to share.
3. Click **Start sharing**, and keep the page open.

![The page that shares a device, with its name, microphone, speakers and camera](../images/share-device.webp)

**On the computer:** open **Settings → Sound**, and click **Use** next to the laptop.

Nothing is sent before that. To go back, click **Stop using**.

<details>
<summary>Others hear an echo</summary>

Use the speakers and the microphone of the same device. Otherwise the microphone picks up the speakers.

</details>

<details>
<summary>The laptop goes to sleep during a meeting</summary>

The sound plays on the computer again. The microphone and camera turn off, and WebDE tells you. If the laptop is back within
a minute, all goes on as before.

</details>

<details>
<summary>My earbuds sound worse during a meeting</summary>

That's how Bluetooth works when their microphone is on. Use the laptop's own microphone with the earbuds.

</details>

## An app doesn't find the camera

| App | What to do |
|---|---|
| Chrome, Edge, Brave, Vivaldi | If it was open already, close it and start it again. |
| Discord, Slack, Element and the like | Quit it completely, also near the clock, and start it again. |
| OBS Studio | Add a **Video Capture Device (PipeWire)**, and choose "WebDE camera". |
| Apps that only know `/dev/video0` | They can't use it. |

The server needs PipeWire and xdg-desktop-portal. Most desktop systems have both.

<details>
<summary>I didn't allow the camera, and now it doesn't ask again</summary>

Go to **Settings → Sound → Camera permissions**, and click **Ask again** next to the app.

</details>

<details>
<summary>Good to know</summary>

- The microphone and camera only work if WebDE's address begins with `https://`, or on the server itself.
- The camera's picture has 1280×720 pixels, and 30 frames a second at most.
- A shared screen has 1920×1080 pixels at most, and no sound.
- You can share a tab, a window or a screen of your device, but not a single window of WebDE.
- One session at a time can use a shared device. It plays all of the session's sound.

</details>

For developers: [meetings in detail](../../docs/guide/meetings.md).
