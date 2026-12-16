# Future work

Work for whenever I have more Claude tokens. Finished points are moved to [done_work.md](done_work.md), with what was done; numbers stay the same, so a missing number is done.

## Rules

- Follow the order below. New UI is built from the kit 11 and 12 made (docs/COMPONENTS.md), in its style.
- After completing a point, write a summary containing the exact things done.
- Before implementing large things, show me a plan and wait for approval.

## Bugs

Keep these in mind while working on improvements. They need to be fixed ASAP, but in a way that doesn't result in duplicated work (e.g. no need to fix a UI bug right before rewriting that UI, as the rewrite may fix the bug or reintroduce it later). Fixing bugs has higher priority than the improvements.

3. Semi-frequent, intermittent crashing of the server side... could not determine exact pattern (noticed while running in kiosk mode, could be related to 2 and 5... 2, 3 and 5 could be related). *Likely fixed with 5 (2026-12-09); watching for crash reports.*
4. Steam Big Picture mostly works without fuss, however games failed to launch and its overlay struggled getting controller input. Controllers worked perfectly fine otherwise (Mac client). *Waiting for a bug report with Steam run at the Debug log level.*
10. Some apps (notibly games) still do not play well when they try to launch in "fullscreen" mode
11. I've noticed the session framerate reach as high as 150FPS when displaying certain apps (notibly telegram-desktop), despite a supposed 60FPS cap... Is there a technical reason for this or is it a bug?
More will be added as I use WebDE more.
12. Fullscreen bug: A game (warframe, running on wayland via PROTON_ENABLE_WAYLAND) has a bug with running extremely poorly until I moved it to "windowed" mode, after which the performance became normal-ish (though still somewhat poor for running on the kiosk), notably, the performance issues and mouse skipping were less pronounced when running in Xwayland, though Xwayland had a separate bug where mouse inputs completely broke when the game was running in "Fullscreen" mode (the cursor just started going crazy)
13. The same game also has mouse skipping issues, as well as the performance being suboptiomal
14. The rest of the shell seemed to slow down a ton when a game is running, even in the background, barely being able to maintain 20FPS on the kiosk with a ton of compression

