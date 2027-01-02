<!-- covers: docs/guide/limitations.md, docs/guide/install.md -->

# What doesn't work yet

WebDE is a beta. This is what you may run into, and what you can do about it.

## Graphics cards

| You have | It works | Video is made by |
|---|---|---|
| **AMD** | yes, WebDE is made on one | the graphics card |
| **Intel** | it should, but hasn't been tested much | the graphics card |
| **NVIDIA** | it should, but hasn't been tested | the graphics card, with a recent driver |
| **none** | yes, more slowly | the processor |

When the processor has to make the video, games run, but a window in 4K keeps it very busy.

To see which one it is, play a video, and look under **Video encoder** in **Settings → Streaming**. If you have an NVIDIA card,
[tell us](https://github.com/presi300/WebDE/issues) how it goes.

## ARM computers as the server

They're experimental. Steam and most games don't run on them. On Apple's chips, moving windows can freeze, because of [a bug in
the driver](https://github.com/aurora-silicon/linux/issues/9287). Under **Settings → Streaming → Video encoder**, choose the one
that uses the processor.

## Desktop and windows

- **One place at a time.** A session can't be open on two devices at once, so two people can't look at it together. Single windows
  [in their own tab](../everyday/windows.md#everything-else-is-in-the-menu) are the exception.
- **Apps can't move between sessions** while they run. WebDE closes them, and starts them again.
- **Some older apps** (GTK 3) open larger than your screen. Maximize them.
- **Terminal programs** in the list of apps open in the first terminal WebDE finds. Choose yours under **Settings → Assistants →
  Preferred apps**.

## Keyboard and mouse

- **Some keys never arrive,** such as Cmd+Q and Cmd+Tab on a Mac. In full screen, Chrome and Edge pass most of them.
- **Esc gives the mouse back** when a game has it. Click in the game to go on.
- **Typing in Chinese, Japanese and similar languages** works, but in terminals and older apps your keyboard can't correct words that
  are there already.

## Sound, camera and screen sharing

- **The camera** only reaches apps that use PipeWire. Firefox needs [a setting](../devices/meetings.md#turn-on-the-microphone-and-the-camera)
  for it.
- **Another device's speakers** play everything, not only one app.
- **A shared screen** comes from your browser, without sound. It asks you each time what to share.
- **Apps for JACK** play on the server's own speakers.

## Older apps (X11)

- **They look small** on a sharp screen if they can't be scaled, such as Wine and xterm. Try turning off **Sharp X11 apps** under
  **Settings → Apps**. They're then larger, but softer.
- **An open menu doesn't close** when you click outside the app. Press Escape.
- **They only see each other** when they record the screen.
- **Very old tray icons** don't appear.

## Games with Proton and Wine

With Wine's own full screen (`PROTON_ENABLE_WAYLAND=1`), a thin black edge can remain. Turn the option off if it bothers you.

For developers: [the full list, with the reasons](../../docs/guide/limitations.md).
