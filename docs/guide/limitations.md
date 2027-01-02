# Known limitations

This page lists what doesn't work, or works differently than on other desktops, by topic.

## Security

A logged-in browser controls the desktop and can run programs as you. By default, WebDE is only
available on the server itself. Only make it available on a network you trust, such as your LAN or a
[VPN](vpn.md), and never directly on the internet. For the measures that protect it, see
[Protections](logging-in.md#protections).

## Browser and keyboard

- **Reserved shortcuts:** macOS and the browser keep some shortcuts for themselves: Cmd+Q, Cmd+Tab
  and Cmd+Space, and also Cmd+W, Cmd+T and Cmd+N outside full screen. Chromium-based browsers pass
  more shortcuts to apps in full screen.
- **Mouse capture:** the browser only captures the mouse after a click in the window, and Esc always
  releases it. The game gets the mouse back at the next click or key press.
- **Input methods (IME):** X11 apps and terminals don't report the text around the cursor. In these
  apps, the browser's input method can't correct existing words or use them for suggestions.

## Sessions and windows

- **Moving an app to another session restarts it.** Wayland and X11 apps can't move to another
  compositor while they're running.
- **A session can only be shown in one tab at a time**, so several people can't view it together.
  The exception is [windows in their own tabs](windows.md#a-window-in-its-own-browser-tab).
- **Pop-up menus:** the browser detects clicks outside a menu, so popup grabs are simplified.
- **Screen size:** Wayland apps are told that the screen is up to 15 pixels smaller than it is, a
  multiple of 16 in each direction, because Proton 11 can otherwise end a game. Windows still use
  the full size. Only Wine's own full screen (`PROTON_ENABLE_WAYLAND=1`) uses the reported size,
  which leaves a thin black edge.
- **GTK 3 apps** ignore the suggested window size, so some open larger than the screen.
- **Terminal apps** in the app menu (`Terminal=true`) open in the terminal chosen under [Preferred
  apps](assistants.md#preferred-apps) for assistants. If none is chosen, they open in the first
  common terminal that's installed, starting with foot and kitty. Apps you pinned earlier keep the
  terminal they were pinned with.

## GPUs

- **With Nix on other systems:** `nix run` only provides drivers for AMD and Intel. See
  [the Nix package on other systems](install.md#the-nix-package-on-other-systems).
- **Without video encoding on the GPU,** every frame is copied to memory, and the processor converts
  its colours and encodes it. Games run, but a 4K window uses a lot of processor time.
- **Tested hardware:** video encoding on the GPU has only been tested on AMD. Intel should work the
  same way.
- **NVIDIA** hasn't been tested. The GPU should encode video through Vulkan Video, which requires a
  recent driver. Otherwise, the processor encodes it. To see which one is used, play a
  video and look under **Video encoder** in Settings → Streaming. If it isn't Vulkan, the session's
  log says `Vulkan encoder unavailable` and the reason. [Reports](logs.md#bug-reports) are welcome, whether it works or
  not.
- **Explicit sync** hasn't been tested with NVIDIA's driver either. Copying frames uses GBM and EGL,
  which recent NVIDIA drivers support.

## ARM

Support for 64-bit ARM computers is experimental. The packages are built and tested without a graphics
card, and WebDE has only been used on one such computer, a MacBook Air (M3) with Arch Linux ARM.

- **Video encoding on Apple's chips:** windows with a lot of movement can freeze or get slow, because of
  [a bug in the driver](https://github.com/aurora-silicon/linux/issues/9287). In Settings → Streaming,
  choose the software encoder.
- **Steam and most games** are only made for PCs, so they don't run on ARM by themselves.

## Sound

- Apps that use PipeWire directly may play on the server's own speakers for a moment, until their
  sound is moved to the session. JACK apps aren't moved at all.
- If you use [another device's speakers](meetings.md), they play all of the session's sound. You
  can't choose them for a single app.

## Camera

- Apps see a [PipeWire camera](meetings.md#what-apps-need). Apps that only support `/dev/video0`
  don't see it, and Firefox needs a setting. WebDE doesn't use kernel modules to provide a camera
  device.
- The camera's picture is always 1280×720 at up to 30 frames a second, regardless of what your
  camera supports.

## Screen sharing

- The shared picture comes [from your browser](meetings.md#share-your-screen): a screen, window or
  tab of the device you're using. You can't share a single window of the session, and sound isn't
  shared.
- The browser asks what to share each time, because it doesn't let pages remember the choice.

## Clipboard, drag and drop

- **Clipboard:** text, including formatted text, and PNG pictures can be copied in both directions
  between the browser and apps. You can paste files from your device into apps. In the other
  direction, files are [downloaded](other-devices.md#files-between-the-device-and-apps), because
  browsers can't put files on the clipboard.
- **Middle-click paste** (the primary selection) only works between apps in the session.
- **X11 apps** can receive at most 16 MB in one drop. This doesn't limit files, because apps only
  receive their names.
- **Pens:** dragging with a pen from an X11 app to a Wayland app doesn't work. It does with a mouse
  or a finger.

## X11 apps

- **Small apps:** X11 apps that don't support scaling, such as Wine and xterm, look small on a
  screen with scaling. See [X11 apps and the screen's scale](../reference/x11.md#the-screens-scale).
- **Open menus:** clicking a part of the page or a Wayland window doesn't close an open X11 menu,
  because X11 only detects clicks on X11 windows.
- **Screen capture:** X11 screen capture only sees X11 windows.
- **Keyboard grabs:** windows that position themselves, such as menus and launchers like rofi and
  dmenu, can take the keyboard even while a Wayland window has it. They keep it until they release
  it or you switch to another window. An ordinary window only has the keyboard while it's in front.
  WebDE's own shortcuts always work.
- **Window order:** X11 decides which window receives the mouse from its own window order. When the
  pointer enters an X11 window, WebDE therefore raises that window within X11. This isn't visible on
  the screen.
- **Hanging apps** aren't detected (`_NET_WM_PING`).
- **Old tray icons** (XEmbed, where an X11 app embeds a window in the tray) aren't shown.
