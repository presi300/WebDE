# Future work

Work for whenever I have more Claude tokens. Finished points are moved to [done_work.md](done_work.md), with what was done; numbers stay the same, so a missing number is done.

## Rules

- Follow the order below. New UI is built from the kit 11 and 12 made (docs/COMPONENTS.md), in its style.
- After completing a point, write a summary containing the exact things done.
- Before implementing large things, show me a plan and wait for approval.

## Bugs

Keep these in mind while working on improvements. They need to be fixed ASAP, but in a way that doesn't result in duplicated work (e.g. no need to fix a UI bug right before rewriting that UI, as the rewrite may fix the bug or reintroduce it later). Fixing bugs has higher priority than the improvements.

4. Steam Big Picture mostly works without fuss, however games failed to launch and its overlay struggled getting controller input. Controllers worked perfectly fine otherwise (Mac client). *Waiting for a bug report with Steam run at the Debug log level.*
10. Some apps (notibly games) still do not play well when they try to launch in "fullscreen" mode *big improvements have been made to this*
11. I've noticed the session framerate reach as high as 150FPS when displaying certain apps (notibly telegram-desktop), despite a supposed 60FPS cap... Is there a technical reason for this or is it a bug? 
More will be added as I use WebDE more.
*(12–15: not seen for a while now (the user, 2026-12-17). Left here until they come back or are closed.)*
12. Fullscreen bug: A game (warframe, running on wayland via PROTON_ENABLE_WAYLAND) has a bug with running extremely poorly until I moved it to "windowed" mode, after which the performance became normal-ish (though still somewhat poor for running on the kiosk), notably, the performance issues and mouse skipping were less pronounced when running in Xwayland, though Xwayland had a separate bug where mouse inputs completely broke when the game was running in "Fullscreen" mode (the cursor just started going crazy) 
13. The same game also has mouse skipping issues, as well as the performance being suboptiomal
14. The rest of the shell seemed to slow down a ton when a game is running, even in the background, barely being able to maintain 20FPS on the kiosk with a ton of compression
15. Games slow down for a few seconds now and then, though the game and WebDE both say 60 FPS; the same with and without VSync (2026-12-16, Warframe, with zero-copy).

