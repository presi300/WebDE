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

*Notes:*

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
     - Both done 2026-12-23 (cookie renewal, the certificate warning, and a second review with tests): see done_work.md.
     - Still open from the second review: someone who copies a cookie and keeps using it from the start isn't noticed (both get the same new cookie; it would take binding the login to the browser's key, WebCrypto, or Device Bound Session Credentials once browsers have them). `cgmath` (Smithay's) and `zvariant`/`zbus_names` are unmaintained. Nobody outside has tested WebDE's security.
*Reordered 2026-12-10: streaming comes before the rest of the shell work.*

4. **Streaming:** 18 (2 and 17 are done; the bugs pinned for this pass, 10–15, closed 2026-12-17). *Protocols (15) and zero-copy (8) are done.*
   - 27 (Tailscale/VPN support): its backend (interface binding, `tailscale cert`, `whois`) can go any time (phase 3 is done); its streaming tuning with 18; its UI parts (the address to open, who's connected) from the kit.
5. **The shell, still open:** 16's settings.
6. **The rest:** 10 as filler between larger items; 3's app pinning (large, touches the session core: after it's stable and tested); 23's full docs pass (kept current along the way); 40 (the MCP server), which needs nothing else here first; the extra apps last.

### Dependencies behind this order

- UI after the design system: points with new UI parts are built from the kit (docs/COMPONENTS.md). Points with new UI parts: 3 (stats, preview, who's connected), 16 (their settings), the extra apps.
- 2's render scale for X11/Wine games builds on Xwayland following the browser's scale (was item 7, done: see done_work.md).
- Games and full screen across clients (was bug 6, no longer in the list) before 2's render scale: both change how full-screen sizes are chosen.

### Items

3. Session improvements: ~~add quick session stats, a preview, and who is connected to a session from where~~ (done 2026-12-18, see done_work.md). Add the capability to "pin apps" across sessions. An app can be pinned in the foreground (its window appears in all sessions) or in the background (it appears to be running in all sessions). (I'm unsure of the feasibility of any of these.)
    - *Still open: app pinning (touches the session core; needs a plan of its own). A live preview of a session no tab shows (the compositor drawing a still on its own) was left for later: the preview is the one the last tab took, with its age.*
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
    - *Formatted text both ways, pasting files into apps, and tokens for notifications, and drag and drop between X11 and Wayland apps: done 2026-12-23, see done_work.md.*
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
27. Proper Tailscale/VPN support (added 2026-12-09; the design is under 5's "VPN mode"). Doesn't need WebDE-auth:
    - *Plan agreed 2026-12-17, in five steps: 1. choose the networks served, live (done: `networks`); 2. Tailscale on the server side (done: status, MagicDNS name, whois, `tailscale cert` served by SNI); 3. Settings → Remote access, a step-by-step Tailscale setup (install, operator through pkexec, log in, HTTPS certificates, the address), plus pairing codes (done: a device link's secret is a 12-character code, shown with the link, printed by `webde --login-link --device`, typed on the login page; the setup page and the networks chooser done too); 4. other VPNs through NetworkManager (done: list, connect, remove, import a WireGuard .conf left disconnected, serve on one; asks before cutting off the browser's own connection); 5. docs and tests (done: fake `tailscale`, `nmcli` and `pkexec`; a network-namespace test of serving on a tailnet, its name in links, and whois).* All five done 2026-12-17; to try on the real Tailscale.
    - ~~Listen on the VPN interface by name (plus local), wait for it and re-bind when it restarts; refuse anything from elsewhere.~~ Done 2026-12-17 (`networks`).
    - ~~Tailscale: its host name (MagicDNS) and a real certificate automatically (`tailscale cert`, renewed).~~ Done 2026-12-17: served by SNI for the `.ts.net` name, the self-signed one for the rest. Needs HTTPS certificates on in the tailnet and WebDE's user as tailscaled's operator (step 3's setup).
    - ~~Tailscale: who's connecting (`whois`) for "who's connected", and as an optional extra check ("only these tailnet users"), never as the only login.~~ Done 2026-12-17/18: Devices & sign-in; `tailnet_users`.
    - ~~Streaming tuned for VPNs: relayed (DERP) vs direct connections, WireGuard's smaller MTU.~~ Done 2026-12-18: the relay is shown (Devices, the slowdown notice). The bitrate needs no hint: the congestion controller (18) measures the path itself. The MTU needs nothing: the stream is TCP.
    - ~~WireGuard without Tailscale: the interface binding, and a self-signed or user-provided certificate.~~ Done: `networks`, and the certificates as before.
    - ~~A NixOS option, and docs pushing VPN + WebDE as the recommended remote setup.~~ Done 2026-12-18: `services.webde.tailscale.enable` (and `networks`); the docs recommend a VPN.
30. Smithay, our patched copy (added 2026-12-11). WebDE uses Smithay 0.7.0 with a patch of ours, kept in `vendor/smithay`; vendor/README.md describes the patch exactly.
    - **Push the patched version to a git repository of its own**, and have Cargo.toml (and nix/package.nix) use it from there, so the 270 files leave this repo.
    - Later, move to a newer Smithay, which has most of these fixes (not the parts that are ours): no release since 0.7.0 (2025-06), so a pinned commit or the next release. Tried 2026-12-11 against `18f064c3`: 27 build errors at first, and drag and drop, tablets and pointer constraints were rewritten. (Looked again 2026-12-23: 0.7.1 came out on 2026-12-16, with small fixes, none of which we need. The unreleased code can also drag and drop between X11 and Wayland apps: with it, src/wayland/xdnd.rs can go.) The drawing for zero-copy (src/picture/gpu.rs, `draw`) uses its renderer too.
31. Look into moving Xwayland to [xwayland-satellite](https://github.com/Supreeeme/xwayland-satellite) (added 2026-12-11): a separate program that runs Xwayland and shows X11 windows to the compositor as ordinary Wayland windows, so Smithay's X11 window manager (the source of 30's bug) and most of src/wayland/xwayland.rs wouldn't be needed. To find out first: whether games and Steam behave at least as well (full screen, mouse capture, menus that place themselves), what we'd lose of what src/wayland/xwayland.rs does (keyboard grabs, window icons and properties, the window's process), and whether X11 apps stay as sharp and as well told of the scale as now (was 7, see done_work.md).
40. An MCP server (added 2026-12-22): an AI assistant (Claude Code, for one) can see and use a desktop in WebDE. *Not planned in detail yet: a plan, and a mockup of its settings and the sign in the bar, before building.*
    - **What it can do:** list, start and end sessions; list, launch, focus and close windows; get a picture of a window; click, scroll, type and press keys; read and set the clipboard.
    - **How it connects:** `/mcp` on WebDE's own server (HTTP), so it works on the same machine and over a VPN (27). Claude.ai's connectors need a public HTTPS address and OAuth: later, with security steps C and D (pinned).
    - **Who may:** off by default. Each assistant has a token of its own, listed in Devices & sign-in and revoked there. While one is at work, the bar says so and has a Stop button.
    - **Where:** in a session of its own by default, because a session has one pointer and one keyboard focus, and it would fight the user for them. The user can open that session to watch or take over. Letting it into one of the user's sessions is a permission of its own.
    - **What's there already:** the session takes input per window, `spawn`, `close`, `configure` and the clipboard (docs/reference/wire-protocol.md), says which windows there are, and can read a window's pixels back from the GPU (src/picture/gpu.rs).
    - **What's missing:** a request for a window's picture as a PNG; a kind of connection that isn't a page; and, the largest part, who decides the windows' sizes and stacking in a session nobody has open (the page does that now).
    - **To say plainly in its settings:** its session isn't a sandbox (apps run as the user, with their files), and a web page or document it reads can try to talk it into something.
    - Not this item: an assistant built into the shell (WebDE as an MCP *client*), a larger project of its own.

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
- Create packages and scripts for major distros (Debian, Ubuntu, Fedora) as well as a Docker image (and make sure that they work; if you need extra testing infra like virtual machines, ask). *Done 2026-12-23: CI, the website, `.deb`s for Debian 13 and Ubuntu 26.04, and the Docker image (docs/RELEASING.md).* Left:
    - *The licences of the libraries built into the program, in the packages: most ask for their notice to go along.*
    - *The login screen and kiosk in the `.deb`: `nix/session.nix`'s script has to work without Nix.*
    - *Fedora. An AppImage and ARM if people ask.*
    - *`nix run` outside NixOS: the package looks for GPU drivers in `/run/opengl-driver` only, so most likely it runs without the GPU there. Try it, then fix it or say so in the README.*

## Pinned for later

- Security steps C and D (WebDE-auth, then OIDC/forward-auth, NixOS auto-pairing, Docker), pinned 2026-12-09. Notes for them are under phase 2 and item 5.
- Animations and shell effects beyond what's there now (spring physics, morphing transitions, shader or glass effects other than 38's wallpapers, the Dynamic-Island-style bar, the zoomable session canvas). Keep the current simple CSS transitions until then.
- Web login greeter (see 5).
- Other ways of streaming than the WebSocket (WebTransport over QUIC, or WebRTC), pinned 2026-12-17 (the user's choice: not two ways of streaming to maintain for now; remote use does matter). Their gain: a lost packet only holds up what it belongs to, so sound, the cursor and other windows go on; video still needs a keyframe or intra refresh to skip a lost frame. Their cost: the WebSocket stays as the fallback (UDP is blocked on some networks, Safari only has it lately), WebTransport refuses self-signed certificates (fine with Tailscale's, 27), and QUIC takes more CPU. Look again if the TCP work (18) leaves hitches on real remote connections. *Looked at again 2026-12-17, after the TCP work and HEVC: "maybe later" (the user's choice).* What it could gain: nothing on wired, home Wi-Fi or a good Tailscale link; on a lossy mobile link at most the gap measured on the simulated train (frames 21.7 → 16.9/14.3 a second at 1/4 % loss, round trips doubled, sound stalls 11 → 17–19 a minute), mostly for sound, the cursor and other windows. If done: WebTransport (quinn + the wtransport crate, not a QUIC of our own: browsers only speak the standard), with WebDE's own framing on top (each video frame on a stream of its own, sound and the cursor on others or as datagrams), the WebSocket kept as the fallback; not WebRTC (its media tracks don't fit windows with shapes, stills and video). Self-signed certificates only by fingerprint and valid 14 days at most, so with `tailscale cert` (27). Start with a prototype: sound and the cursor over WebTransport, measured on the simulated train, before video.
    - *Looked at a third time 2026-12-22 (the user asked). First record what TCP resends (done the same day), then decide with figures from real remote use.*
        - *Real remote use that day (about 2½ hours, 19–21 UTC, 4 Mbit/s of video): 57–59 frames a second in the usual second, answers 130 ms in the middle but over 630 ms in 1 second of 20, and a gap of over 120 ms in 27–33 % of the seconds with video. So there are hitches left.*
        - *Whether UDP would help isn't known: the log can't tell lost packets (it would) from data queueing on the link (it wouldn't). One connection looked at that evening had resent about 0.07 % of its data, 80 times in 122 MB: little, but it may not be the connection the hitches were on.*
        - *Done 2026-12-22, to find out: `server.log` has the system's TCP counters for each tab's connection, every busy second at `debug` (src/server/link.rs, docs/guide/logs.md). Next, after a remote session or two: compare them with the session log's `slow` lines. Hitches next to resends speak for UDP (then video too, with spare data to rebuild lost packets, not just sound and the cursor), hitches with a long round trip and no resends for the pacing (src/picture/net.rs).*
        - *Measured 2026-12-23, a game (Warframe, Wine's Wayland driver, full screen at 2940×1846) over Tailscale, best round trip 40 ms: 106 of 186,329 packets sent again (0.06 %). Of 219 seconds, 43 had a hitch (a gap over 100 ms, or an answer over 250 ms); only 8 of those had a resend in the same second or the one before. So UDP would hardly have helped there; a train or mobile data may differ. What did stand out:*
            - *The game's frames went through the CPU, about 29 ms of work each instead of about 9: WebDE took the window for see-through, because Wine's game is a solid surface over an empty window. Fixed the same day (`frame::unsure`): about 8 ms, and 60 frames a second instead of 40.*
            - *A big change of the bitrate opened a new encoder, and so sent a keyframe that queued on the link: 18 times in 2½ minutes; 19 of that run's 28 hitch seconds were in or right after one, against 13 of its 115 others. Such a keyframe is up to 1.3 MB at that size and 10 Mbit/s (RX 6800 XT), whatever buffer or frame size is asked for. FFmpeg can't change VAAPI's bitrate without one. Done 2026-12-23: only when it lasts and makes a difference (`src/picture/bitrate.rs`). On a simulated link that swings between 6 and 20 Mbit/s, two runs of noise each: 5–6 encoders opened before, 2–3 after; the slowest twentieth of answers 0.9–1.1 s before, 0.6 s after. With the game: one change in 1½ minutes.*
            - *If hitches are left at changes: libva itself takes a bitrate with any frame, which would mean encoding without FFmpeg, or patching its calls.*
        - *Measured again the same day with both fixed (Warframe, 86 s, same link, to a Mac, Tailscale direct): 60 frames a second at 15 Mbit/s, where it was 40 at 6.5. 82 of 116,490 packets sent again (0.07 %), as before, but now they're what's left: of 17 hitch seconds while playing, 8 were next to a loss with an ordinary round trip (UDP could help), 6 next to one with a long round trip (the link was overfull: it couldn't), 2 while TCP held data back after losses, 1 neither. In the last 25 s TCP's window had shrunk from about 27 to 12 Mbit/s, and the bitrate from 15 to 8.6. One short session: little to go by.*
        - *So for video, UDP would need spare data to rebuild a lost packet (sending it again takes a round trip, as with TCP) and a pace that doesn't halve with each loss.*
        - *Prototype built and measured 2026-12-23; pinned again, by the rule agreed on before (local branch `udp-prototype`, not to be merged; all figures in its `prototype/udp/README.md`). A made-up game's video (60 frames a second, 15 Mbit/s) under WebDE's own rules, to Chromium over simulated links of 40 ms: the WebSocket against WebTransport with 15 % spare data and a pace that slows down for a queue, not for a stray loss.*
            - *Lost packets, it solves: with 0.07 % lost, 2.5 pauses over 100 ms a minute became none, and 6.9 Mbit/s became 15.3; with 1 % lost, 80 became none, and 1.7 Mbit/s became 15.3. Losses in bursts: about none either way. Processor use: 2.6 % of a core instead of 0.8 to send, 6 instead of 3 in the page.*
            - *An overfull link, it makes worse: two pauses in each of 11 runs, where the WebSocket had one in each. With no spare data while the link is full: 1.25, so about the same.*
            - *Uneven delivery (bursts 5 to 40 ms apart, as on bad Wi-Fi), it makes much worse: 66 pauses a minute against 10, the longest 5 s against 0.8. The pace takes the unevenness for a queue. So the work would be in the pace, one that tells the two apart, more than in the spare data; try it on such a link first.*
            - *Most of the gain in bitrate comes from the pace alone (just sending again, no spare data); the spare data removes the short hitches (over 50 ms) after each loss: 72 a minute became 0.5. BBR instead (quinn's, as a stand-in for the system's own over TCP) does well with losses, but had 28 pauses a minute on the overfull link.*
            - *Seen on the way, about today's WebSocket: on an overfull link the one pause (0.3–0.4 s) comes with the fall of the bitrate, from its keyframe (none with a small one, 3 runs).*
            - *Fixed 2026-12-23: the bitrate fell too late on an overfull link. What got through was taken for all the video needs, though the link held it back, so the wait began again. A game's video at 1080p on a link that goes from 20 to 5 Mbit/s, 6 runs each: lowered after 5 s instead of 11, and 2.9 s in gaps over half a second instead of 5.4 (of 14 s).*
            - *Done 2026-12-23, to be judged by eye (a commit of its own, easy to take out): a big game whose bitrate falls below 0.03 bits a pixel goes on at half its width and height until the bitrate rises (`softer` in bitrate.rs), since the keyframe is then 74 kB instead of 205 (8 Mbit/s, 2940×1846). In tests with that size, 25 to 8 Mbit/s: the slowest answer after the fall about 270 ms instead of 390 in three runs of four, one much worse; gaps no clearer. If Warframe looks too soft for it, take it out.*
            - *Fixed 2026-12-23: the picture stayed poor long after a link's bad spell. Warframe over Tailscale, on a connection that came and went: after 15 bad seconds it stayed at 3.3 Mbit/s (and half size) for over a minute, with nothing waiting to be sent, until the page was loaded again. Each choke within the spell counted as one more failed try at going faster, so the limit rose by only 0.5 % a second. Now only choking again at about the same rate counts (`CEILING_THERE` in net.rs). In a simulated spell on a 30 Mbit/s link: back at 16 Mbit/s 30 s after it, where it was still at 4 after 35. The price: on a link that stays slow, 6 tries at going faster in 5 minutes instead of 5.*
            - *Fixed 2026-12-23: scrolling and switching windows from afar was choppy and blurred, unlike games. Four causes. (1) Linux takes a connection that paused back to a slow start (`tcp_slow_start_after_idle`; in a real session the seconds after a pause began with 34 packets allowed at the median, otherwise 247): the NixOS module turns that off for the machine, elsewhere it's in the docs, and `server.log` says if it's on. (2) A scroll that began 0.4 s ago was judged by what got through in a whole second, so one choke halved the estimate and more. (3) The limit after a choke could never be disproved by a window that may use only half of it, didn't rise while nothing was sent, and pauses counted as "the link has been slow for 2 s". Simulated (40 Mbit/s, 66 ms, eight scrolls): after the first choke 13.5 Mbit/s instead of 4.6. (4) A full-screen browser on a Mac slides its menu bar in when the pointer reaches the top, and every step of it resized each maximized window, up to 13 full pictures in half a second: now they wait until the size holds still.*
            - *A shaky test, from before this: `test_a_file_dragged_to_another_app[wayland to x11]`, by mouse or finger, fails in some runs of the whole wire suite (2 of 3 at `469ad17`, 2 of 10 after), never by itself (10 runs). The page waits for a drag to start (`dnd` with `on`) that doesn't. Not looked into yet: the test, or WebDE missing a drag now and then.*
            - *And a stream that started at full rate on a cold connection fell to 1.5 Mbit/s on a perfect 30 Mbit/s link, and was still there 25 s later: what got through in TCP's slow start was taken for all the link carries. Real sessions do start low a lot (in one, 587 of 1,625 big videos below 3 Mbit/s; in another, 83 % of such starts came after a quiet spell), though some of those links may have been slow. Fixed the same day (`Ceiling::guess` in net.rs): 2.2 → 15.3 Mbit/s on that link, 8 runs each, and no difference beyond chance with losses or uneven delivery.*
        - *What changed since: every major browser has WebTransport (Safari since 26.4, March 2026), and Safari seems to take certificates by fingerprint too. Chrome asks before a public page reaches a local address, which by the draft doesn't concern a page from that same address. Not found out: whether wtransport (0.7.2) works with Safari, which is said to be strict about the draft's settings.*
        - *Costs unchanged, and one more: it would bring in tokio and quinn (WebDE's server is threads only), and a UDP port to open in the firewall.*
- Kiosk rework (not any time soon): a dedicated kiosk client instead of Chromium on sway (e.g. Cog/WPE WebKit straight on the screen: no browser shortcuts in the way, a local Unix socket to WebDE; but its WebCodecs/OffscreenCanvas support is less proven than Chromium's, and input would need libinput). The bigger win: stop encoding and decoding video to the same machine by showing app windows from their GPU buffers natively with the web shell on top (a small compositor plus a web view, or CEF). Only worth it if WebDE should also be a real local desktop. Until then: Chromium policies to turn off browser shortcuts, and 26.
- Mirrored sessions (was 1: the same session in several places at once), pinned 2026-12-19 as "maybe later" (the user's choice, for the drawbacks below). Worked out so far:
    - *One session, one seat, several clients. "Bring it here" stays the default, mirroring an option next to it. The session follows one client's size and scale; a button in the bar switches it to the client that clicks it. If that client leaves, the size stays about 10 s, then follows the one used last. Each client draws its own bars at its own size, and scales the windows to fit between them.*
    - *Pictures: every window has one stream and one record of what its viewer has (29 gave each window's own tab a connection, but a window still has only one viewer). Either one shared stream, encoded once (preferred: cheaper to build and run, but the slowest client sets the quality for all), or one per client (each its own quality, but games cost the GPU twice as much, and the picture code is reworked).*
    - *Input: whoever moved last has the pointer; while a button is held, the others' movements don't count. The followed client makes the automatic window decisions; what's done on any client is passed on.*
    - *Earlier notes:*
        - *Discussed 2026-12-17:* feasible. (Corrected 2026-12-19: 29 gave only part of the core, see Pictures above.)
        - *Two people in one session with separate cursors (multi-seat) was looked at and isn't worth it: Wayland apps know one keyboard focus and one pointer per seat, and most apps and toolkits handle a second seat badly or not at all. Instead:* the page draws where the other viewer's pointer is (a marker, not a real second cursor), and control is handed over: one viewer drives (keyboard, pointer, controllers), the other watches until they take or are given control.
        - *Discussed 2026-12-18, parked for now:* both viewers could use the pointer at once without a handoff, by faking it: the compositor keeps one pointer, and whoever moved last owns it (apps only see one pointer that jumps, and they don't mind). Each page draws the other viewer's pointer as a marker. What breaks is anything that lasts while a button is held (drags, selections, drawing, the press grab, open menus), so while one viewer holds a button the other's motion only moves their marker. Pointer lock (games) stays with the viewer who took it. One keyboard focus for both. A "watch only" viewer stays possible.
