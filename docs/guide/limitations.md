# Known limitations

What doesn't work, or works differently than on an ordinary desktop, by topic.

## Security

A logged-in browser controls the desktop and can run programs as you. WebDE listens only on the
server itself by default; open it to a network you trust (your LAN, or a [VPN](vpn.md)), never
straight to the internet. What protects it: [Protections](logging-in.md#protections).

## Browser and keyboard

- macOS and the browser keep some shortcuts: Cmd+Q, Cmd+Tab, Cmd+Space, and Cmd+W/T/N outside full
  screen (Chromium-based browsers hand over more in full screen).
- Pointer lock: the browser grants it only after a click in the window, and Esc always releases it;
  the game gets the pointer back on the next click or key press.
- IME: in apps that don't say what text is around their caret (X11 apps, terminals), the browser's
  input method can't correct words that are there already or go by them.

## Sessions and windows

- Moving an app to another session restarts it: Wayland and X11 apps can't migrate between
  compositors while running.
- A session shows in one tab at a time (no shared viewing), but for
  [windows in their own tabs](windows.md#a-window-in-its-own-browser-tab).
- Popup grabs are simplified (outside clicks are detected by the browser).
- Wayland apps are told a screen up to 15 pixels smaller than it is, a multiple of 16 each way,
  because Proton 11 can end a game otherwise. Windows still get all of it. Only Wine's own full
  screen (`PROTON_ENABLE_WAYLAND=1`) goes by the screen's size: it has a thin black edge.
- GTK3 ignores the toplevel size hint, so some GTK3 apps open larger than the viewport.
- Terminal apps from the app menu (`Terminal=true`) are started in the terminal chosen under
  [the apps assistants use](assistants.md), else in the first of foot, kitty and other common ones that's
  installed. An app pinned before keeps the terminal it was pinned with.

## GPUs

- `nix run` on systems other than NixOS brings drivers for AMD and Intel only: see
  [Without NixOS](install.md#without-nixos).
- Without video encoding on the GPU, it copies every frame sent to memory, and the CPU converts its
  colours and encodes it. Games run, but a 4K window costs a lot of CPU.
- Video encoding on the GPU is tested on AMD only; Intel should work the same way.
- **NVIDIA** isn't tested. Video should be encoded by the GPU through Vulkan Video, which takes a
  recent driver; without it, the CPU does it. With `--log-level debug`, the session's log says which it is:
  `Vulkan H.264 encoder`, or `Vulkan encoder unavailable` and why. [Reports](logs.md) are welcome,
  working or not.
- Explicit sync isn't tested on NVIDIA's driver (no hardware here); readback still goes through
  GBM/EGL, which NVIDIA supports on recent drivers.

## Sound

- An app that uses PipeWire directly may play
  on the server's own speakers for an instant, until its stream is moved to the session's; JACK apps
  aren't moved at all.
- With [another device's speakers](meetings.md), that device plays all of the session's sound, not one
  app's.

## Camera

- Apps see a [PipeWire camera](meetings.md#what-apps-need): those that only know `/dev/video0` have
  none, and Firefox needs a setting. WebDE adds no kernel modules to make one.
- It's 1280×720 at up to 30 pictures a second, whatever the real camera can do.

## Screen sharing

- What's shared comes [from the browser](meetings.md#share-your-screen): a screen, window or tab of the
  device you're on. A single window of the session can't be chosen, and its sound isn't shared.
- Each time, the browser asks again: it doesn't let a page remember the choice.

## Clipboard, drag and drop

- Clipboard: text (formatted too) and PNG cross to and from the browser. Files can be pasted from your
  device into apps; the other way they're [a download](other-devices.md#files-between-the-device-and-apps),
  as browsers can't put files on the clipboard. Primary selection (middle-click) stays between host apps.
- An X11 app can't be given more than 16 MB in one drop. (Files don't count: apps get their names.)
- Dragging with a pen in an X11 app doesn't reach Wayland apps; with a mouse or a finger it does.

## X11 apps

- Those that know nothing of scales come out small on a screen with one (Wine, xterm): see
  [X11 apps and the screen's scale](../reference/x11.md#the-screens-scale).
- An open X11 menu isn't closed by clicking a web element or a Wayland window (X only sees clicks on
  X windows).
- X11 screen capture sees only X11 windows.
- A keyboard grab gives the keyboard to windows that place themselves (launchers like rofi or dmenu,
  menus), also while a Wayland window has it, until they let go or the user goes to another window.
  An ordinary window has the keyboard only while it's in front, and WebDE's own shortcuts always
  work, whatever an app grabs.
- X picks the window for pointer input from its own stacking order, so the X11 window under the
  pointer is raised in X (not on screen) as the pointer enters it.
- There's no `_NET_WM_PING` hang detection.
- Old XEmbed tray icons (X11 apps that embed a window in the tray) aren't shown.