*Pinned 2026-12-09: 10–14 wait for the optimization and rendering pass, then are looked at together. Notes so far:*
- *11: probably not a broken cap. The cap applies to each window (src/browser.rs, `can_send`), while the fps counter adds up the frames of every window and popup in the session (web/public/net-worker.js), so several surfaces updating at once add up past 60. To decide then: count the busiest window instead, or cap the whole session (which may also help 14).*
- *12–14 need data first; today's logs don't record the pointer at all. Plan: add debug-level log points (pointer lock, confinement and warps; mouse events received vs forwarded, per second; fullscreen requests with the size asked for and the size drawn; per busy window and per second: frames drawn, sent and skipped by the cap, encode time, encoder type and size, bytes). Then a live session: the user plays Warframe (A: Wayland fullscreen, B: Wayland windowed, C: Xwayland fullscreen until the cursor breaks, D: game in the background while using the shell) and says in chat what happens; Claude follows the session log and samples CPU/GPU from /proc and the driver.*
- *A suspicion for 14: a game rendering uncapped (ignoring frame callbacks) takes the GPU from the kiosk's Chromium on the same machine.*
- *Measured 2026-12-11 (Warframe under Xwayland, on the kiosk at 2560×1440):*
  - *10, full screen: the game started on a black screen. Fixed 2026-12-11 and confirmed with the game: X11 said the desktop was the active window, so Wine took the focus from the game, which then minimized itself; and WebDE never told X11 windows that they're minimized, which Wine waits for (vendor/README.md, 2 and 3; src/xwayland.rs, `set_minimized`).*
  - *10, the game's window down and to the right until clicked, and borderless not filling the screen: fixed 2026-12-11, to be confirmed with the game. Wine marks the window full screen before showing it, which wasn't read (vendor/README.md, 4); the screen apps know was without the bars (2560×1396); and a full-screen window was resized each time the bars came and went. Reproduced with a small Direct3D program under Wine 11.*
  - *10, the wallpaper showing as a line along the right edge (full screen, borderless and maximized windows): fixed 2026-12-11. A page at a fractional scale (1.53) isn't a whole number of pixels wide, and WebDE rounded down; it now rounds up (`wholeSize` in web/packages/client/src/session/windows.ts).*
  - *12, the mouse going wrong after changing display mode or resolution: probably fixed 2026-12-11 with the same change, to be confirmed with the game. The bars' coming and going changed the rounding, so the game flipped between 1633×1025 and 1633×1026 as it switched. With that flipping, the test game under Wine got stuck in full screen after asking for a window. Warframe's log has it playing for two stretches after the switch without the mouse held: Xwayland holds it only if the game's area lies inside its window, which one pixel breaks (not reproduced). If it comes back: look at whether `pointer lock: window N` follows the switch in the session log.*
  - *10, the game as a transparent window that never shows a picture (1 frame a second in its log): fixed 2026-12-11, to be confirmed with the game. A window hidden and shown again as it starts gets a new surface, and WebDE could stay on the first, dead one. A race that was always there, reproduced with a small X11 program (tests/session_test.py, `x11_remap`; src/xwayland.rs, `adopt`).*
  - *Remote clients at a fractional scale ran at 17 fps: fixed 2026-12-11. Apps are told the scale in steps of 1/120, so at 1.53 every frame was rescaled on the CPU (53 ms for 2925×1750, which held up every other window too). WebDE now composes at the scale apps draw at, and knows what changed in windows with a viewport: 4 ms, 60 fps. A resolution below 100 % still scales on the CPU, until zero-copy step 2 (8).*
  - *12 and 13, borderless: the game stayed above 100 fps, but WebDE sent 36–54 frames a second: reading a frame back took 7–12 ms with the GPU busy (about 2 ms when idle) and encoding 10–12 ms. Zero-copy (8) is the fix for that.*
  - *12 and 13, with the game's VSync on (full screen, 2560×1440): a steady 60 frames a second sent, 5.6–5.9 ms to read and 11–12.5 ms to encode. Without it the game draws as fast as it can and the GPU has no time left for WebDE's copy, so holding games to the screen's rate is worth looking at with 8 and 18.*
  - *13, mouse skipping: only inside the game, on the kiosk; not seen on the remote client. Put off until zero-copy (8) is done, as it may change with it. Ideas: with the pointer locked, movement comes once per frame the kiosk's browser draws (`pointermove` only), and those movements aren't in the log yet.*
  - *Zen browser: very choppy on remote clients, so-so on the kiosk (2026-12-11). Possibly Zen itself; put off until after zero-copy too.*
  - *Chromium's windows at a fractional scale are never sent as video, only as stills (seen 2026-12-16 at scale 1.53): probably an edge that isn't quite opaque. To look at with Zen.*
  - *Still to measure: full screen and windowed under Wayland, and the desktop's smoothness with a game behind it.*

## Improvements

### Order, to avoid doing work twice

Phases 0–3 (logs, the first bugs, the security backend, the groundwork) are done: see done_work.md. Phases in order; within a phase, earlier items unblock or make later ones cheaper.

