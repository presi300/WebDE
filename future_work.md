# Future work

Work for whenever I have more Claude tokens. Finished points are moved to [done_work.md](done_work.md), with what was done; numbers stay the same, so a missing number is done.

## Rules

- Follow the order below. New UI waits for 11 and 12, to avoid writing UI elements and then having to rewrite them in a new style.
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
4. **The shell:** the 11/12 pass continues as the components rework (docs/COMPONENTS.md's six steps, each moving its screens onto the new components; step 1 done 2026-12-10). With it, 30 (the window switcher) together with the shell shortcuts from 14 (moved into 30, 2026-12-10), right after step 1. Then 14 (with 4), 26 (PWA), 3's UI, 16's settings.
5. **Streaming:** 6 (Opus; independent and cheap, can go earlier), 8 (zero-copy), 7, 2, 18, then 17 (needs 2's settings and the new UI).
   - 27 (Tailscale/VPN support): its backend (interface binding, `tailscale cert`, `whois`) can go any time (phase 3 is done); its streaming tuning with 18; its UI parts (the address to open, who's connected) from the kit.
   - 29 (a window in its own tab): its server part (more than one output, a second kind of connection) can go any time (phase 3 is done), as it touches the session and stream core; its UI parts (the button, the prompt, the output-only tab) from the kit.
6. **The rest:** 15 and 10 as filler between larger items; 1 and 3's app pinning (large, touch the session core: after it's stable and tested); 23's full docs pass (kept current along the way); the extra apps last.

### Dependencies behind this order

- UI after the design system: points with new UI parts are built from the kit (docs/COMPONENTS.md). Points with new UI parts: 2 (upscaling settings), 3 (stats, preview, who's connected), 14 (notification centre, quick settings, context menus), 16 (their settings), 17 (game overlay), the extra apps.
- Zero-copy (8) and 2's stream scale: the scaling down is done on the CPU for now (2026-12-10); zero-copy moves it onto the GPU (the VAAPI scaler) for busy windows. Zero-copy also comes before the host-side work of 18 (it changes the same pipeline).
- Not waiting on zero-copy: 2's FSR 1 upscaling in the browser and its render scale (they don't touch the host's encode path; render scale even cuts today's GPU→CPU copy).
- 7 (Xwayland at the browser's scale) together with or before 2's render scale for X11/Wine games: both change how Xwayland's screen is sized.
- Games and full screen across clients (was bug 6, no longer in the list) before 2's render scale: both change how full-screen sizes are chosen.

### Items

1. Mirrored sessions (the ability to view the same session from 2 places).
2. The resolution setting needs improvements. It's a great idea, but it should be a slider with sections from 0.25x to full res, and it should be available on all hosts. It's very useful for games, where it is great for improving performance. *The slider is done (2026-12-10, see done_work.md), and with it the stream scale below, apart from FSR. Still open, for games:*
    - Upscale on the client with FSR 1 (MIT-licensed, single-image: EASU upscale + RCAS sharpen). FSR 2+/DLSS can't work here: they need the game's motion vectors and depth. Only for video/busy windows; text and still windows stay at full resolution on the lossless path.
    - Stream scale (helps every remote viewer): the app still renders at full size on the host; the encoder sends the video at the chosen scale (it can already scale, see the half-res "Prefer smoothness" mode) and the page upscales with FSR 1 instead of plain bilinear. *Done 2026-12-10 apart from FSR: the resolution slider has the server average each window's frames down to the chosen share (on the CPU, in `frame::blit`) before encoding, apps still drawing at 1× or more; the browser upscales with plain bilinear. What's left is FSR 1 in the page:* Needs WebGL2 drawing of video frames in net-worker.js; browsers cap WebGL contexts (~16 per page in Chromium), so use one shared context or only the few video windows.
    - Render scale, gamescope-style (also saves the host's GPU): a full-screen game is told the screen is smaller (e.g. 67%), renders at that size, and the page upscales it. Per window only: the slider's first version told every app the screen was smaller, and VSCode (Electron) then drew its windows wrong (2026-12-10). Easy for Wayland games (WebDE already sends their full-screen size); X11/Wine games pick their resolution from the X server's modes, so Xwayland's screen size would have to change per game.
    - Sharpening strength adjustable and lower than in games: FSR 1 also sharpens compression artifacts. A per-device off switch for weak clients.
3. Session improvements: add quick session stats, a preview, and who is connected to a session from where. Add the capability to "pin apps" across sessions. An app can be pinned in the foreground (its window appears in all sessions) or in the background (it appears to be running in all sessions). (I'm unsure of the feasibility of any of these.)
4. Shell improvements: add window snapping.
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
6. Compress sound: it's sent as raw PCM (~1.5 Mbit/s while playing). Encode Opus on the host and decode it in the browser (WebCodecs AudioDecoder, with the current path as fallback).
7. Sharp X11 apps on high-DPI screens: they render at 1× and are upscaled (Steam, Wine games look soft). Let Xwayland render at the browser's scale.
8. Zero-copy video: client GPU buffers are copied to the CPU and composited there before encoding. Pass dmabufs straight to the VAAPI encoder for busy windows (games, 4K).
    - Encoder restarts at each new window size stay a cost (from 28); releasing once makes them rare.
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
    - The pass so far (decisions, steps 1–8 and the fixes after) is in done_work.md. It continues as the components rework: docs/DESIGN.md (the direction), docs/COMPONENTS.md (the build order: small pieces, layout, choosers, data, input, shell pieces), the design canvas as a reference. Step 1 (small pieces) done 2026-12-10.
14. Usability (standard desktop features):
    - Window snapping: drag to edges for halves and corners, to the top to maximize, with a preview outline (with 4).
    - Keyboard shortcuts for the shell: moved into 30 (2026-12-10).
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
21. Automatic failure recovery: done (see done_work.md), apart from:
    - Later: Wayland's session-management protocol (apps name their windows, so matching is exact) once it's stable and Smithay and the toolkits support it; check its status first.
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
30. Window switcher (Alt+Tab) (added 2026-12-09; was a low-priority part of 14). Many apps expect it (they tell the user to Alt+Tab out, or rely on it to get back), and its absence has caused problems. A switcher with thumbnails of the session's windows (each window's latest frame is already in the page), in most-recently-used order; Alt+Shift+Tab goes backwards. Alt+Tab where it reaches the page (the kiosk; full screen with Chromium's keyboard lock), plus a default that works in any tab, where the OS takes Alt+Tab (e.g. Alt+`). Minimized windows included. Settable with 14's "Shell shortcuts", including sending Alt+Tab to apps instead.
    - *Shell shortcuts moved here from 14 on 2026-12-10, as the switcher needs them.*
    - The switcher: thumbnails of the session's windows (each window's latest frame is already in the page), in most-recently-used order; Alt+Shift+Tab goes backwards. Minimized windows included. Mockup approved 2026-12-10: https://claude.ai/artifact/2LzPvnJh1YGcyDdiHT4DwJ
    - Shell shortcuts: one place in the page that catches the shell's keys before apps get them, and a "Shell shortcuts" setting (per browser) listing keys and actions in the style of the kiosk's shortcut list. Actions: switch windows, open Apps, the window actions (close, maximize, minimize, full screen), switching sessions, lock, log out, run a command. A key not in the list goes to apps, so removing a row sends it to apps instead. The launcher's Super and Alt+F1 move onto it.
    - In a normal browser tab the OS takes Alt+Tab and Super (Start menu, GNOME overview, Cmd+Tab); they only reach the page in the kiosk or in full screen with Chromium's keyboard lock. So the defaults: Alt+Tab where it reaches the page, plus Alt+` that works in any tab; Super, or Alt+F1, for Apps. The setting warns about keys the browser keeps; the key tester shows what reaches the page.
    - Avoid Ctrl+Space, Alt+Space and Ctrl+Tab as defaults (input method switching, OS window menu, browser tabs). Keep the defaults few: every shell shortcut takes a key from apps (games, VMs). Keys already sent to the app when the shell takes a shortcut (Alt) are released to it. Don't prioritize the kiosk-only parts.
    - Apps' global shortcuts (added 2026-12-10): the GlobalShortcuts portal in WebDE's portal backend. An app asks for shortcuts (an id, a description, a suggested key); the page asks the user once per app (accept, change, skip) and the session keeps the keys per app on the host. Matching keys go to the session instead of the focused app, which emits `Activated` on press and `Deactivated` on release (push-to-talk). One registry in the client library for both: shell actions run in the page, apps' shortcuts go to the session; one matcher, one settings list (Shell and Apps groups), one clash check. Not a round trip through the portal for the shell's own keys (latency, and they must work while the connection is down).
    - Order: the registry and the setting, then the switcher (with WindowCard in the kit), then the portal.
    - Done (2026-12-10): the registry and the "Shell shortcuts" setting; the switcher (Alt+` and Alt+Tab) with WindowCard. Left: the portal.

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