*Pinned 2026-12-09: 10–14 wait for the optimization and rendering pass, then are looked at together. Notes so far:*
- *11: probably not a broken cap. The cap applies to each window (src/session/pump.rs, `can_send`), while the fps counter adds up the frames of every window and popup in the session (web/public/net-worker.js), so several surfaces updating at once add up past 60. To decide then: count the busiest window instead, or cap the whole session (which may also help 14).*
- *12–14 need data. The log has it now, at debug (see 15 in done_work.md): pointer locks and movements, full-screen sizes, and per busy window and second what was drawn, sent, read, composed and encoded. Then a live session: the user plays Warframe (A: Wayland fullscreen, B: Wayland windowed, C: Xwayland fullscreen until the cursor breaks, D: game in the background while using the shell) and says in chat what happens; Claude follows the session log and samples CPU/GPU from /proc and the driver.*
- *A suspicion for 14: a game rendering uncapped (ignoring frame callbacks) takes the GPU from the kiosk's Chromium on the same machine.*
- *From Warframe under Xwayland on the kiosk at 2560×1440, 2026-12-11 (what's fixed and the figures are in done_work.md, under bug 10 and item 8):*
  - *10, the game's window down and to the right until clicked, and borderless not filling the screen: fixed 2026-12-11, to be confirmed with the game. Wine marks the window full screen before showing it, which wasn't read (vendor/README.md, 4); the screen apps know was without the bars (2560×1396); and a full-screen window was resized each time the bars came and went. Reproduced with a small Direct3D program under Wine 11.*
  - *12, the mouse going wrong after changing display mode or resolution: probably fixed 2026-12-11 with the same change, to be confirmed with the game. The bars' coming and going changed the rounding, so the game flipped between 1633×1025 and 1633×1026 as it switched. With that flipping, the test game under Wine got stuck in full screen after asking for a window. Warframe's log has it playing for two stretches after the switch without the mouse held: Xwayland holds it only if the game's area lies inside its window, which one pixel breaks (not reproduced). If it comes back: look at whether `pointer lock: window N` follows the switch in the session log.*
  - *13, mouse skipping: not seen any more with zero-copy (2026-12-16). If it comes back: with the pointer locked, movement comes once per frame the kiosk's browser draws (`pointermove` only), and those movements aren't in the log yet.*
  - *15: in 245 s of steady play in that session's log, the game twice went to about half the frames (23–37 a second) for 4–5 s. Both the frames drawn and the frames sent dropped, with encoding as fast as ever, so something held the game back. Cause unknown. The log's line for each busy second now also has the longest gap between frames, how long frames waited for the encoder and the browser, how long the app waited to draw on, and the browser's slowest answer: play until it happens on a build with that, then read those lines.*
  - *15, pinned 2026-12-16 (the user's choice). Another session (04:12 local time): when it was felt, WebDE sent 59.99 frames a second with no gap over 19 ms, 7 ms to encode, answers within 5 ms, and the browser decoding on the GPU. So that one came after WebDE. Suspected, not proven: the kiosk's screen refreshes at 59.95 Hz and WebDE sends at 60 by its own clock; the two drift past each other every 20–25 s, and while they're nearly in step some frames show twice and others never. Since then the page counts frames never shown and names that cause ("This browser skips frames", item 33 in done_work.md): look there first when it's felt again. Next: if that confirms it, follow the screen's real rate and timing (costs up to a frame of delay).* *Since then (2026-12-16) the page evens such pictures out when two come for one refresh often (done_work.md, 18): see whether it's still felt.*
  - *Still to measure: the desktop's smoothness with a game behind it.*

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
*Reordered 2026-12-10: streaming comes before the rest of the shell work.*

4. **Streaming:** the bugs pinned for this pass (10–15), 18, then 17 (2 is done). *Protocols (15) and zero-copy (8) are done.*
   - 27 (Tailscale/VPN support): its backend (interface binding, `tailscale cert`, `whois`) can go any time (phase 3 is done); its streaming tuning with 18; its UI parts (the address to open, who's connected) from the kit.
   - 29 (a window in its own tab): its server part (more than one output, a second kind of connection) can go any time (phase 3 is done), as it touches the session and stream core; its UI parts (the button, the prompt, the output-only tab) from the kit.
5. **The shell, still open:** 26 (PWA), 3's UI, 16's settings.
6. **The rest:** 10 as filler between larger items; 1 and 3's app pinning (large, touch the session core: after it's stable and tested); 23's full docs pass (kept current along the way); the extra apps last.

### Dependencies behind this order

- UI after the design system: points with new UI parts are built from the kit (docs/COMPONENTS.md). Points with new UI parts: 3 (stats, preview, who's connected), 16 (their settings), 17 (game overlay), the extra apps.
- 2's render scale for X11/Wine games builds on Xwayland following the browser's scale (was item 7, done: see done_work.md).
- Games and full screen across clients (was bug 6, no longer in the list) before 2's render scale: both change how full-screen sizes are chosen.

### Items

1. Mirrored sessions (the ability to view the same session from 2 places).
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
10. Smaller polish:
    - Clipboard: rich text (HTML) and files, both ways (only text and PNG cross now).
    - Drag and drop between X11 and Wayland apps (XDND bridge), and out of WebDE to the browser's device.
    - Pointer lock: get the game the pointer back after Esc without an extra click, where browsers allow it.
    - IME: give the browser's input method the app's surrounding text.
    - Notifications: send `ActivationToken` (an xdg-activation token) before `ActionInvoked`, as the spec says (found by 9's session test, 2026-12-09). Apps come to the front after a click on their notification anyway (the 5 s grace after a click in the shell), but with the token they don't depend on it.
    - Pens: an app that knows pens can't start a drag and drop with one (Smithay takes drags only from a mouse or a finger).
    - WebDE's own file dialog covers the whole desktop, whichever window asked.
    - Still to try with the real thing (from 15): SDL3 games, which may move from X11 to Wayland; a pen in Krita; a touchpad pinch; Safari.
12. More shell customization, towards something like KDE's (the rest of 12 is done, see done_work.md). What's missing is still to be listed. For later (2026-12-10).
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
    - *Slow links: done 2026-12-16, see done_work.md. Still open:*
        - *Half see-through text (a terminal with a see-through background): its shape changes with every line, so it's still sent as lossless stills. It would need the transparency as a video of its own.*
        - *Not tried on a real slow link, only on simulated ones. With Zen on a good link: better (the user, 2026-12-16).*
        - *Text next to something moving is sharp since 2026-12-17 (done_work.md, 18). Left soft: up to 32 pixels around what moves, a window's see-through edge, and without GPU encoding what's between two things that move at once.*
    - Next (decided 2026-12-17), in this order:
        1. Connections that lose packets. Everything goes over one WebSocket (TCP): a lost packet holds up all behind it (video, sound, cursor, other windows) until it's sent again. First measure it: packet loss on the simulated links (tests/browser/support/link.ts), and the hitches it makes in video, sound and input. Then, measured again after each:
            - Measured 2026-12-17 (40 ms round trip, 40 Mbit/s, 0.5–2 % loss each way, a 60 fps animation with sound): video kept 58–60 fps, but 33–66 frames a minute came over 50 ms late (about one round trip: the resend), and sound ran out 12–21 times a minute (its buffer held 40 ms).
            - *Done 2026-12-17:* sound that rides out stalls: the buffer grows by the length of each stall (up to 200 ms, 500 since the train work) and shrinks by 10 ms after each calm 10 s (web/packages/client/src/session/audio.ts). Stalls are told from sound that ended by the backlog arriving at once. Measured: 0–1 stalls per 20 s at 0.5–2 % loss, the buffer settling at 60–150 ms.
            - *Done 2026-12-17:* the system's send queue kept short (`TCP_NOTSENT_LOWAT` 128 KiB, src/server/http.rs). Measured at 1 % loss, three runs each: frames over 50 ms late 51 → 39 a minute, worst round trip 72 → 62 ms; the session's queue is in order, so its gain is small.
            - *Done 2026-12-17:* mobile data on a train (the user's: about 3 fps and 40 KiB/s while a speed test showed over 20 Mbit/s; the logs said "congested" throughout, answers taking 0.45–3.7 s). The cause was WebDE, not the link: it took the radio's uneven answers for a queue of its own, so it planned for a tenth of the link and kept at most 8 frames in flight. Now the link's usual unevenness (small messages sent while nothing else is on the way) is set aside, a queue counts only if it held for half a second, the estimate is never below what just got through, up to 30 frames are in flight, and sound keeps up to 500 ms ahead. Settings → Streaming says when the connection answers unevenly. Simulated train (20 Mbit/s, 120 ms, uneven slots, a 2.5 s tunnel every 20 s), scrolling a page, a minute each, before → after: pictures drawn 9.7 → 21.5–21.9 a second (median of the seconds that move: 10–16 → 23–26 fps), received 16 → 36–45 KiB/s, sound stalls 34–36 → 8–18. Over 200 ms without a new picture still happens 40–50 times a minute: that's the link (the tunnels and the radio's bunching), not WebDE. The speed estimate stays low and noisy on such a link, but no longer limits the frame rate.
            - Measured 2026-12-17, what UDP could gain at most on that train: the same runs with bursty loss as well (netem gemodel, about 1 % and 4 % of packets, two runs each at 4 %). Pictures drawn 21.7 → 16.9 (1 %) and 14.3 (4 %) a second, median round trip 0.28 → 0.54–0.79 s, sound stalls 11 → 17–19 a minute. UDP would win back at most that gap, and less in practice: a lost video packet still costs its frame and the next ones until a keyframe or intra refresh, so it helps sound and the cursor more than video. Without loss (most of what a train does) it wins nothing. At about 11 % loss the run didn't finish.
            - Not needed on these figures: BBR (fps holds at 2 % loss) and intra refresh (over TCP nothing is lost, so video never needs a keyframe to recover). Look again if real remote connections show hitches. Was: BBR for WebDE's connections (losses don't halve the speed). Not allowed without admin rights on most systems (here only reno and cubic): a NixOS module option and a note in the docs; never changed for the user. And video that recovers without a big keyframe (intra refresh, if VAAPI does it here).
        2. *Done 2026-12-17:* HEVC video next to H.264 (`stream.codec` auto/h264/hevc: config.toml, `--codec`, `WEBDE_CODEC`, and each browser in Settings → Streaming). Measured on the RX 6800 XT (VAAPI, same quality by XPSNR): a film 35–40 % less data; a detailed scene in motion 5–10 % less at high bit rates but far less at low ones (3.0 vs 5.9 Mbit/s; H.264 can't go below 4.7 on it, HEVC reaches 0.8); scrolling text 13–16 % less up to 6 px a frame, but 6× more at 10 px a frame (its HEVC encoder loses the motion). Encoding takes as long. So Automatic gives HEVC to games, videos and full-screen windows only. Only the GPU encodes it. Chromium on Linux decodes it only with VAAPI forced on, and then mostly fails (WebDE's stream decodes cleanly with FFmpeg): a page whose HEVC decoder fails three times asks for H.264. The user tried it the same day (HEVC chosen for every window): lower latency and steadier streaming than H.264, no decoding trouble.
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
    - Later, move to a newer Smithay, which has most of these fixes (not the parts that are ours): no release since 0.7.0 (2025-06), so a pinned commit or the next release. Tried 2026-12-11 against `18f064c3`: 27 build errors at first, and drag and drop, tablets and pointer constraints were rewritten. The drawing for zero-copy (src/picture/gpu.rs, `draw`) uses its renderer too.
31. Look into moving Xwayland to [xwayland-satellite](https://github.com/Supreeeme/xwayland-satellite) (added 2026-12-11): a separate program that runs Xwayland and shows X11 windows to the compositor as ordinary Wayland windows, so Smithay's X11 window manager (the source of 30's bug) and most of src/wayland/xwayland.rs wouldn't be needed. To find out first: whether games and Steam behave at least as well (full screen, mouse capture, menus that place themselves), what we'd lose of what src/wayland/xwayland.rs does (keyboard grabs, window icons and properties, the window's process), and whether X11 apps stay as sharp and as well told of the scale as now (was 7, see done_work.md).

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
- Other ways of streaming than the WebSocket (WebTransport over QUIC, or WebRTC), pinned 2026-12-17 (the user's choice: not two ways of streaming to maintain for now; remote use does matter). Their gain: a lost packet only holds up what it belongs to, so sound, the cursor and other windows go on; video still needs a keyframe or intra refresh to skip a lost frame. Their cost: the WebSocket stays as the fallback (UDP is blocked on some networks, Safari only has it lately), WebTransport refuses self-signed certificates (fine with Tailscale's, 27), and QUIC takes more CPU. Look again if the TCP work (18) leaves hitches on real remote connections.
- Kiosk rework (not any time soon): a dedicated kiosk client instead of Chromium on sway (e.g. Cog/WPE WebKit straight on the screen: no browser shortcuts in the way, a local Unix socket to WebDE; but its WebCodecs/OffscreenCanvas support is less proven than Chromium's, and input would need libinput). The bigger win: stop encoding and decoding video to the same machine by showing app windows from their GPU buffers natively with the web shell on top (a small compositor plus a web view, or CEF). Only worth it if WebDE should also be a real local desktop. Until then: Chromium policies to turn off browser shortcuts, and 26.
