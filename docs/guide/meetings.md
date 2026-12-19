# Another device's microphone and speakers

Use a laptop's microphone and speakers, or the earbuds connected to it, in a session that's open on
your desktop computer: for a meeting, for example.

## Share the device

1. On the laptop, open WebDE and log in. In the list of sessions, click **Share this device**. (If a
   session is open there: Settings → Sound → **Share with another device**.)
2. Give it a name, and choose what it shares: the microphone, the speakers, or both, and which ones.
   Earbuds connected to the laptop are in these lists too.
3. Click **Start sharing**, and allow the microphone if the browser asks.

Nothing is recorded yet. The page says when a session uses the device, and which one. Keep it open:
closing it stops sharing. Another tab or app may be in front of it.

The microphone needs [HTTPS](other-devices.md), as always.

## Use it in a session

On the desktop computer, open the sound menu in the taskbar or Settings → Sound. The laptop is at the
top: **Use** takes everything it shares, and **Stop using** gives it back.

**Speakers** and **Microphone** below it can be changed one by one: **This device**, the laptop, or
**Off**. Keep both on the same device if you can. Otherwise the microphone may pick up what the
speakers play, and the others in the meeting hear an echo.

While a microphone is on, the taskbar says **Microphone on**.

## When the connection is lost

If the laptop goes to sleep or loses its network, the sound comes back to the desktop computer and
the microphone goes **off**. A notice says so, and has a button to use the desktop's own microphone.
If the laptop is back within a minute, it's used again as before.

## Good to know

- One session at a time can use a device.
- The laptop plays everything the session plays, not only the meeting.
- Bluetooth earbuds play in lower quality while their microphone is on. That's Bluetooth, not
  WebDE: use the laptop's own microphone with the earbuds to avoid it.
- The sound takes [two trips](../reference/sound.md#from-another-device): from the server to the
  laptop and back. On a home network you won't notice.