2. **Security, still open:**
   - C) WebDE-auth: axum/tokio/SQLite; passkeys, password + TOTP, recovery codes, plain login pages restyled in phase 4. *Pinned (see Pinned for later).*
   - D) OIDC/forward-auth, NixOS auto-pairing + Docker. *Pinned with C (it builds on WebDE-auth).* VPN mode moved out to its own item, 27 (it doesn't need WebDE-auth).
   - Notes for them:
     - WebDE-auth must only send tickets back to addresses registered for that WebDE (the login page passes `return=<origin>`; never trust it unchecked), and should record the address it paired with.
     - Decided: the one-time-link pairing (device links) stays as an option after WebDE-auth exists (good for kiosk systems and simple setups), not removed; it can be turned off.
   - Follow-ups from the security review (2026-12-09). Verdict: fine on a LAN or VPN, not for the open internet yet. Kiosk-side fixes left out on purpose.
     - Cookie rotation: renew the device cookie regularly so a stolen copy goes stale, instead of one bearer cookie for a year. Backend only.
     - Self-signed certificate: a warning in Settings when the certificate isn't trusted, and getting a real one automatically with `tailscale cert` (with 27).
*Reordered 2026-12-10: protocols, streaming and zero-copy video come before the rest of the shell work.*

4. **Streaming and protocols:** 15 (protocols) first, then measure (with the log points bugs 12–14 need), 8 (zero-copy), the bugs pinned for this pass (10–14), 18, 7, 2, then 17 (needs 2's settings).
   - 27 (Tailscale/VPN support): its backend (interface binding, `tailscale cert`, `whois`) can go any time (phase 3 is done); its streaming tuning with 18; its UI parts (the address to open, who's connected) from the kit.
   - 29 (a window in its own tab): its server part (more than one output, a second kind of connection) can go any time (phase 3 is done), as it touches the session and stream core; its UI parts (the button, the prompt, the output-only tab) from the kit.
5. **The shell, still open:** 26 (PWA), 3's UI, 16's settings.
6. **The rest:** 10 as filler between larger items; 1 and 3's app pinning (large, touch the session core: after it's stable and tested); 23's full docs pass (kept current along the way); the extra apps last.

### Dependencies behind this order

- UI after the design system: points with new UI parts are built from the kit (docs/COMPONENTS.md). Points with new UI parts: 2 (upscaling settings), 3 (stats, preview, who's connected), 16 (their settings), 17 (game overlay), the extra apps.
- Zero-copy (8) and 2's stream scale: the scaling down is done on the CPU for now (2026-12-10); zero-copy moves it onto the GPU (the VAAPI scaler) for busy windows. Zero-copy also comes before the host-side work of 18 (it changes the same pipeline).
- Not waiting on zero-copy: 2's FSR 1 upscaling in the browser and its render scale (they don't touch the host's encode path; render scale even cuts today's GPU→CPU copy).
- 7 (Xwayland at the browser's scale) together with or before 2's render scale for X11/Wine games: both change how Xwayland's screen is sized.
- Games and full screen across clients (was bug 6, no longer in the list) before 2's render scale: both change how full-screen sizes are chosen.

### Items

1. Mirrored sessions (the ability to view the same session from 2 places).
2. Upscaling and render scale, for games (the rest of the resolution setting's item; the slider and the stream scale are done, see done_work.md):
    - Upscale on the client with FSR 1 (MIT-licensed, single-image: EASU upscale + RCAS sharpen). FSR 2+/DLSS can't work here: they need the game's motion vectors and depth. Only for video/busy windows; text and still windows stay at full resolution on the lossless path. The page now upscales the stream scale's frames with plain bilinear; FSR 1 replaces that. Needs WebGL2 drawing of video frames in net-worker.js; browsers cap WebGL contexts (~16 per page in Chromium), so use one shared context or only the few video windows.
    - Render scale, gamescope-style (also saves the host's GPU): a full-screen game is told the screen is smaller (e.g. 67%), renders at that size, and the page upscales it. Per window only: the slider's first version told every app the screen was smaller, and VSCode (Electron) then drew its windows wrong (2026-12-10). Easy for Wayland games (WebDE already sends their full-screen size); X11/Wine games pick their resolution from the X server's modes, so Xwayland's screen size would have to change per game.
    - Sharpening strength adjustable and lower than in games: FSR 1 also sharpens compression artifacts. A per-device off switch for weak clients.
3. Session improvements: add quick session stats, a preview, and who is connected to a session from where. Add the capability to "pin apps" across sessions. An app can be pinned in the foreground (its window appears in all sessions) or in the background (it appears to be running in all sessions). (I'm unsure of the feasibility of any of these.)
5. A login for WebDE itself: anyone who can reach the port can run commands as the user. 2 types of login offered:
    - *Done apart from WebDE-auth and the web greeter, which are pinned (see done_work.md for what's there). The requirements and design here are for them.*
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
    - Encourage VPNs (Tailscale/WireGuard) over relying on WebDE-auth alone: WebDE-auth can't be properly pentested, and a hole in it means full access to the server. WebDE-auth must still be as secure as possible.
        - Recommended deployment, in order (docs, setup screens and the NixOS module should all push tier 1):
            1. VPN (Tailscale or WireGuard) + WebDE-auth with passkeys. The VPN keeps strangers from even reaching the login page; WebDE-auth still tells people and devices apart (a VPN identifies devices: a shared or compromised device on the network would otherwise get a desktop).
            2. Where a VPN isn't possible: an established access layer in front (Cloudflare Access, Authelia/authentik forward-auth) + WebDE-auth. The proven product faces the internet.
            3. WebDE-auth alone on the open internet: possible, labelled "not recommended", with a warning in the UI.
        - VPN mode (a setting and a NixOS option, e.g. `services.webde.vpn.interface = "tailscale0"`), made to work well with VPNs (now its own item, 27; the details stay here):
            - Listen only on the VPN interface (plus local), by interface name rather than address; wait for it to come up and re-bind if it restarts. Refuse anything arriving from elsewhere.
            - Tailscale: get the hostname (MagicDNS) and a real HTTPS certificate automatically (`tailscale cert`, renewed), so passkeys work with no domain or setup. Show the address to open on the setup screen.
            - Tailscale: know who's connecting via its local API (`whois`: tailnet user and device), shown in "who's connected" (point 3) and usable as an extra check in WebDE-auth (e.g. "only these tailnet users"). Never as the only login: the device is still not the person.
            - Streaming tuned for VPNs: detect a relayed connection (Tailscale's DERP relays are slow) vs a direct one and pick bitrate/quality to match; account for WireGuard's smaller MTU in packet sizes; feeds into 18.
            - WireGuard without Tailscale: the interface binding and a self-signed or user-provided certificate; no hostname or identity extras.
        - Hardening WebDE-auth itself:
            - No custom security code: webauthn-rs (passkeys), the openidconnect crate (OIDC), Ed25519 for tickets.
            - As little reachable before login as possible: only the login endpoints.
            - Run it as its own unprivileged user or container; keep the ticket-signing key apart from the web-facing code where possible.
            - Fuzz the untrusted inputs (cargo-fuzz on the ticket parser and request handlers).
            - WebDE warns when it's listening on a public address.
        - Docs state the impact of a breach accurately: full access as the WebDE user (files, browser sessions, keys), not root unless that user has passwordless sudo.
6. Compress the microphone with Opus too (app sound is done, see done_work.md): it's still sent as PCM (~770 kbit/s while on). For later (2026-12-10).
7. Sharp X11 apps on high-DPI screens: they render at 1× and are upscaled (Steam, Wine games look soft). Let Xwayland render at the browser's scale.
8. Zero-copy video: client GPU buffers are copied to the CPU and composited there before encoding. Pass dmabufs straight to the VAAPI encoder for busy windows (games, 4K).
    - **Where it stands (2026-12-16): steps 1–5 of 6 done; 6 (measuring with Warframe) is left, and needs the game.**
      - A frame's way now, once a window is sent as video: the app's GPU buffer is kept → the GPU draws the window into a buffer of ours (`frame::draw_window`) → the encoder thread waits for that, and the GPU converts and encodes it. No pixels on the CPU. Everything else goes the old way: read back (`read_tree`), composed on the CPU (`compose_window`).
      - Measured with an uncapped 1440p Vulkan app: 60 frames a second sent, none read, 0.1 ms on the main loop and 5 ms to encode; WebDE's threads use 1–2 % of a core (the main loop alone took 32–37 % after step 1).
      - Found on the way, fixed separately: windows at a fractional scale were rescaled on the CPU (58648d2: 53 ms a frame to 4), and X11 windows could stay empty (830bdb2). Neither came from step 1.
      - Tried by the user with step 1 and both fixes: performance "a flat upgrade", also on the remote client; a game without VSync no longer stops the stream; switching clients works.
      - Measured then, with Warframe (the log's averages per frame):

        | | Sent a second (median) | Read | Compose | Encode |
        |---|---|---|---|---|
        | Kiosk, 2560×1440 | 49, later 59 | 6.7–8.2 ms | 2 ms | 11.4–12.3 ms |
        | Remote client, 2045×1280 | 56, later 42 | 6.2–9.5 ms | 3.3–3.7 ms | 9.4–10.3 ms |

        Reading and composing (9–13 ms of each 16.7 ms frame) hold up the main loop, so input and every other window wait for them too. That's what steps 2 and 3 take away.
    - Plan (written and approved 2026-12-11), one commit per step, each with its own checks:
      1. Read frames only when needed. `frame::apply_commit` reads every committed dmabuf back on the main loop (5.6–12 ms at 1440p with Warframe), also frames that are never sent and those of hidden windows. Keep the latest buffer instead (release the one before it, and signal its explicit-sync release point) and read it when it's sent; damage adds up meanwhile. Helps every GPU, also without video encoding on it. Sizes (`view`, `logical_size`) must not need the pixels any more. *Done 2026-12-11 (`Content`, `read_tree`, `free_spent_paced` in src/frame.rs; session check `gpu`). An uncapped 1440p Vulkan app: the main loop from 75% of a core to 32–37%, and from 66% to 1% with the app hidden; 60 frames a second sent instead of 54. The slow reads had been holding such apps back (then they drew 7000 frames a second), so replaced buffers go back once per refresh.*
      2. Compose windows on the GPU: the surface tree (subsurfaces, viewports, fades, scaling) drawn with GL into a few GBM buffers of ours per window. Checked against the CPU's `compose_window`. Only for windows whose root is a dmabuf and is opaque (an X format, or its opaque region covers it). *Done 2026-12-16 (`draw_window`, `gpu::Targets`). In check mode every frame is compared with `compose_window`'s: no wrong pixels in over 1000 frames, with odd sizes, scale 2 and subsurfaces.*
      3. Encode from that buffer: the encoder thread waits for the drawing's EGL fence, imports the buffer into VAAPI, and the video processor converts it to NV12 (BT.709, limited range; scaled for half-size video and the stream scale) for the encoder. The main loop never waits for the GPU. *Done 2026-12-16 (`video::Import`; FFmpeg's `scale_vaapi`). Decoded colours are the same on both routes. The encoder takes the GPU's own compressed layout; if it refuses that, plain rows are tried, then frames are read back as before.*
      4. Switching between video and stills: when a window settles, read its buffer back once and refine as now. Anything that fails puts the window back on today's path, with a log line. *Done 2026-12-16, with 2 and 3. Apps that redraw all the time without changing anything would never settle on the GPU path, as only comparing pixels shows it: after 30 near-empty video frames (under 600 bytes) the window is compared on the CPU until something changes. Also fixed: such apps often kept their window from being sharpened, before this too.*
      5. color-representation-v1 (15, step 6), as video players' YUV buffers are then converted by the GPU. *Done 2026-12-16 (src/yuv.rs, and an addition of ours to Smithay). The driver had assumed BT.601 for all of them, so HD video had wrong colours. Checked with every encoding, and with a 1080p60 video in mpv (`--vo=dmabuf-wayland --hwdec=vaapi`): none of it read back, colours right.*
      6. Measure with Warframe again (before/after, VSync on and off, the desktop with the game behind), then decide whether to hold games to the screen's refresh rate.
    - Try Warframe after steps 1 and 3.
    - Today's path stays for shared-memory apps, see-through windows, x264, and GPUs without VAAPI encoding (usually NVIDIA). Smithay stays at our patched 0.7: it has what this needs (binding dmabufs, EGL fences).
    - Checked 2026-12-11 on an RX 6800 XT, idle: a GBM buffer drawn with GL, imported into VAAPI and converted to NV12: right colours (linear, tiled and compressed layouts), about 0.5 ms a frame. Convert and encode on the GPU: 5.8 ms a frame at 1440p, 10.5 ms at 4K; CPU time 0.6 ms a frame, against about 13 ms for convert, upload and encode from the CPU. (FFmpeg's own Vulkan-to-VAAPI mapping failed; not needed.)
    - Limits: with the GPU full, our drawing still waits behind the game's, so the game's stream may lag while the desktop stays smooth. Only AMD can be tested here; Intel should work the same way.
    - Encoder restarts at each new window size stay a cost (from 28); releasing once makes them rare.
10. Smaller polish:
    - Clipboard: rich text (HTML) and files, both ways (only text and PNG cross now).
    - Drag and drop between X11 and Wayland apps (XDND bridge), and out of WebDE to the browser's device.
    - Pointer lock: get the game the pointer back after Esc without an extra click, where browsers allow it.
    - IME: give the browser's input method the app's surrounding text.
    - Notifications: send `ActivationToken` (an xdg-activation token) before `ActionInvoked`, as the spec says (found by 9's session test, 2026-12-09). Apps come to the front after a click on their notification anyway (the 5 s grace after a click in the shell), but with the token they don't depend on it.
12. More shell customization, towards something like KDE's (the rest of 12 is done, see done_work.md). What's missing is still to be listed. For later (2026-12-10).
15. Wayland protocols (additions and order approved 2026-12-10; "ours": Smithay 0.7 has no usable code for it), one commit per step:
    1. Frame timing: presentation-time, fifo-v1, commit-timing-v1, content-type-v1. *Done 2026-12-10 (src/timing.rs; docs/REFERENCE.md, Frame timing). The frame rate cap is exact now (60 was about 66), and redrawing an unchanged picture counts against it. Log points at `debug`, once a second: each busy window's frames drawn and sent and what reading, composing and encoding cost; the pointer's movements, their longest gap and its locks; the size full screen is asked at. Tested with a small Wayland client in plain Python (tests/apps/wl.py, protocols.py) and Vulkan's vkcube in every present mode. Still to try: real SDL3 games, which may move from X11 to Wayland.*
    2. Drawing. *Done 2026-12-10 (src/frame.rs), with a fix: an app that only moved its viewport's source (a crop, a zoom) didn't get its window redrawn.*
        - single-pixel-buffer: solid fills (GTK4, mpv's black bars); needs frame.rs to handle that buffer type.
        - alpha-modifier-v1: apps fade a surface (Wine's Wayland driver uses it); needs blending in frame.rs.
    3. Windows. *Done 2026-12-10 (src/toplevel_icon.rs, src/toplevel_drag.rs, src/app_sessions.rs, protocols.rs; docs/REFERENCE.md, Window extras and Windows apps remember). Pulling a tab out works in a real Chromium; no app here uses session-management yet, so that's tested only with our own. Dialogs now also stay above their window. WebDE's own file dialog still covers the whole desktop, whichever window asked.*
        - xdg-foreign (v2): portal dialogs (Flatpak file pickers, prompts) belong to the app's window: centred on it, kept with it.
        - xdg-toplevel-icon (ours: Smithay 0.7's kills Electron apps): icons for windows without a desktop file, in the task bar, switcher and overview.
        - xdg-toplevel-drag (ours): a browser tab or dock dragged out becomes a window under the pointer, which can then snap.
        - xdg-session-management (ours; was "later" under 21): apps name their windows, so restoring matches them exactly.
    4. Input. *Done 2026-12-10 (src/pen.rs, xwayland.rs, browser.rs, pointer.ts; docs/REFERENCE.md, Touchpad pinch and Pens). Tested with our own apps and Chromium's simulated pen and pinch. Still to try: a real pen in Krita, a real touchpad, Safari. Open: an app that knows pens can't start a drag and drop with one (Smithay takes drags only from a mouse or a finger).*
        - pointer-gestures: a touchpad pinch reaches apps as one (from Ctrl+wheel, or Safari's own events). Browsers don't report swipes.
        - tablet-v2: a pen's pressure, tilt, turn, buttons and eraser; apps that don't know pens still get a mouse.
        - xwayland-keyboard-grab: X11 launchers (rofi, dmenu) get the keyboard while a Wayland window has it. Ordinary windows don't keep it from the rest of the desktop, and the shell's shortcuts always work (with bug 15 in mind). Passing every key to virtual machines and remote desktops would be a choice for the user, per window.
    5. security-context. *Done 2026-12-11 (src/sandbox.rs; docs/REFERENCE.md, Sandboxed apps). Flatpak apps don't get the clipboard tools' protocols (data-control); they keep layer-shell, for overlays like Discord's. Checked with a real Flatpak. A clipboard manager installed as a Flatpak can't watch the clipboard any more.*
    6. With zero-copy (8), not before: color-representation-v1 (ours): the right colours for video players' YUV buffers. *Done 2026-12-16 (src/yuv.rs).*
    - Not planned: pointer-warp (a page can't move the pointer), color-management (the stream is 8-bit sRGB), ext-workspace and window lists (the shell does it, and they'd show every window to every app), background blur (effects are pinned).
16. Add extra capabilities such as:
    - Every session:
        - Setting the icon theme
        - Setting fonts
        - Theming GTK/Qt apps
        - Theming for terminal emulators
    - Kiosk:
        - Configure networking
17. Add a "game overlay" that allows the user to configure streaming settings while running a game, without having to go to the settings. The overlay settings should only apply when a game is running, and the same (game-specific) settings should also be available in the Settings app.
18. Look into further performance optimizations, especially for clients not on the local network... The desktop experience on those when I tried it was quite poor and there is probably a bit of room for improvement.
23. We need to provide ample and simple-to-read documentation for both humans and agents that explains contributing and proper usage/setup of WebDE.
26. Installable web app (PWA): a web app manifest and icons so Chromium/Edge (and Safari on macOS and iOS) can install WebDE as an app: its own window, no address bar or tabs, more shortcuts reach it than in a tab (Keyboard Lock in full screen). Window Controls Overlay so the shell's bar can sit in the title bar area. The kiosk then runs Chromium with `--app=` instead of a hidden-UI browser. A service worker only for caching the shell's files (never the stream or the API). Icons and manifest follow the new look (12).
27. Proper Tailscale/VPN support (added 2026-12-09; the design is under 5's "VPN mode"). Doesn't need WebDE-auth:
    - Listen on the VPN interface by name (plus local), wait for it and re-bind when it restarts; refuse anything from elsewhere.
    - Tailscale: its host name (MagicDNS) and a real certificate automatically (`tailscale cert`, renewed). Fixes the self-signed certificate problem from phase 2's security review for Tailscale users.
    - Tailscale: who's connecting (`whois`: tailnet user and device) for "who's connected" (3), and as an optional extra check (e.g. "only these tailnet users"), never as the only login.
    - Streaming tuned for VPNs: relayed (DERP) vs direct connections, WireGuard's smaller MTU (feeds into 18).
    - WireGuard without Tailscale: the interface binding, and a self-signed or user-provided certificate.
    - A NixOS option (`services.webde.vpn.interface`), and docs pushing VPN + WebDE as the recommended remote setup.
29. A window in its own browser tab (added 2026-12-09): the user can move a window, typically a fullscreen game, into a separate browser tab for a better experience. An option, never automatic: fullscreen keeps working in the WebDE tab as it does now.
    - How it's offered: a button the user can bring up for any window (e.g. in the title bar's menu: "Open in its own tab"), and a small prompt that pops up when an app goes fullscreen, which can be dismissed and turned off. Browsers only open a tab, and only go fullscreen, right after a click or key press, so the user's click opens the tab, and the new tab needs one more click or key (or F11) to go truly fullscreen; the kiosk's Chromium can be started with flags that relax this.
    - Design: the tab is a second Wayland output (screen) of the session, with that tab's own size and scale, not a special case for one window. A fullscreen window fills it at exactly its size, with no bar or frame. Xwayland reports it to X11 programs as a monitor of its own (RandR), so Wine/Proton and other games that size themselves to "the monitor" rather than asking for fullscreen get the right size. The same work gives multi-monitor support later (a desktop across two browser windows or screens).
    - Overlays: layer-shell surfaces (notifications, on-screen displays, panels) for that output are drawn in that tab. The Steam overlay and MangoHud draw inside the game's own picture, so they work anyway.
    - Server: a session streams to more than one tab at once. A second kind of connection, "this output only", which doesn't take the session over, with its own stream state (bandwidth, frame pacing, video encoder). The largest part of the work.
    - Input and sound: keyboard, pointer lock and controllers come from whichever tab has focus (browsers give them to the focused tab). Sound stays in the desktop tab (background tabs keep playing); the microphone stays with the desktop tab.
    - Closing the tab removes the output: the window goes back to the main screen as an ordinary window (an unfullscreen, which apps handle).
    - Not solved by this: games that change the screen resolution (old games, some Wine titles) need resolution emulation in Xwayland either way.
    - Makes most of bug 10 moot for games that ask for fullscreen: look at 10 again after this.
30. Smithay, our patched copy (added 2026-12-11). WebDE uses Smithay 0.7.0 with a patch of ours, kept in `vendor/smithay`; vendor/README.md describes the patch exactly.
    - **Push the patched version to a git repository of its own**, and have Cargo.toml (and nix/package.nix) use it from there, so the 270 files leave this repo.
    - Later, move to a newer Smithay, which has these fixes: no release since 0.7.0 (2025-06), so a pinned commit or the next release. Tried 2026-12-11 against `18f064c3`: 27 build errors at first, and drag and drop, tablets and pointer constraints were rewritten. Best planned together with zero-copy (8).
31. Look into moving Xwayland to [xwayland-satellite](https://github.com/Supreeeme/xwayland-satellite) (added 2026-12-11): a separate program that runs Xwayland and shows X11 windows to the compositor as ordinary Wayland windows, so Smithay's X11 window manager (the source of 30's bug) and most of src/xwayland.rs wouldn't be needed. To find out first: whether games and Steam behave at least as well (full screen, mouse capture, menus that place themselves), what we'd lose of what src/xwayland.rs does (keyboard grabs, window icons and properties, the window's process), and how it fits with 7 (X11 apps on high-DPI screens).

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

- Make sure all tests pass, all basic functionality works and the UI is consistent.
- Create packages and scripts for major distros (Debian, Ubuntu, Fedora) as well as a Docker image (and make sure that they work; if you need extra testing infra like virtual machines, ask).

## Pinned for later

- Security steps C and D (WebDE-auth, then OIDC/forward-auth, NixOS auto-pairing, Docker), pinned 2026-12-09. Notes for them are under phase 2 and item 5.
- Animations and shell effects beyond what's there now (spring physics, morphing transitions, shader or glass effects, the Dynamic-Island-style bar, the zoomable session canvas). Keep the current simple CSS transitions until then.
- Screen sharing (ScreenCast portal).
- Web login greeter (see 5).
- Kiosk rework (not any time soon): a dedicated kiosk client instead of Chromium on sway (e.g. Cog/WPE WebKit straight on the screen: no browser shortcuts in the way, a local Unix socket to WebDE; but its WebCodecs/OffscreenCanvas support is less proven than Chromium's, and input would need libinput). The bigger win: stop encoding and decoding video to the same machine by showing app windows from their GPU buffers natively with the web shell on top (a small compositor plus a web view, or CEF). Only worth it if WebDE should also be a real local desktop. Until then: Chromium policies to turn off browser shortcuts, and 26.
