# Wayland support

Every Wayland protocol WebDE offers apps, and how it behaves where the protocol leaves room: frame
timing, restored windows, activation, layer shell, sandboxes, GPU buffers and scale. For X11 apps
see [X11 apps](x11.md); for input, [Input and clipboard](input.md); for what apps get over D-Bus,
[D-Bus and portals](dbus.md).

## Supported protocols

| Protocol | What for |
|---|---|
| `wl_compositor`, `wl_subcompositor`, `wl_shm` | windows and their contents |
| `xdg-shell`, `xdg-dialog` | windows, dialogs, pop-ups |
| `wl_output`, `xdg-output` | the screen: the browser's desktop area |
| `wl_seat`, `wl_touch` | keyboard, pointer, touch |
| `xdg-decoration`, `org_kde_kwin_server_decoration` | title bars: see [Decorations](#decorations) |
| `linux-dmabuf` (v4, with feedback), `single-pixel-buffer`, `viewporter`, `alpha-modifier` | buffers |
| `linux-drm-syncobj-v1` | [explicit sync](#explicit-sync) (when the kernel supports syncobj eventfds) |
| `color-representation` | video colours (with a GPU) |
| `fractional-scale` | [scale](#scale) |
| `cursor-shape` | named [cursors](#cursors) |
| `presentation-time`, `fifo`, `commit-timing`, `content-type` | [frame timing](#frame-timing) |
| `xdg-activation` | [bringing a window to the front](#activation) |
| `xdg-foreign` (v2), `xdg-toplevel-icon`, `xdg-toplevel-drag` | [icons, dialogs and pulled-out tabs](../guide/windows.md#icons-dialogs-and-pop-ups) |
| `xdg-session-management` | [windows apps remember](#windows-apps-remember) |
| `wlr-layer-shell` | [layer shell](#layer-shell) |
| `wl_data_device` | [clipboard and drag and drop](input.md#clipboard) |
| `primary-selection` | middle-click paste between the server's apps |
| `ext-data-control`, `wlr-data-control` | clipboard tools like `wl-copy`/`wl-paste` |
| `text-input-v3` | the [browser's input method](input.md#input-methods) |
| `pointer-constraints`, `relative-pointer` | [pointer lock](input.md#pointer-lock) |
| `pointer-gestures` | [touchpad pinch](input.md#touchpad-pinch) |
| `tablet-v2` | [pens](input.md#pens) |
| `keyboard-shortcuts-inhibit` | honoured (the browser only hands over its own shortcuts in full screen) |
| `idle-inhibit`, `ext-idle-notify` | a video player keeps the browser's screen awake (Screen Wake Lock) |
| `xdg-system-bell` | shakes the window |
| `security-context` | [sandboxed apps](#sandboxed-apps) |
| `xwayland-shell`, `xwayland-keyboard-grab` | [X11 apps](x11.md) through Xwayland |

**Not offered on purpose:** screen capture, output management, session lock and other protocols for
desktop shells (the browser is the shell).

## Frame timing

In the code: `src/wayland/timing.rs`.

A window's frame counts as shown when it's composed and handed to the encoder, at most
`stream.max_fps` times a second on a steady grid; that rate is the refresh apps are told. Apps get
that time for each frame (`wp_presentation`, on the monotonic clock), and frames they queue go out
one per refresh (`fifo`, which Mesa's Vulkan uses) or at the time they ask for (`commit-timing`). In
a window nobody sees, frames are discarded and queued ones move on about once a second; with no page
connected, at `max_fps`. Redrawing the same picture counts as a frame; a commit that changes nothing
doesn't. A window that says it shows a game or a video (`content-type`) goes to video at its first
big change, and one that says it shows a photo stays with stills unless it keeps moving.

## Windows apps remember

In the code: `src/wayland/app_sessions.rs`; the protocol: `xdg-session-management`.

An app names its windows, and one it opens again by the same name comes back with its place and
size, snapped or maximized. Opened anew it's on the desktop shown, in front; recovered or restored,
it's on its own desktop, stacked as it was. Kept in `app-windows/` next to the logs (the 200 most
recently used sets). When a whole session is restored, the names also say which saved window is
which, instead of app ids and titles.

## Activation

The protocol: `xdg-activation`. An app may bring its window to the front only when the user asked
for it. Its token comes from a click or key press in the window that has the keyboard, or from WebDE:
apps get one when they're started from the page (`XDG_ACTIVATION_TOKEN`), with a click on one of
their notifications (`ActivationToken`) and with one on their tray item (`ProvideXdgActivationToken`,
as in KDE). After such a click it may also ask without that token, for 5 s. Requests an app makes on its own (a
chat app on a new message) are ignored, so minimized windows stay minimized; they're logged at
`debug`.

## Layer shell

The protocol: `zwlr_layer_shell_v1`. For apps that use it (launchers like fuzzel, bars like waybar,
overlays such as Discord's): surfaces are laid out on the desktop area by their anchors, margins and
exclusive zones, and shown without a frame, background and bottom layers under the windows, top and
overlay above them. Exclusive zones shrink the area maximized windows fill. A surface asking for the
keyboard exclusively (on the top or overlay layer) gets it when it appears; one asking on demand
gets it when clicked, and a click on a window gives it back. WebDE's own shell doesn't use layer
surfaces. Not done: several outputs (there's one, the browser's desktop area); in phone sessions
they're placed the same way, over the full-screen apps.

## Sandboxed apps

In the code: `src/wayland/sandbox.rs`; the protocol: `security-context`.

Flatpak apps reach the session through a socket of their own, so WebDE knows them. They get
everything other apps do except the clipboard tools' protocols (`ext-data-control`,
`wlr-data-control`), with which an app can read the clipboard whenever it changes; ordinary copy and
paste works. X11 apps aren't told apart.

## Explicit sync

The protocol: `linux-drm-syncobj-v1`. A commit waits for the client's acquire point, and the release
point is signalled once its pixels are copied. NVIDIA's driver relies on it; tested with Mesa (RADV
`vkcube`), not on NVIDIA.

## Decorations

Apps that accept server-side decorations get the web title bar; apps that draw their own (GTK
headerbars, weston-terminal) get no web frame at all, and their shadows are drawn unclipped. Input
follows each surface's input region, so invisible shadows don't block clicks to windows below.
Alt+drag moves any window.

## GPU buffers

Dmabufs are imported on the host's render node (first `/dev/dri/renderD*`, or `--render-node`),
drawn into an offscreen RGBA texture and read back when their window is about to be sent; windows
sent as hardware-encoded video stay on the GPU (see [On the GPU](streaming.md#on-the-gpu)). An app
that never waits for the screen (a game without VSync) gets its replaced buffers back once per
refresh, so with three or four of them it draws at most that many frames per refresh (180–240 a
second at 60 fps), also while hidden. `--gpu=false` disables this; without a GPU, clients fall back
to `wl_shm`.

## Scale

The output scale follows the browser's `devicePixelRatio` (including zoom); from 1 up it's rounded
to 1/120, the steps fractional-scale tells it in (1.53 becomes 1.5333), so frames are copied pixel
for pixel rather than scaled. The page shows them at the window's size.

## Cursors

Named cursors map to CSS cursors; client-drawn cursor surfaces are sent as images.

## What changed in a window

Damage tracking: only the changed parts of a window are read back, recomposited, compressed and
sent. The damage clients report is refined by comparing pixels in tiles (Xwayland reports the whole
window every frame), so a spinner in one corner and a hover effect in another are sent as two small
rectangles, not one big one. `--check-damage` checks each partial update against a full copy and
logs mismatches (slow, for debugging).
