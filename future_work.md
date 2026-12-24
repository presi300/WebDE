# Future work

Work for whenever I have more Claude tokens. Finished points are moved to [done_work.md](done_work.md), with what was done; numbers stay the same, so a missing number is done.

## Rules

- Follow the order below. New UI is built from the kit 11 and 12 made (docs/COMPONENTS.md), in its style.
- After completing a point, write a summary containing the exact things done.
- Before implementing large things, show me a plan and wait for approval.

## Bugs

Keep these in mind while working on improvements. They need to be fixed ASAP, but in a way that doesn't result in duplicated work (e.g. no need to fix a UI bug right before rewriting that UI, as the rewrite may fix the bug or reintroduce it later). Fixing bugs has higher priority than the improvements.

4. Steam Big Picture mostly works without fuss, however games failed to launch and its overlay struggled getting controller input. Controllers worked perfectly fine otherwise (Mac client). *Waiting for a bug report with Steam run at the Debug log level.*

More will be added as I use WebDE more.

## Improvements

### Order

1. 18, when a real slow connection shows what's left to do.
2. Weak hardware (see "Basic functionality"). Measured 2026-12-24 with CPU limits on a fast machine, 1366×768, everything drawn by the CPU, not on real weak devices:
    - The server needs little: about 1 % of a core and 47 MB for an idle session. With one core, a scrolling terminal keeps its 28 frames a second and a 720p film 29; with half a core 24 and 9, where the player's own drawing takes most of the CPU.
    - A browser with half a core is where it hurts, and see-through panels (their blur) cost it the most: without them typing shows after 26 ms instead of 44, and windows are dragged at 44 frames a second instead of 30.
    - Fixed: Settings drew every animated wallpaper's picture before it appeared, each time (first opening 2.2 s, now 1.3); a slow browser was reported as a slow connection.
    - Done 2026-12-24 (mockup, https://claude.ai/artifact/MnqRh4mXxkFdCuR7jspYGi, approved): "Translucent panels" is each browser's own choice, and Automatic makes them solid in one that keeps falling behind. With half a core it did, and the shell drew 31 frames a second instead of 13 while a web page scrolled; at full speed it didn't.
    - Left: a try on a real weak device.
3. What's under "Prepare for release".
4. The extra apps, last.

3, 10, 12, 30 and 31 are filler between larger items.

### Items

3. Session improvements, what's left: a live preview of a session no tab shows (the compositor drawing a still on its own). For now the preview is the one the last tab took, with its age.
10. Smaller polish, still to try with the real thing: SDL3 games, which may move from X11 to Wayland; a pen in Krita; a touchpad pinch; Safari; the Tailscale setup in Settings → Remote access.
12. More shell customization, towards something like KDE's (the rest of 12 is done, see done_work.md). What's missing is still to be listed. For later (2026-12-10).
18. Further performance optimizations for clients not on the local network, what's left:
    - Half see-through text (a terminal with a see-through background): its shape changes with every line, so it's still sent as lossless stills. It would need the transparency as a video of its own.
    - Left soft next to something moving: up to 32 pixels around it, a window's see-through edge, and without GPU encoding what's between two things that move at once.
    - If hitches are left when the bitrate changes: libva itself takes a bitrate with any frame, without the keyframe FFmpeg needs. It would mean encoding without FFmpeg, or patching its calls.
30. Smithay, our patched copy (added 2026-12-11). WebDE uses Smithay 0.7.0 with a patch of ours, kept in `vendor/smithay`; vendor/README.md describes the patch exactly.
    - **Push the patched version to a git repository of its own**, and have Cargo.toml (and nix/package.nix) use it from there, so the 270 files leave this repo.
    - Later, move to a newer Smithay, which has most of these fixes (not the parts that are ours). Tried 2026-12-11 against `18f064c3`: 27 build errors at first, and drag and drop, tablets and pointer constraints were rewritten. 0.7.1 (2026-12-16) has only small fixes, none of which we need. The unreleased code can also drag and drop between X11 and Wayland apps: with it, src/wayland/xdnd.rs can go. The drawing for zero-copy (src/picture/gpu.rs, `draw`) uses its renderer too.
31. Look into moving Xwayland to [xwayland-satellite](https://github.com/Supreeeme/xwayland-satellite) (added 2026-12-11): a separate program that runs Xwayland and shows X11 windows to the compositor as ordinary Wayland windows, so Smithay's X11 window manager (the source of 30's bug) and most of src/wayland/xwayland.rs wouldn't be needed. To find out first: whether games and Steam behave at least as well (full screen, mouse capture, menus that place themselves), what we'd lose of what src/wayland/xwayland.rs does (keyboard grabs, window icons and properties, the window's process), and whether X11 apps stay as sharp and as well told of the scale as now (was 7, see done_work.md).
43. Video encoding on more GPUs, NVIDIA's above all (added 2026-12-24). Without VAAPI (NVIDIA's driver), video is encoded by the CPU. There's no NVIDIA card here: it's to exist for people who can try it, labelled as untested.
    - *Done 2026-12-24: each encoder is a file of its own that says what it can do (HEVC, frames straight from the GPU, another bitrate as it runs), and the rest goes by that instead of asking for VAAPI. A new one is a file, a `Kind` and its place in `candidates` (src/picture/video.rs), then the option, Settings and docs.*
    - Vulkan Video, merged 2026-12-24: the same code on every GPU, so most of it can be tried here. FFmpeg's `h264_vulkan` and `hevc_vulkan` encode on the RX 6800 XT (1080p, from memory).
        1. Frames from memory: VAAPI, then Vulkan, then x264; `vulkan` as a choice of its own, to try it where VAAPI works. A window it doesn't take (too small, too many at once) goes to x264 alone, without giving Vulkan up for the others. It must never pick a software driver (llvmpipe), and take the GPU windows are drawn on. *Done 2026-12-24 (src/picture/vulkan.rs), tried on the RX 6800 XT only: H.264 and HEVC, colours, keyframes on demand, a window too big for it.*
        2. Frames from the GPU, as with VAAPI. *Done 2026-12-24 (src/picture/vulkan_frames.rs), tried on the RX 6800 XT only: a shader of ours converts the colours and scales, since FFmpeg here is built without `scale_vulkan`. Don't map a buffer from outside straight into the encoder (FFmpeg's `hwmap`): that crashed the GPU's video unit, and from then on every encoder took 500 ms a frame (`Fence fallback timer expired on ring vcn_enc` in the kernel log).*
        3. *Done 2026-12-24: each window's thread keeps the GPU open for Vulkan from one encoder to the next. Another bitrate needs a new encoder, and opening one took 38 ms, now 2 (VAAPI: 7).*
    - NVENC, branch `nvenc`: for cards and drivers without Vulkan's encoding, if someone who can try it needs it. FFmpeg has it already; nothing of it can be tried here.
    - Drawing with Vulkan instead of OpenGL was looked at and isn't worth it (2026-12-24). Smithay 0.7 draws with OpenGL ES and has no Vulkan renderer, so ours would be one from scratch, and what it draws is a few textured rectangles a window: 0.1–0.2 ms on the main loop at 1440p, about 0.5 ms of the GPU with VAAPI's colour conversion, against about 6 ms to encode (8 in done_work.md). OpenGL's buffers go to Vulkan as they are.
        - What cost time around it was reading frames back, 7 ms a frame at 1440p on the main loop. *Fixed 2026-12-24 (`Gpu::fetch`): most of that wasn't waiting for the GPU, as first thought, but the CPU copying the pixels. Now the GPU draws the window for every encoder and copies it to memory, and the encoder's thread reads it there. A 1440p vkcube on the RX 6800 XT: main loop 7 ms a frame → under 0.2; Vulkan 42–56 frames a second → 60, x264 56–60 → 60 (the machine was busy with other things both times). Windows without a GPU buffer, and those see-through all over, go the old way.*

