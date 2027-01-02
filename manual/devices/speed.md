<!-- covers: docs/guide/options.md, docs/reference/streaming.md -->

# Make WebDE faster or sharper

WebDE adjusts to your connection by itself. If you still see it stutter or blur, try this, from the top.

## 1. Improve the connection

A network cable makes the biggest difference. With Wi-Fi, use the 5 GHz band, near the router.

## 2. Choose another quality

Open **Quick settings** in the bar. Under **Streaming quality**, choose a lower level if it stutters, and a higher one if
it's blurry while things move. Pictures that stand still are always exact.

| Level | Suits |
|---|---|
| Auto | most people |
| Best | a cable |
| High | fast Wi-Fi |
| Balanced | most other networks |
| Saver | slow connections, or mobile data |

## 3. Send fewer pixels

Under **Settings → Streaming**, lower **Resolution**. At 50 %, WebDE sends about a quarter of the data, and the picture is a
little softer.

![The streaming settings: performance at the top, and the quality below](../images/set-streaming.webp)

**Performance**, at the top of that page, says what slows WebDE down.

These settings only apply to this browser. So your phone can save data, while your computer gets the best picture.

## The other settings there

| Setting | What it's for |
|---|---|
| **Maximum frame rate** | Higher is smoother, and needs more. |
| **Bandwidth limit** | Leaves room for others on the same connection. |
| **Motion** | What counts more while things move: smoothness or sharpness. |
| **Video encoder** | What makes the video on the server: the graphics card, or the processor. Automatic is right, unless one of them has a problem. |
| **Video codec** | HEVC needs less data than H.264, if your browser can play it. |
| **Window resizing** | When apps redraw while you resize them. |
| **Sharp upscaling** | Makes a game with fewer pixels than your screen look crisper. |
| **Games, videos and full screen** | The same settings again, only for these. |

<details>
<summary>It stutters only when I start to scroll, and I'm far from the server</summary>

That's a setting of Linux, and easy to fix: see [Keep scrolling smooth](../start/setup.md#keep-scrolling-smooth).

</details>

<details>
<summary>It's slow on one old device only</summary>

Then the device is the limit, not the connection. Under **Settings → Appearance → Effects**, turn off **Translucent panels**.

</details>

<details>
<summary>It's slow with Tailscale only</summary>

Tailscale sometimes can't connect two devices directly, and sends everything through a server of its own, which is slower. Under
**Settings → Devices & login**, such a device has "relayed through" in its details. It often helps to put one of the two into
another network, or to allow UDP in the router's firewall.

</details>

<details>
<summary>How much data each quality needs</summary>

For a game or a film in full screen at 2560×1440 and 60 frames a second, at most: Best and Auto 150 Mbit/s, High 100,
Balanced 50, Saver 10. Ordinary windows need far less, and a desktop where nothing moves needs almost nothing.

</details>

For developers: [streaming in detail](../../docs/reference/streaming.md).
