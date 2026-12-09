# Future work

Work for whenever I have more Claude tokens.

## Rules

- Follow the order below. New UI waits for 11 and 12, to avoid writing UI elements and then having to rewrite them in a new style.
- After completing a point, write a summary containing the exact things done.
- Before implementing large things, show me a plan and wait for approval.

## Bugs

Keep these in mind while working on improvements. They need to be fixed ASAP, but in a way that doesn't result in duplicated work (e.g. no need to fix a UI bug right before rewriting that UI, as the rewrite may fix the bug or reintroduce it later). Fixing bugs has higher priority than the improvements.

1. We do not handle mouse side buttons at all currently. *Fixed 2026-12-09.*
2. Remote (non-kiosk) sessions can try and connect to the kiosk session, which causes them and sorta the entirety of WebDE to break. *Fixed 2026-12-09.*
3. Semi-frequent, intermittent crashing of the server side... could not determine exact pattern (noticed while running in kiosk mode, could be related to 2 and 5... 2, 3 and 5 could be related). *Likely fixed with 5 (2026-12-09); watching for crash reports.*
4. Steam Big Picture mostly works without fuss, however games failed to launch and its overlay struggled getting controller input. Controllers worked perfectly fine otherwise (Mac client). *Waiting for a bug report with Steam run at the Debug log level.*
5. Sessions appear to be broken: using them or messing around seems to get the server stuck in a "too many open files, failed to start session" state, even when not in kiosk mode (have not experienced this when running WebDE through nix develop/cargo run --release). *Fixed 2026-12-09.*
7. Touchpad scrolling is clunky: sometimes the wrong element scrolls, and content scrolled past its end stays half off-screen until scrolled back by hand (only with a touchpad). Cause: touchpad scrolling reaches apps as finger scrolling, but the end of the gesture (`axis_stop`) was never sent, which GTK/Qt wait for to snap back and to let go of the scrolled widget. *Fixed 2026-12-09: the page ends a touchpad scroll after 150 ms without scrolling (or when the pointer leaves the window) and the session sends `axis_stop`.*
8. Apps (notably telegram-desktop) force themselves onto the screen even when minimized when receiving a notification *Fixed 2026-12-09: an app's request to come to the front (xdg-activation) was granted whenever its token was under 10 s old, and the page un-minimized and raised the window; Telegram makes a fresh token on each message. Now, as in KWin and GNOME, only requests from the user's input in the focused window, or within 5 s of a click on a notification or tray item in the page, go through; the rest are ignored (logged at debug). Checked with a test client: a request on its own is refused (it went through before the fix), one for a click in the window and one after a notification click go through.*
9. Some apps still do not handle scaling from a client with a bigger screen to a client with a smaller screen well, notably telegram-desktop (the app initially renders at an absurd size, requiring the window to be moved around a bit in order to scale properly... though it's not entirely consistent) *Fixed 2026-12-09: reproduced with Telegram in two headless tabs (2560×1440 → 1280×800, and → 1440×900 at scale 2). Maximized windows were already refitted; an ordinary window kept its big-screen size and place (2000×1300 at x=200 on a 1280×800 screen) because the page refitted only maximized and fullscreen windows, and nothing asked the app for a new size. Now a window too big for the screen, when it arrives from another tab or when the tab shrinks, is asked to fit the desktop and moved into view (once per change, so an app with a bigger minimum size keeps it); windows that fit are only kept within reach.*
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

## Improvements

### Order, to avoid doing work twice

Phases in order; within a phase, earlier items unblock or make later ones cheaper.

0. **See what breaks:** 20 (log levels, readable crash logs). Bugs 3 and 5 can't be diagnosed without it.
   - Done 2026-12-09 (see docs/REFERENCE.md: Logs).
1. **Bugs:** 5 (too many open files: likely a file-descriptor leak, maybe the cause of 3), then 2, then re-check 3. Then 1 (small, fits anywhere) and 4.
   - 2026-12-09: 5, 2 and 1 fixed; 3 likely fixed with 5 (watch for crash reports); 4 waits for a bug report with Steam run at the Debug log level.
2. **Security:** 5's backend (tickets, pairing, the strict "local" check, WebDE-auth). Its login pages wait for phase 4. Approved plan (2026-12-09), in steps:
   - A) Every browser logs in: one-time links, device cookies, the strict local check, Settings → Devices. *Done 2026-12-09* (see docs/REFERENCE.md: Logging in).
   - B) Tickets + pairing: shared crate, fuzzed. *Done 2026-12-09* (crates/webde-ticket, src/trust.rs; see docs/REFERENCE.md: Login services).
   - Password and device locking (approved 2026-12-09, before step C). *Done 2026-12-09* (src/password.rs; see docs/REFERENCE.md: The password).
     - Logins without WebDE-auth are link/QR pairing only.
     - A WebDE password is required: config `password_file`/`password_hash`/`WEBDE_PASSWORD`, `webde --set-password`, the kiosk's setup screen, or Settings. It only unlocks paired devices, never pairs new ones.
     - Each device locks after its own time (default 14 days unused; the kiosk at start and after 10 minutes idle), changeable per device in Settings (needs the password).
     - Changing the password locks every other device (they stay paired). 5 wrong tries unpair a device; the kiosk only gets delays.
     - A hand-off between this machine's addresses.
   - C) WebDE-auth: axum/tokio/SQLite; passkeys, password + TOTP, recovery codes, plain login pages restyled in phase 4. *Pinned (see Pinned for later).*
     - WebDE-auth must only send tickets back to addresses registered for that WebDE (the login page passes `return=<origin>`; never trust it unchecked), and should record the address it paired with.
   - D) OIDC/forward-auth, NixOS auto-pairing + Docker. *Pinned with C (it builds on WebDE-auth).* VPN mode moved out to its own item, 27 (it doesn't need WebDE-auth).
   - Decided: the one-time-link pairing (device links) stays as an option after WebDE-auth exists (good for kiosk systems and simple setups), not removed; it can be turned off.
   - Hardening from the security review (2026-12-09). Verdict: fine on a LAN or VPN, not for the open internet yet. Kiosk-side fixes left out on purpose.
     - Small ones, folded into 24's plan (phase 3): fuzz the HTTP request parser and everything reachable before login (`/login`, `/handoff`, `/api/pair`, `/api/auth/drop`, static files); per-address connection limits; security headers (Content-Security-Policy, `frame-ancestors`, HSTS over HTTPS); the `__Host-` cookie prefix over HTTPS (old cookie name still accepted, so nobody is logged out); docs saying WebDE wants its own host name, as cookies aren't separated by port (other services on the same name receive it).
     - Cookie rotation: renew the device cookie regularly so a stolen copy goes stale, instead of one bearer cookie for a year. Backend only; after 24.
     - Self-signed certificate: a warning in Settings when the certificate isn't trusted (UI, so after 11/12), and getting a real one automatically with `tailscale cert` (with 27).
3. **Groundwork before the UI rewrite:** 24 (readability, refactor), 22 (one settings model: file, Nix, environment, UI), 19 (the compositor/shell API that 11's widgets are built on), 9's backend tests and 21 (recovery).
   - Plan for 24 (approved 2026-12-09):
     1. Safety net first (a piece of 9): turn the ad hoc test scripts into one command, `nix develop -c ./tests/smoke.sh`. It starts WebDE on a spare port with its own folders and checks logins/locking/hand-off, creating a session, an app opening and sending frames, keyboard and mouse input reaching it, the sound path, and reconnecting. Run it before and after every step below. *Done: tests/smoke.sh (build) and tests/smoke.py (Python standard library only), 8 checks in ~5 s.*
     2. Split the two big files without changing behaviour: `src/server.rs` (~1500 lines) into `src/server/` (`http`, `login`, `password`, `api`, `proxy`); `web/src/session/Session.ts` (~2300 lines) into connection/reconnect, windows and saved window state, input, drag/resize, clipboard/drag-and-drop, sound. React components are left alone (11/12 replace them). *Done: `src/server/` is mod.rs (start-up, routing, locking), http.rs, login.rs, proxy.rs, api/{mod, account, session, system}.rs (`password` was already its own file, src/password.rs). `web/src/session/` has Session.ts built in layers, one per file: connection → windows → move → pointer → keyboard → Session, plus types.ts and page.ts. Checked with tsc, the smoke test, and a browser run (move, resize, typing, maximize, web window, reload).*
     3. Hardcoded options: the single-instance apps list (src/hostapps.rs) becomes `session.single_instance_apps` (today's list as the default), settable in config.toml, the environment and the Nix module; its Settings UI comes with 11/12. The same check across the code: things a user could reasonably want to change go into config, the rest become named constants with a note on why that value. Only existing settings; the full settings model is 22. *Done: `session.single_instance_apps` (`--single-instance-apps`, `WEBDE_SINGLE_INSTANCE_APPS` with `none` for none, `services.webde.singleInstanceApps`); the page's own copy of the list is gone (the server sends it with the session list). No other existing value is something a user would set, so the rest became named constants with a note on why: every timing in the Rust code (stream tuning, timeouts, polls) and in the session layers, apps.ts and manager.ts. Also removed a stray doc comment in src/stream.rs that had come to document the wrong item.*
     4. Security hardening, the small items from phase 2's review: fuzz the HTTP parser and pre-login endpoints (alongside the smoke test), per-address connection limits, security headers, the `__Host-` cookie prefix over HTTPS. *Done: request parsing moved into src/server/parse.rs (standard library only) with a cargo-fuzz target (`fuzz/`, 3.1 M runs clean) and a seeded random-input unit test; tests/fuzz_http.py sends 1500 mangled requests to everything reachable without a login on every smoke test run; 256 connections per address (loopback exempt), 2048 in all; CSP, nosniff, Referrer-Policy same-origin, X-Frame-Options, HSTS with a certificate of the user's own; a nonce for the hand-off page's script; header values with line breaks are refused; the `__Host-` cookie name over HTTPS, the old name still accepted. Fixed on the way: a panic in percent-decoding (`%a` before a multi-byte character), and origins with control characters were accepted. The smoke test's sound check could play noise on the user's own output once its session's sink went away; it no longer can (a short clip whose stream is never moved).*
     5. Clean-up: fix the 73 clippy warnings, remove dead code, give every file a header saying what it's for. Target: `cargo clippy` clean. *Done: `cargo clippy --workspace --all-targets` is clean (all crates, examples, tests and fuzz targets). Most fixes were mechanical (let-chains, `as_chunks`, `checked_div`, needless borrows); type aliases for the long tuple types (frame.rs `Rect`/`Placement`, portal.rs, tray.rs). Kept on purpose, each with its reason: FFmpeg's casts in src/video.rs (the types differ between FFmpeg versions), the long argument lists of the stream's frame message and of D-Bus `Notify` (fixed by the spec), ring as the TLS provider, and the protocol globals held only to stay registered. No dead code left: the compiler reports none, every one of the page's 197 exports is used, and tsc's unused-locals/parameters check is clean. The two benchmarks in examples/ had stopped building and run again (video_bench uses the encoder's current signature; codec_bench's flate2 comparison was removed, as flate2 is no longer a dependency). Every Rust, TypeScript, Python and shell file now starts with a header saying what it's for; stale references to src/server.rs (web.rs, api.ts, REFERENCE.md) now point at src/server/. Checked with the unit tests, the smoke test (10/10) and a browser run (password set-up, desktop, an app window; no errors or CSP reports).*
     6. Developer docs: `docs/ARCHITECTURE.md` (how server, session processes, browser and kiosk fit together; the life of a frame and of a key press; where things live; how to test), plus a short `AGENTS.md` pointing to it. Also the "own host name" note in docs/REFERENCE.md. Plus a conventions section (asked 2026-12-09: notes written during the refactor so it never needs another full pass). *Done: docs/ARCHITECTURE.md (the three roles of the binary, the kiosk, a session's life, the life of a frame and of a key press, logging in, every source file with one line, testing); docs/CONVENTIONS.md (the notes gathered during the refactor, now kept there: where code goes, splitting files with no line limit, no magic values, settings, one source for shared data, security rules, errors and logging, style (never `cargo fmt`), tests, the checks before calling work done); AGENTS.md, and CLAUDE.md importing it. README and REFERENCE link the new docs; the README's Security section has the own-host-name note (REFERENCE's Protections already had it). Fixed on the way: REFERENCE and the Nix module's `listen` description still said WebDE has no login; stale names in comments (`choose` and `MAX_IN_FLIGHT` in src/stream.rs) now point at the real ones; an empty web/src/widgets folder removed. A script checked that every path, link and anchor in the docs exists, that ARCHITECTURE.md covers every source file, and that names in backticks in code comments exist.*
     7. Summary of the exact things done; update this file. *Done 2026-12-09: 24 is finished.*
   - Right after 24: 28's resize behaviour, its setting (in today's Settings) and a plain placeholder; the placeholder's final look goes with 11/12.
   - Then 22, 19, the rest of 9's backend tests, and 21, each with its own plan. *22 done 2026-12-09.*
4. **The shell:** 11 + 12 + 13 + 25 as one pass (components, Grommet look, clean-up, text), then 5's login pages, 14 (with 4), 26 (PWA), 3's UI, 16's settings.
   - 30 (window switcher): the first new UI after the 11/12 pass, ahead of the rest of 14.
5. **Streaming:** 6 (Opus; independent and cheap, can go earlier), 8 (zero-copy), 7, 2, 18, then 17 (needs 2's settings and the new UI).
   - 27 (Tailscale/VPN support): its backend (interface binding, `tailscale cert`, `whois`) after phase 3 (it needs 22's settings model); its streaming tuning with 18; its UI parts (the address to open, who's connected) after 11/12.
   - 29 (a window in its own tab): its server part (more than one output, a second kind of connection) after phase 3, as it touches the session and stream core; its UI parts (the button, the prompt, the output-only tab) after 11/12.
6. **The rest:** 15 and 10 as filler between larger items; 1 and 3's app pinning (large, touch the session core: after it's stable and tested); 23's full docs pass (kept current along the way; 19's shell-developer docs go with 19); the extra apps last.

### Dependencies behind this order

- UI after the design system: the shell rewrite (11) and the Grommet look (12) come before any new UI. Points with new UI parts: 2 (the slider), 3 (stats, preview, who's connected), 5 (login page), 14 (notification centre, quick settings, context menus), 16 (their settings), 17 (game overlay), the extra apps. Their backend parts can be done earlier; their UI after 11/12. The clean-up pass (13) is part of 11/12, not a separate pass over the current UI.
- 19 and 22 before 11/12: they change what the shell is built on (its API to the compositor, the settings model), so components built first would be rewritten.
- Zero-copy (8) before the host side of 2's stream scale: zero-copy moves scaling onto the GPU (the VAAPI scaler), so CPU scaling done first would be replaced. Also before the host-side work of 18 (it changes the same pipeline).
- Not waiting on zero-copy: 2's FSR 1 upscaling in the browser and its render scale (they don't touch the host's encode path; render scale even cuts today's GPU→CPU copy).
- 7 (Xwayland at the browser's scale) together with or before 2's render scale for X11/Wine games: both change how Xwayland's screen is sized.
- Games and full screen across clients (was bug 6, no longer in the list) before 2's render scale: both change how full-screen sizes are chosen.
- Tests (9): backend and protocol tests any time; tests of the shell UI after 11/12.

### Items

1. Mirrored sessions (the ability to view the same session from 2 places).
2. The resolution setting needs improvements. It's a great idea, but it should be a slider with sections from 0.25x to full res, and it should be available on all hosts. It's very useful for games, where it is great for improving performance.
    - Upscale on the client with FSR 1 (MIT-licensed, single-image: EASU upscale + RCAS sharpen). FSR 2+/DLSS can't work here: they need the game's motion vectors and depth. Only for video/busy windows; text and still windows stay at full resolution on the lossless path.
    - Stream scale (helps every remote viewer): the app still renders at full size on the host; the encoder sends the video at the chosen scale (it can already scale, see the half-res "Prefer smoothness" mode) and the page upscales with FSR 1 instead of plain bilinear. Needs WebGL2 drawing of video frames in net-worker.js; browsers cap WebGL contexts (~16 per page in Chromium), so use one shared context or only the few video windows.
    - Render scale, gamescope-style (also saves the host's GPU): a full-screen game is told the screen is smaller (e.g. 67%), renders at that size, and the page upscales it. Easy for Wayland games (WebDE already sends their full-screen size); X11/Wine games pick their resolution from the X server's modes, so Xwayland's screen size would have to change per game.
    - Sharpening strength adjustable and lower than in games: FSR 1 also sharpens compression artifacts. A per-device off switch for weak clients.
3. Session improvements: add quick session stats, a preview, and who is connected to a session from where. Add the capability to "pin apps" across sessions. An app can be pinned in the foreground (its window appears in all sessions) or in the background (it appears to be running in all sessions). (I'm unsure of the feasibility of any of these.)
4. Shell improvements: add window snapping.
5. A login for WebDE itself: anyone who can reach the port can run commands as the user. 2 types of login offered:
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
6. Compress sound: it's sent as raw PCM (~1.5 Mbit/s while playing). Encode Opus on the host and decode it in the browser (WebCodecs AudioDecoder, with the current path as fallback).
7. Sharp X11 apps on high-DPI screens: they render at 1× and are upscaled (Steam, Wine games look soft). Let Xwayland render at the browser's scale.
8. Zero-copy video: client GPU buffers are copied to the CPU and composited there before encoding. Pass dmabufs straight to the VAAPI encoder for busy windows (games, 4K).
9. Automated tests: turn the ad hoc test scripts into a kept suite (start a session on a spare port, open an app, check frames, input, sound, the mixer and layer-shell), runnable in one command.
    - Plan (approved 2026-12-09), one commit per step:
      1. Test tools in the dev shell: waybar, Python with GTK (pygobject) and dbus-next; `tests/apps/`: a scripted GTK app (popups, dialogs, fullscreen/maximize requests, copying, activation, on command), a fake tray item and a fake MPRIS player. smoke.py stays standard library only.
      2. `tests/session_test.py`, over the wire protocol (no browser), on a spare port: windows (open, resize, maximize/fullscreen requests, dialogs, popups, close), X11 (the same app through Xwayland, its menus, closing), layer-shell (waybar's surface and work area, a launcher taking the keyboard), the clipboard both ways, D-Bus (the private bus, notifications and actions, tray and menu, MPRIS), activation gating (bug 8), the mixer (only the test's own sink), input (side buttons, the end of touchpad scrolls (bug 7), touch), two sessions and ending one.
      3. `tests/all.sh`: unit tests, typecheck, smoke, the session suite and the shell test in one command; CONVENTIONS, AGENTS and ARCHITECTURE updated.
    - Tests of the default shell's UI wait for 11/12.
    - *Done 2026-12-09: (1) test apps in `tests/apps/` (a scripted GTK app logging what it gets, a layer-shell bar/launcher, a tray item, an MPRIS player) and their tools in the dev shell (Python with pygobject and dbus-next, gtk-layer-shell instead of the planned waybar, so the test controls the surface); (2) `tests/session.sh`: 9 checks over the wire protocol in ~15 s (windows, X11, layer-shell, clipboard, D-Bus with notifications/tray/media, activation gating, the mixer read-only as WirePlumber would remember a volume change user-wide, input, a second session), stable over repeated runs, leaving nothing running; (3) `tests/all.sh` runs the build (no warnings), clippy, unit tests, typecheck and the smoke, session and shell tests, listing what failed; CONVENTIONS, AGENTS, ARCHITECTURE and REFERENCE point to it. Found on the way: the notification server doesn't send `ActivationToken` (added to 10).*
10. Smaller polish:
    - Clipboard: rich text (HTML) and files, both ways (only text and PNG cross now).
    - Drag and drop between X11 and Wayland apps (XDND bridge), and out of WebDE to the browser's device.
    - Pointer lock: get the game the pointer back after Esc without an extra click, where browsers allow it.
    - IME: give the browser's input method the app's surrounding text.
    - Notifications: send `ActivationToken` (an xdg-activation token) before `ActionInvoked`, as the spec says (found by 9's session test, 2026-12-09). Apps come to the front after a click on their notification anyway (the 5 s grace after a click in the shell), but with the token they don't depend on it.
11. A full shell UI rewrite. The shell UI and all of its components should be turned into and built from reusable widgets (React components). I want future app and shell dev for WebDE to be very easy. The overall quality of the UI needs to be improved significantly. Things like the app launcher having more features, actually grouping apps. Also make the file picker show a folder list on search.
12. Shell look: Grommet (https://v2.grommet.io) style. Either use Grommet itself or our own components that match its look and feel, whichever fits each part best. Fits with 11 (reusable components).
    - Grommet brings styled-components with it (CSS-in-JS at runtime, a sizeable bundle). Weigh that against keeping the shell light: maybe use Grommet for heavy parts (Settings, dialogs, forms) and our own lightweight components styled to match for the always-on parts (bars, window frames, popovers).
    - Keep the existing theme settings working (accent, dark/light, corner radius, font size): map them onto Grommet's theme, or onto our own CSS variables that match it.
    - Check Grommet's keyboard focus handling against WebDE's key capture (focus must go back to apps after menus and dialogs close).
    - The shell needs to be very customizable, comparable to something like KDE.
    - The UI components need to be written in a way that allows easier creation of future modules (no hardcoded backend functions unless strictly necessary, etc...), well defined and simple to use functions, intuitive controls, etc...
    - The default style presented by WebDE needs to be approachable to users, yet elegant and fast. Bar on the bottom, simple widgets, window decorations on the left side.
    - Plan for 11 + 12 + 13 + 25 (approved 2026-12-09), one commit per step, each checked in a browser:
      - Decisions: our own components in Grommet's look (no Grommet library: styled-components' runtime and size, and its own focus handling against WebDE's key capture); Lucide icons instead of emoji; the bundle stays under 500 KB (checked by `tests/all.sh`); bar at the bottom, simple widgets, window buttons on the left; plain CSS transitions only.
      1. Foundation: design tokens (one spacing scale, type scale, radii; light and dark colours from any accent, contrast checked), the component kit (Button, IconButton, Toggle, Select, TextField, SearchField, Slider, Tabs, List, Menu, Popover, Dialog, Toast, Panel, Badge, Tooltip, SettingRow, Section) with one hover/pressed/focus/disabled look, one focus rule (keys go back to the app when a menu or dialog closes), and a gallery page for approving the look (screenshots to the user first).
      2. Settings with a search bar (the user insists): settings as data (label, description, search words, section, advanced, where stored, control), searched by labels, descriptions, words, section names and choices, results across sections with matches highlighted, advanced matches shown, Enter/Esc, empty state; deep links to one setting; regrouped sections (Appearance, Desktop & bars, Sound, Displays & input, Apps, Sessions, Devices & sign-in, System, About), advanced options folded.
      3. Bar and widgets as modules (id, name, icon, view, settings; documented in SHELLS.md); fewer default widgets (clipboard sync and stream statistics into the status menu); popovers rebuilt.
         - The window list becomes an icon task manager by default, as in KDE and macOS (asked 2026-12-09: a pill per window clutters the bar): one icon per app, pinned and running apps together (pinned ones stay put, running ones after them), a mark showing it runs and how many windows it has. Hovering shows each of its windows (a preview from its latest frame, its title, a close button); clicking starts the app if it isn't running, brings its window forward if it has one, or shows its windows if it has several; middle-click opens another; right-click: pin or unpin, new window, close all. The pill-per-window list stays available as an option.
      4. App launcher: grouped by category, a Frequent row, search over names, descriptions and keywords, full keyboard control.
      5. Window frames (buttons on the left by default), dialogs, context menus, toasts, notification pop-ups; the crash screen's final look.
      6. File dialog, with matching folders shown when searching.
      7. The remaining screens (desktop and widgets, sessions, devices, sign-in, authentication prompts, monitor, kiosk settings), then the mobile shell.
      8. Text (25) rewritten with each screen, then one sweep over everything users read.
      - Tests: a browser test of the default shell in `tests/all.sh` (sign in, launcher, settings search changing a setting, window buttons, keys reaching the app after menus and dialogs, no page errors); light and dark screenshots per step. Docs: SHELLS.md, CONVENTIONS.md.
      - Not in this pass: 14's new features, the window switcher (30, right after), animations.
13. Clean-up pass:
    - One spacing scale, one type scale, consistent corner radii, used everywhere.
    - Real icons instead of emoji (Grommet Icons, or Lucide), consistent in size and colour.
    - The same hover, pressed, focused and disabled look on every control; visible keyboard focus.
    - Settings regrouped the way people expect (Appearance, Sound, Displays & input, Apps, Sessions, System), advanced options folded away.
    - Fewer widgets on the taskbar by default (clipboard sync and stream statistics into quick settings or the tray).
    - Light and dark colours that read well with any accent colour.
    - Keep the client bundle small (it's ~435 KB now); budget any growth.
14. Usability (standard desktop features):
    - Window snapping: drag to edges for halves and corners, to the top to maximize, with a preview outline (with 4).
    - Keyboard shortcuts for the shell (the window switcher is now its own item, 30, with a higher priority). In a normal browser tab the OS takes Alt+Tab and Super (Start menu, GNOME overview, Cmd+Tab); they only reach the page in the kiosk or in full screen with Chromium's keyboard lock. Apps inside WebDE may also need them (games, VMs). So:
        - a window switcher with thumbnails (each window's latest frame is already in the page): Alt+Tab where it reaches the page, plus a default that works in any tab (e.g. Alt+`);
        - an app menu with search focused: Super where it reaches the page, otherwise a configurable shortcut;
        - a "Shell shortcuts" setting to change each one or send it to apps instead (the key tester shows what reaches the page).
        - Avoid Ctrl+Space, Alt+Space and Ctrl+Tab as defaults (input method switching, OS window menu, browser tabs). Don't prioritize the kiosk-only parts.
    - Notification centre: past notifications, not only pop-ups.
    - One quick settings panel on the desktop (sound, microphone, session, streaming quality, log out), like the phone mode's.
    - Context menus where they're expected: desktop, taskbar items, title bars.
    - An overview effect that shows all windows (look at GNOME).
    - "Virtual desktops" per session. Sessions are entirely separate from virtual desktops, but we should support them per session (look at GNOME/KDE Plasma).
15. Wayland protocols (all supported by smithay 0.7; mostly wiring):
    - Worth doing:
        - content-type-v1: apps say "game", "video" or "photo"; choose video vs lossless from the first frame instead of guessing from update rate.
        - presentation-time: tell apps when each frame was shown (WebDE knows when it went out), for smooth pacing in mpv, Chromium/Electron and games.
        - tablet-v2: pen pressure and tilt from the browser's Pointer Events (iPad + Apple Pencil, Surface pen, Wacom) for Krita, GIMP, Inkscape. Currently listed as excluded in docs/REFERENCE.md; update that.
        - pointer-gestures: touchpad pinch and swipe reach apps as gestures (browser pinch arrives as Ctrl+wheel; Safari has gesture events).
    - Smaller value:
        - xdg-foreign (v2): portal dialogs (Flatpak file pickers, prompts) belong to the app's window: centred on it, kept with it.
        - security-context: tell Flatpak-sandboxed clients apart and keep privileged globals (data-control, maybe layer-shell) from them. Decide per protocol: Discord's Flatpak may need layer-shell.
        - single-pixel-buffer: solid fills (GTK4, mpv's black bars); needs frame.rs to handle that buffer type.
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
19. The shell should be separate from WebDE itself. We should allow for building the WebDE compositor and the shell separately, and we should also provide information for both humans and agents on how to build custom shells and apps for WebDE.
    - Plan (approved 2026-12-09), one commit per step:
      1. A client library with a clear boundary: session/, api.ts, the stores, tree.ts, cursors, kiosk detection and the network worker behind one documented entry point; no React in it (hooks in a separate file); the session code's six reaches into the shell removed (the "choose" dialog becomes a function the shell supplies; the theme for apps a call). Pure refactor.
      2. npm workspaces: `packages/client` (the library) and `packages/shell` (the default shell). Same build output.
      3. Building and running separately: `shell_dir` (`--shell-dir`, `WEBDE_SHELL_DIR`) serves a shell from a folder; cargo feature `embedded-shell` (default on; off builds without Node.js); Nix packages `webde`, `webde-server`, `webde-shell` and a module `shell` option; a Vite dev loop against a WebDE on a spare port.
      4. A versioned API: a protocol version in `hello` and `/api/ping`, checked by the library; REFERENCE marks stable vs internal.
      5. `examples/minimal-shell` (~200 lines, library only) with a browser test that runs it through `shell_dir`.
      6. Docs: docs/SHELLS.md, docs/APPS.md (Wayland/X11 app integration; web apps inside the shell), ARCHITECTURE and AGENTS updated.
    - Decided: the window manager lives in the library (placement, maximize, fitting, stacking), with hooks for a shell to change the defaults. Each shell has its own settings by id (`shell-<id>.json`, `[shell.<id>]`); the default shell keeps `shell.json` and `[shell]`. The library isn't published to npm until 11/12 has proved the API.
    - *Done 2026-12-09, in six steps plus the two decisions:*
      1. *The library (`web/packages/client`, `@webde/client`): one entry point (`src/index.ts`), no React (hooks in `@webde/client/react`), never imports the shell. The session code's reaches into the shell became things the shell supplies: `setPrompts` (its dialogs), `look.set` (dark/light, accent, cursor for apps).*
      2. *npm workspaces: `packages/client`, `packages/shell`, and later `examples/minimal-shell`.*
      3. *Built and run separately: `shell_dir` (`--shell-dir`, `WEBDE_SHELL_DIR`) serves a shell from a folder; the `embedded-shell` cargo feature (default on; `--no-default-features` builds without npm); Nix packages `webde`, `webde-server`, `webde-shell` and the module's `services.webde.shell`; the Vite dev loop against a WebDE on a spare port.*
      4. *A protocol version (`PROTOCOL = 1`) in `/api/ping` and each session's `hello`, checked by the library (a toast saying which side is older); REFERENCE says when it changes and which endpoints aren't for shells.*
      5. *`web/examples/minimal-shell`: a desktop in ~160 lines of plain TypeScript (password screen, frames that move/resize/close, a bar with a Terminal button and the window list), with its own dev loop. `tests/shell.sh` builds it, serves it through `shell_dir` and drives it in headless Chromium (log in, app, move, type, close, settings, no page errors). What every shell needs moved into the library: `base.css` and a keysink made when the page has none.*
      6. *Docs: docs/SHELLS.md (what a shell does step by step, what it supplies, the window hooks, settings, versions, a feature table pointing into the default shell, serving, developing and testing), docs/APPS.md (what apps find in a session and how to fit in; web apps in the shell), ARCHITECTURE, CONVENTIONS, AGENTS and REFERENCE updated.*
      - *Per-shell settings: `/api/shell/<id>`, `shell-<id>.json`, system defaults under `[shells.<id>]` (`WEBDE__SHELLS__<ID>__…`). Changed from the planned `[shell.<id>]`: the default shell's own tables (theme, desktop, bars) would clash with ids. The default shell keeps `/api/shell`, `shell.json` and `[shell]`.*
      - *Window manager hooks: `setWindowPolicy({ place, maximizedArea })`; everything else keeps the library's defaults (stacking, fitting, mobile). The example uses `place`, and the test checks it.*
    - Not in 19: the shell's look (11/12); third-party web apps or plugins loaded at run time (they'd have the user's full login: needs a sandbox design of its own).
20. Better debug messages on the console, as well as several log levels for easier tracking of bugs. Currently WebDE can and will fail silently. That should not happen: we need to provide useful errors in the console, as well as a standardized way of reporting bugs. We should also have a way to view logs from WebDE itself (as in, if WebDE crashes, you need to be able to read why it crashed from WebDE). *Done 2026-12-09.*
21. Automatic failure recovery. WebDE needs to be able to recover from crashes or bad states on its own... or at least put in a good effort to do so. *Done 2026-12-09 (see docs/REFERENCE.md: Sessions → When something fails; `tests/recovery.sh`).*
    - Sessions that come back with their windows (asked 2026-12-09). Already working: sessions outlive tabs, WebDE logins and server restarts, with their windows in place. To do:
      - Logging out of the machine: a session dies if logind's `KillUserProcesses` is on (off by default on NixOS). Check for it at start-up and say so; document `loginctl enable-linger`.
      - After a reboot or a session crash: an exact copy is impossible (processes can't be saved with their GPU buffers and sockets; CRIU doesn't work for GUI apps), so relaunch the apps and put their windows back. The session writes each window's app (`.desktop` file or command line), position, size, maximized/minimized state and stacking order to disk on a clean stop and every few seconds. When the session starts, it relaunches those apps and matches new windows to saved slots by app id, then title, then order. Contents come back only if the app restores them itself (browsers, editors: yes; a terminal reopens without its shell's state unless it runs tmux).
      - Rough edges: single-instance apps (one process, many windows), windows of one app with similar titles, Xwayland apps' less reliable app ids, and a timeout for apps that are slow to start.
    - Plan (approved 2026-12-09), one commit per step, each with a test that breaks something on purpose:
      1. Helpers come back: Xwayland restarted (same display), the session's D-Bus bus restarted (with its forwarding), the virtual sink and microphone recreated after the sound server restarts (capture resumed). Logged, and a toast on the page. *Done: src/restart.rs; at most 3 restarts a minute each.*
      2. Hangs: a watchdog in the session logs where its loop is stuck; the server checks each session and marks one that doesn't answer "not responding" in the session list. *Done: src/watchdog.rs (stuck after 5 s, described from /proc), a heartbeat file read by the server.*
      3. Windows come back after a session crash or a reboot (the design above): the saved layout, relaunching and matching, a `session.restore` setting (ask, the default; always; never), and a plain Restore button on the "stopped unexpectedly" screen (its final look with 11/12). *Done: src/layout.rs; saved every 10 s to `layouts/` next to the logs (kept across reboots, 20 at most); stopped sessions also listed in the Sessions widget; `always` doesn't restore a session that crashes again within 2 minutes of being restored. Logging out also saves (the session is stopped by the system, not ended by the user).*
      4. Logging out of the machine: the `KillUserProcesses` check at start-up, and `loginctl enable-linger` in the docs. *Done: a warning when WebDE runs in a login that logind will kill; a note when it's a user service without linger.*
      5. Docs; the recovery tests join `tests/all.sh`. *Done.*
      - Later: Wayland's session-management protocol (apps name their windows, so matching is exact) once it's stable and Smithay and the toolkits support it; check its status first.
22. Configuration. WebDE needs to have all of its settings configurable through a config file, the Nix module and the environment. This goes for everything from wallpaper to streaming settings. A setting being set through one of those means should be treated as the "default", while keeping the ability to change it again from the UI. *Done 2026-12-09: settings come in layers (built-in; system defaults from a defaults file (`--defaults`, `WEBDE_DEFAULTS`, Nix `services.webde.settings`) and the environment; your choices in config.toml, which keeps only changes; the command line for that run), in src/settings.rs. Any setting can be given by name (`WEBDE__STREAM__MAX_FPS`, `--set stream.max_fps=30`). Deployment settings (listen, TLS, password file and hash) are fixed when the system sets them. The shell's settings (wallpaper, theme, bars…) take system defaults from `[shell]`, and shell.json keeps only changes; per-browser settings (streaming, resolution, sound, the microphone, the Command key) get server defaults under `[browser]` and `stream`. Settings → System shows where each value comes from, with Reset per setting and Reset all. Old whole-file config.toml and shell.json are converted once, with a .bak. Docs in REFERENCE's Options; a settings check in the smoke test.*
23. We need to provide ample and simple-to-read documentation for both humans and agents that explains contributing and proper usage/setup of WebDE.
24. Code readability and documentation: do a pass on the code to make it more readable for both agents and humans. As well, refactor modules and functions that can be written better. Avoid hardcoding options and using "magic values". As an example of what not to do, look at the way that "single session apps" are currently hardcoded without a way to change them outside the code. Avoid doing things like that unless strictly necessary. *Done 2026-12-09 (see phase 3's plan for 24); the rules for new code are in docs/CONVENTIONS.md.*
25. Text polish pass: the UI text needs to be written professionally, with short, concise options and simple, easy to understand descriptions. Options should not be named things like "When windows more". This is true for the entirety of WebDE.
26. Installable web app (PWA): a web app manifest and icons so Chromium/Edge (and Safari on macOS and iOS) can install WebDE as an app: its own window, no address bar or tabs, more shortcuts reach it than in a tab (Keyboard Lock in full screen). Window Controls Overlay so the shell's bar can sit in the title bar area. The kiosk then runs Chromium with `--app=` instead of a hidden-UI browser. A service worker only for caching the shell's files (never the stream or the API). Icons and manifest follow the new look (12).
27. Proper Tailscale/VPN support (added 2026-12-09; the design is under 5's "VPN mode"). Doesn't need WebDE-auth:
    - Listen on the VPN interface by name (plus local), wait for it and re-bind when it restarts; refuse anything from elsewhere.
    - Tailscale: its host name (MagicDNS) and a real certificate automatically (`tailscale cert`, renewed). Fixes the self-signed certificate problem from phase 2's security review for Tailscale users.
    - Tailscale: who's connecting (`whois`: tailnet user and device) for "who's connected" (3), and as an optional extra check (e.g. "only these tailnet users"), never as the only login.
    - Streaming tuned for VPNs: relayed (DERP) vs direct connections, WireGuard's smaller MTU (feeds into 18).
    - WireGuard without Tailscale: the interface binding, and a self-signed or user-provided certificate.
    - A NixOS option (`services.webde.vpn.interface`), and docs pushing VPN + WebDE as the recommended remote setup.
28. Smoother window resizing (added 2026-12-09). Today the page asks the app for a new size on every animation frame while an edge is dragged; each size means a redraw, an encode at a new resolution (often a full frame) and a trip over the network, so resizing lags and jumps, worst off the LAN. Instead:
    - While dragging, show the window's last frame stretched to the new size and dimmed, with the app's icon in the middle (not an icon on an empty box, which flashes at the start and end).
    - Send the size once on release, and also when the pointer pauses (~250 ms) without releasing, so the real layout can be checked before letting go.
    - A setting: Live / When paused / On release. The default is automatic: Live on this machine and a fast LAN, pause-or-release on slower connections (from the measured latency); the kiosk keeps the smoothest. Live resizing stays available as an option (asked 2026-12-09). The setting comes now, in today's Settings; 11/12 restyle it with the rest.
    - Split (decided 2026-12-09): the behaviour, the setting and a plain placeholder now (right after 24); the placeholder's final look with 11/12's new window frame.
    - *Done 2026-12-09 (all but the placeholder's final look): "Resizing windows" in Settings → Streaming (per browser) and System (server default; `stream.resize`, `--resize`, `WEBDE_RESIZE`): Automatic / Live / When the pointer pauses (250 ms) / On release. Automatic is live on this machine, in the kiosk and at a round trip of 10 ms or less without congestion, otherwise it waits for pauses. Not live, the window shows its last frame stretched and dimmed with the app's icon until the app has drawn the size shown (the placeholder ends with the frame drawn at the new size, or after 1.5 s if the app never answers); on release the window keeps the size shown until then. Settings and other shell windows always resize live. Checked in a browser: configure messages per mode, the placeholder, an app that never answers, a left-edge resize keeping the right edge, a click on an edge, and the settings rows.*
    - Encoder restarts at each new size stay a cost for 8/18; releasing once makes them rare.
29. A window in its own browser tab (added 2026-12-09): the user can move a window, typically a fullscreen game, into a separate browser tab for a better experience. An option, never automatic: fullscreen keeps working in the WebDE tab as it does now.
    - How it's offered: a button the user can bring up for any window (e.g. in the title bar's menu: "Open in its own tab"), and a small prompt that pops up when an app goes fullscreen, which can be dismissed and turned off. Browsers only open a tab, and only go fullscreen, right after a click or key press, so the user's click opens the tab, and the new tab needs one more click or key (or F11) to go truly fullscreen; the kiosk's Chromium can be started with flags that relax this.
    - Design: the tab is a second Wayland output (screen) of the session, with that tab's own size and scale, not a special case for one window. A fullscreen window fills it at exactly its size, with no bar or frame. Xwayland reports it to X11 programs as a monitor of its own (RandR), so Wine/Proton and other games that size themselves to "the monitor" rather than asking for fullscreen get the right size. The same work gives multi-monitor support later (a desktop across two browser windows or screens).
    - Overlays: layer-shell surfaces (notifications, on-screen displays, panels) for that output are drawn in that tab. The Steam overlay and MangoHud draw inside the game's own picture, so they work anyway.
    - Server: a session streams to more than one tab at once. A second kind of connection, "this output only", which doesn't take the session over, with its own stream state (bandwidth, frame pacing, video encoder). The largest part of the work.
    - Input and sound: keyboard, pointer lock and controllers come from whichever tab has focus (browsers give them to the focused tab). Sound stays in the desktop tab (background tabs keep playing); the microphone stays with the desktop tab.
    - Closing the tab removes the output: the window goes back to the main screen as an ordinary window (an unfullscreen, which apps handle).
    - Not solved by this: games that change the screen resolution (old games, some Wine titles) need resolution emulation in Xwayland either way.
    - Makes most of bug 10 moot for games that ask for fullscreen: look at 10 again after this.
30. Window switcher (Alt+Tab) (added 2026-12-09; was a low-priority part of 14). Many apps expect it (they tell the user to Alt+Tab out, or rely on it to get back), and its absence has caused problems. A switcher with thumbnails of the session's windows (each window's latest frame is already in the page), in most-recently-used order; Alt+Shift+Tab goes backwards. Alt+Tab where it reaches the page (the kiosk; full screen with Chromium's keyboard lock), plus a default that works in any tab, where the OS takes Alt+Tab (e.g. Alt+`). Minimized windows included. Settable with 14's "Shell shortcuts", including sending Alt+Tab to apps instead.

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