## Basic functionality

- All "advertised" features work.
- Performance is good to acceptable on everything from low-performance virtual machines to proper PCs with graphics cards. Not magic: obviously things like games won't run on software rendering, but the basic functionality (using desktop apps) needs to be at least acceptable even on relatively weak hosts.
- The web shell works well on even modest/low-end hardware... In fact, such client hardware should be prioritized when it comes to shell performance, while still being "comfortable enough" for more capable clients (TL;DR: the shell needs to be customizable enough to run on even very modest clients while providing enough QoL to more capable clients).
- The auth needs to be secure. While we'll still recommend never exposing WebDE to the internet directly, we need to put in reasonable effort to ensure at least a reasonable level of security with the built-in auth.

## Extra apps to build

After all the improvements and bug fixes:

1. Text editor
2. Terminal emulator
3. File manager

## Prepare for release

- Make sure all tests pass, all basic functionality works and the UI is consistent. The text of the whole UI was rewritten to one set of rules on 2026-12-24 (docs/DESIGN.md, "Words"), and what broke at the largest text size put right. Settings got its new layout the same day.
- Packages (the CI, the website, the `.deb`s for Debian 13 and Ubuntu 26.04 and the Docker image are there: docs/RELEASING.md). An AppImage and ARM if people ask. Not Fedora (the user's decision, 2026-12-24): there's the Docker image, and its FFmpeg lacks encoders WebDE needs, so a package would mean shipping one of our own.

## Pinned for later

- 16, the kiosk: configure networking (joining Wi-Fi from WebDE on the machine's own screen). Pinned 2026-12-24: the user can't test the kiosk at the moment.
- 5, a login for WebDE itself: WebDE-auth (step C: passkeys, password + TOTP, recovery codes; axum/tokio/SQLite), then OIDC/forward-auth, NixOS auto-pairing and Docker (step D), and the web login greeter. Pinned 2026-12-09. The requirements and the design:
    - PAM (regular Linux user auth).
    - Per-device client login.
    - Logins are entirely separate from one another. The PAM login should ONLY be used to start the WebDE server itself. It merely uses the Linux password to start the session as a user and should NOT be considered secure.
    - Our actual login should be handled per device/connection. What I mean: when a new IP/device connects, it gets prompted with a login screen. If our Linux auth/greeter is enabled, then said greeter also gets put behind the more secure login screen (yes, that does mean that the server requires 2 logins to start from a new device).
    - WebDE must support and HIGHLY encourage passkey login.
    - WebDE must also support OIDC login and running behind an OIDC-protected reverse proxy (read: behind Authelia forward-auth, as an example).
    - WebDE must also enforce TOTP 2FA if the user chooses not to use OIDC or passkeys (not optional for password logins UNLESS WebDE is local only; read: WebDE MUST drop remote connections if password-only login is enabled).
    - WebDE must support running through Cloudflare tunnels and make a reasonable effort to make the experience acceptable... I'm aware that games probably won't work well through tunnels, but we should ensure basic functionality remains decent through them.
    - Split into 3 services: WebDE, WebDE-greeter and WebDE-auth. WebDE handles basic (local) password login but refuses remote connections unless it's connected to WebDE-auth, which can be containerized (Docker). Running WebDE without the greeter stays a normal, encouraged setup.
        - Design (proposed, needs a written plan before any code):
            - **WebDE:** local password only for truly local connections: loopback with no proxy forwarding headers, a Unix socket, or the kiosk's one-time token. Anything else (including anything that looks proxied) needs a ticket from WebDE-auth. Docs must say the local password is never to be exposed through a proxy or tunnel.
            - **Trust by signature, not by address:** WebDE and WebDE-auth are paired once (WebDE shows a code, it's entered in WebDE-auth, WebDE stores WebDE-auth's public key). WebDE-auth then issues signed, short-lived tickets ("this user, logged in with a passkey, from this device"); WebDE checks the signature. This also solves "a Cloudflare tunnel looks like localhost".
            - **WebDE-auth:** passkeys, OIDC, password + mandatory TOTP, recovery codes, device approval, rate limiting. A small web service plus a database file: easy to containerize (no GPU, sound or desktop). One WebDE-auth can serve several paired WebDE machines.
            - **Ticket mode (default):** WebDE-auth only does the login; the browser then connects straight to WebDE with the ticket, so video and sound never pass through it.
            - **Proxy mode (optional):** WebDE-auth forwards all traffic and WebDE listens only on a Unix socket or localhost. Simpler for tunnels and strict setups, but every frame passes through auth, so it must stream efficiently and run close to WebDE.
            - **Revocation:** WebDE's connections last hours, so logging out or revoking a device must close them: short ticket lifetimes plus a "drop this device" message from WebDE-auth to WebDE.
            - **WebDE-greeter:** optional, for multi-user or "start WebDE on demand". Not a separate server: a privileged launcher mode of the same program (`webde greeter`) that does the PAM step, starts that user's WebDE (like the existing `session` mode) and routes to it over a per-user Unix socket. Sits behind WebDE-auth (the "2 logins on a new device" rule). NixOS mode `greeter`, off by default.
            - **Packaging:** one Rust workspace (`webde`, `webde-auth`, a small shared crate for the ticket format and pairing so the two can't drift). NixOS option like `services.webde.auth.enable` that runs WebDE-auth on the same machine and pairs it automatically (single-machine remote access stays one switch); Docker image + compose file for auth on a separate box.
        - Catches:
            - More moving parts: a single-machine remote user runs two services, so the one-switch NixOS setup and a ready-made compose file matter.
            - Proxy mode: WebDE must then never listen on the network, or auth can be bypassed. The NixOS module and Docker setup should enforce it.
            - Passkeys need a real certificate and hostname (a domain, Tailscale or a Cloudflare tunnel; not an IP, no certificate warnings). That's WebDE-auth's job now, as the public face.
            - OIDC / forward-auth headers are trusted only from the paired WebDE-auth or a configured proxy, never from any client.
            - TOTP lockout: recovery codes plus a host-side reset (`webde auth reset`).
    - Decided: pairing with one-time links stays as an option after WebDE-auth exists (good for kiosk systems and simple setups); it can be turned off.
    - WebDE-auth must only send tickets back to addresses registered for that WebDE (the login page passes `return=<origin>`; never trust it unchecked), and should record the address it paired with.
    - Encourage VPNs (Tailscale/WireGuard) over relying on WebDE-auth alone: WebDE-auth can't be properly pentested, and a hole in it means full access to the server. WebDE-auth must still be as secure as possible.
        - Recommended deployment, in order (docs, setup screens and the NixOS module should all push tier 1):
            1. VPN (Tailscale or WireGuard) + WebDE-auth with passkeys. The VPN keeps strangers from even reaching the login page; WebDE-auth still tells people and devices apart (a VPN identifies devices: a shared or compromised device on the network would otherwise get a desktop).
            2. Where a VPN isn't possible: an established access layer in front (Cloudflare Access, Authelia/authentik forward-auth) + WebDE-auth. The proven product faces the internet.
            3. WebDE-auth alone on the open internet: possible, labelled "not recommended", with a warning in the UI.
        - Hardening WebDE-auth itself:
            - No custom security code: webauthn-rs (passkeys), the openidconnect crate (OIDC), Ed25519 for tickets.
            - As little reachable before login as possible: only the login endpoints.
            - Run it as its own unprivileged user or container; keep the ticket-signing key apart from the web-facing code where possible.
            - Fuzz the untrusted inputs (cargo-fuzz on the ticket parser and request handlers).
            - WebDE warns when it's listening on a public address.
        - Docs state the impact of a breach accurately: full access as the WebDE user (files, browser sessions, keys), not root unless that user has passwordless sudo.
    - Known gaps in today's login, from the second security review (2026-12-23; fine on a LAN or VPN, not for the open internet): someone who copies a cookie and keeps using it from the start isn't noticed (it would take binding the login to the browser's key, WebCrypto, or Device Bound Session Credentials once browsers have them); `cgmath` (Smithay's) and `zvariant`/`zbus_names` are unmaintained; nobody outside has tested WebDE's security.
- Animations and shell effects beyond what's there now (spring physics, morphing transitions, shader or glass effects other than 38's wallpapers, the Dynamic-Island-style bar, the zoomable session canvas). Keep the current simple CSS transitions until then.
- Streaming over UDP (WebTransport over QUIC) next to the WebSocket, pinned 2026-12-17 and again 2026-12-23 after a prototype (the user's choice: not two ways of streaming to maintain). The figures are in done_work.md, 18, and in `prototype/udp/README.md` on the local branch `udp-prototype`, which isn't to be merged.
    - What it gains: stray lost packets no longer cause pauses or a lower bitrate. What it doesn't: a good link gains nothing, an overfull one nothing or a little worse, and uneven delivery (bad Wi-Fi) gets much worse, because its pace takes the unevenness for a queue.
    - If done: start with a pace that tells the two apart, tried on such a link. WebTransport (quinn + the wtransport crate) with WebDE's own framing and spare data for video; not WebRTC (its media tracks don't fit windows with shapes, stills and video). The WebSocket stays as the fallback.
    - What it costs: two ways to maintain, tokio and quinn (WebDE's server is threads only), a UDP port to open in the firewall, more CPU, and certificates: a real one (`tailscale cert`), or a self-signed one by fingerprint, valid 14 days at most. Not found out: whether wtransport (0.7.2) works with Safari.
    - Look again if real remote connections show hitches next to resent packets (`server.log` at debug, docs/guide/logs.md).
- Kiosk rework (not any time soon): a dedicated kiosk client instead of Chromium on sway (e.g. Cog/WPE WebKit straight on the screen: no browser shortcuts in the way, a local Unix socket to WebDE; but its WebCodecs/OffscreenCanvas support is less proven than Chromium's, and input would need libinput). The bigger win: stop encoding and decoding video to the same machine by showing app windows from their GPU buffers natively with the web shell on top (a small compositor plus a web view, or CEF). Only worth it if WebDE should also be a real local desktop. Until then, Chromium policies could turn off browser shortcuts.
- Mirrored sessions (was 1: the same session in several places at once), pinned 2026-12-19 as "maybe later" (the user's choice, for the drawbacks below). Worked out so far:
    - *One session, one seat, several clients. "Bring it here" stays the default, mirroring an option next to it. The session follows one client's size and scale; a button in the bar switches it to the client that clicks it. If that client leaves, the size stays about 10 s, then follows the one used last. Each client draws its own bars at its own size, and scales the windows to fit between them.*
    - *Pictures: every window has one stream and one record of what its viewer has (29 gave each window's own tab a connection, but a window still has only one viewer). Either one shared stream, encoded once (preferred: cheaper to build and run, but the slowest client sets the quality for all), or one per client (each its own quality, but games cost the GPU twice as much, and the picture code is reworked).*
    - *Input: whoever moved last has the pointer; while a button is held, the others' movements don't count. The followed client makes the automatic window decisions; what's done on any client is passed on.*
    - *Two real cursors (multi-seat) were looked at and aren't worth it: Wayland apps know one keyboard focus and one pointer per seat, and most handle a second seat badly or not at all. Each page draws the other viewer's pointer as a marker instead. Pointer lock (games) stays with the viewer who took it, and there's one keyboard focus for both. A "watch only" viewer stays possible.*
