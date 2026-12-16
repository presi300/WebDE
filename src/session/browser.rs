//! Everything that crosses the WebSocket: input coming from the browser,
//! window-manager decisions it makes, and frames going to it.

use serde::Deserialize;
use serde_json::{Value as Json, json};
use smithay::backend::input::{Axis, AxisSource, ButtonState, KeyState};
use smithay::input::keyboard::{FilterResult, Keycode};
use smithay::input::pointer::{
    AxisFrame, ButtonEvent, GesturePinchBeginEvent, GesturePinchEndEvent, GesturePinchUpdateEvent, MotionEvent,
};
use smithay::backend::input::TouchSlot;
use smithay::input::touch;
use smithay::reexports::wayland_server::Resource;
use smithay::reexports::wayland_server::protocol::wl_data_device_manager::DndAction;
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::output::{Mode, Scale};
use smithay::reexports::wayland_protocols::xdg::shell::server::xdg_toplevel;
use smithay::utils::{Logical, Point, Rectangle, SERIAL_COUNTER};
use smithay::wayland::compositor::{SurfaceAttributes, with_states};
use tungstenite::Message;

use crate::picture::frame;
use crate::session::state::{State, WinKind, input_bbox, size_limits, window_geometry};
use crate::web::WebEvent;

/// A window nobody can see may draw this often: enough for its app to stay
/// alive without spending the CPU.
const HIDDEN_FRAME_EVERY: std::time::Duration = std::time::Duration::from_secs(1);

/// Height of the web-drawn title bar (must match TITLEBAR_H in app.js).
pub const TITLEBAR_H: i32 = 32;

#[derive(Deserialize)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum In {
    /// Browser desktop area size in CSS px, and devicePixelRatio. `full`:
    /// what a full-screen window fills, if that's more (the shell's bars
    /// hide for it); apps are told the screen is that big.
    Output { w: i32, h: i32, #[serde(default = "one")] scale: f64, #[serde(default)] full: Option<(i32, i32)> },
    /// Where the browser put a toplevel (its geometry origin, desktop coords).
    Position { id: u32, x: i32, y: i32 },
    /// Pointer over a window; x/y relative to the window's buffer origin.
    /// Pointer motion; dx/dy are the raw movement since the last event.
    Motion {
        id: u32,
        x: f64,
        y: f64,
        #[serde(default)]
        dx: f64,
        #[serde(default)]
        dy: f64,
    },
    /// Raw movement while the browser holds pointer lock.
    Rel { dx: f64, dy: f64 },
    PointerLockLost,
    Leave,
    /// Release every button the host thinks is held.
    ReleaseButtons,
    /// The session's running apps, windowed or not.
    ListApps,
    /// End an app (all its processes): SIGTERM, or SIGKILL with `kill`.
    AppSignal { pid: i32, #[serde(default)] kill: bool },
    /// Tray item clicked: kind "primary", "secondary" or "context".
    TrayActivate { id: String, kind: String, #[serde(default)] x: i32, #[serde(default)] y: i32 },
    TrayScroll { id: String, delta: i32, #[serde(default)] horizontal: bool },
    TrayMenu { id: String },
    TrayMenuEvent { id: String, item: i32 },
    /// A notification was closed in the page: reason 1 expired, 2 by the user.
    NotificationClosed { id: u32, reason: u32 },
    NotificationAction { id: u32, action: String },
    /// A game controller appeared in the browser (its Gamepad API index).
    PadAdd { i: u32 },
    PadRemove { i: u32 },
    /// A controller's state: buttons 0..1, axes -1..1 (standard mapping).
    Pad { i: u32, b: Vec<f64>, a: Vec<f64> },
    /// Whether anyone can see a window (minimized or covered: not).
    Hidden { id: u32, on: bool },
    /// How the page shows a window, to give the next page (see `Win::wm`).
    Wm { id: u32, s: Json },
    /// The session's virtual desktops as the page shows them (how many,
    /// which one): kept for the next page, like `Wm`.
    Desks { s: Json },
    /// The shell's appearance (for apps, through the Settings portal).
    Appearance(Json),
    /// A file dialog's answer: `uris` (none: cancelled), `choices`, `filter`.
    FileChooserDone { id: u32, #[serde(default)] paths: Option<Vec<String>>, #[serde(default)] choices: Json, #[serde(default)] filter: Option<u32> },
    /// The keys the user gave an app that asked for shortcuts (the
    /// GlobalShortcuts portal): `[{id, keys, label}]`; `null`: not now.
    AppShortcutsDone { id: u32, #[serde(default)] shortcuts: Json },
    /// An app's shortcut pressed or let go.
    AppShortcut { app: String, id: String, pressed: bool },
    /// New keys for an app's shortcut ("": none).
    AppShortcutSet { app: String, id: String, keys: String, #[serde(default)] label: String },
    /// Forget an app's shortcuts (it asks again next time).
    AppShortcutsForget { app: String },
    /// File dialog: list a directory; the places to start from.
    FsList { req: u32, path: String, #[serde(default)] hidden: bool },
    FsPlaces { req: u32 },
    FsMkdir { req: u32, path: String },
    FsFind { req: u32, path: String, query: String, #[serde(default)] hidden: bool },
    /// Media control: play_pause, play, pause, next, previous, stop, seek.
    Media { player: String, action: String, #[serde(default)] position: Option<f64> },
    Button { button: u32, pressed: bool },
    Axis { dx: f64, dy: f64, discrete: bool },
    /// A touchpad scroll ended (on these axes): apps then snap back
    /// content scrolled past its end, start kinetic scrolling, and let go
    /// of the widget the scroll was on.
    AxisStop { #[serde(default)] h: bool, #[serde(default)] v: bool },
    /// Two fingers pinch on a touchpad: how far apart they are compared to
    /// when it began (1), and how far they turned since the last message
    /// (degrees clockwise). `end` ends it; the first message begins it.
    Pinch { #[serde(default = "one")] scale: f64, #[serde(default)] rotation: f64, #[serde(default)] end: bool },
    /// A pen over a window, or touching it (see pen.rs).
    Pen(crate::input::pen::Sample),
    /// It left the window, or the screen.
    PenAway,
    /// evdev keycode.
    Key { code: u32, pressed: bool },
    /// Keys for a window that may not be in front (a shell shortcut sends
    /// keys to an app): evdev codes pressed in order, then let go
    /// backwards. The window has the keyboard for that moment only.
    SendKeys { id: u32, codes: Vec<u32> },
    Focus { id: Option<u32> },
    /// The browser decided a toplevel's size/state.
    /// `tiled`: the edges it's against (top 1, bottom 2, left 4, right 8),
    /// for a window snapped to half or a quarter of the screen.
    Configure { id: u32, w: i32, h: i32, maximized: bool, #[serde(default)] fullscreen: bool, #[serde(default)] tiled: u8 },
    Close { id: u32 },
    DismissPopups,
    /// The answer to a "ping" (`Net::probe`).
    Pong { n: u32 },
    /// Frame `seq` of window `id` is on screen.
    /// `held`: ms the browser kept it before acknowledging (decoding).
    Ack { id: u32, #[serde(default)] seq: u32, #[serde(default)] held: f64 },
    /// The browser's video decoder for a window needs a keyframe.
    Keyframe { id: u32 },
    /// The page shows this session (or not: another session is in front,
    /// or the tab is hidden). Hidden sessions keep running but aren't
    /// streamed.
    Visible { on: bool },
    /// What the browser can decode.
    Caps(crate::picture::stream::Caps),
    /// Streaming preferences of this browser.
    Stream(crate::config::Stream),
    Spawn { cmd: String },
    /// Text on the browser's clipboard (sent before a paste reaches the app).
    SetClipboard { text: String },
    /// The page can (or can no longer) play audio, and whether it decodes
    /// Opus.
    Audio {
        on: bool,
        #[serde(default)]
        opus: bool,
    },
    /// The microphone was switched off.
    MicOff,
    /// Mixer: volume or mute of the session's sound devices or app streams.
    Volume(crate::sound::mixer::Set),
    /// A touch point (slot) went down on, moved over or left a window;
    /// x/y like Motion. `cancel` cancels all touch points.
    /// Input method: text being composed (cursor = char range), or done.
    ImePreedit { text: String, #[serde(default)] cursor: Option<(usize, usize)> },
    ImeCommit { text: String },
    /// Text from a phone keyboard: committed, or typed as keys.
    Text { text: String },
    /// The browser drags files, text or a link over a window.
    DragStart { #[serde(default)] files: bool, #[serde(default)] text: bool, #[serde(default)] uri: bool },
    DragCancel,
    /// Dropped on a window; file contents follow as binary kind 3.
    DropBegin { files: Vec<crate::wayland::dnd::DropFile>, #[serde(default)] text: Option<String>, #[serde(default)] uris: Option<String> },
    DropEnd,
    Touch { kind: TouchKind, #[serde(default)] id: u32, #[serde(default)] slot: u32, #[serde(default)] x: f64, #[serde(default)] y: f64 },
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TouchKind {
    Down,
    Motion,
    Up,
    Cancel,
}

/// The surface of a window under a window-local point, with its offset in
/// the window. The browser already decided *which window* is there.
pub fn surface_at(root: &WlSurface, x: f64, y: f64) -> Option<(WlSurface, Point<f64, Logical>)> {
    // Topmost first.
    let target = frame::surface_tree(root).into_iter().rev().find(|(s, loc)| {
        with_states(s, |st| {
            let Some(size) = frame::logical_size(st) else { return false };
            let local = Point::<f64, Logical>::from((x - loc.x as f64, y - loc.y as f64));
            let inside = local.x >= 0.0 && local.y >= 0.0 && local.x < size.w as f64 && local.y < size.h as f64;
            // Respect the surface's input region (CSD shadows are usually
            // outside it).
            let region = st.cached_state.get::<SurfaceAttributes>().current().input_region.clone();
            inside && region.is_none_or(|r| r.contains(local.to_i32_floor()))
        })
    });
    target.map(|(s, loc)| (s, loc.to_f64()))
}

fn one() -> f64 {
    1.0
}

pub fn handle(state: &mut State, ev: WebEvent) {
    match ev {
        WebEvent::Connected(conn, tx) => {
            tracing::info!("browser connected ({conn})");
            // Newest connection wins. Tell the old one so it doesn't
            // reconnect and kick us off in turn; dropping its sender then
            // closes it.
            if let Some((_, old)) = state.web.take() {
                let _ = old.send(crate::web::text(json!({"t": "replaced"}).to_string()));
            }
            state.web = Some((conn, tx));
            state.visible = true;
            // A new viewer: fresh estimate; it sends its caps and settings.
            state.net = crate::picture::stream::Net::new(state.config.stream.clone());
            // Uncompressed until it says it decodes Opus.
            state.audio_opus = false;
            sound_format(state);
            state.send_json(json!({"t": "hello", "protocol": crate::web::PROTOCOL, "socket": state.socket_name, "audio": state.audio.is_some(), "tray": state.tray.is_some(), "mobile": state.mobile,
                "app_shortcuts_problem": crate::services::portal::shortcuts_problem(state.config.session.dbus, state.bus.is_some(), state.portal.is_some())}));
            // Before the windows, which say which desktop they're on.
            if let Some(d) = &state.desks {
                state.send_json(json!({"t": "desks", "s": d}));
            }
            tray(state, crate::services::tray::Cmd::Refresh);
            state.send_json(json!({"t": "notifications", "list": state.notifications}));
            if let Some(m) = &state.media {
                m.send(crate::services::media::Cmd::Refresh);
            }
            if let Some(m) = &state.mixer {
                m.send(crate::sound::mixer::Cmd::Refresh);
            }
            // Layer surfaces' exclusive zones (the windows are announced
            // again below, layers with their places).
            state.work_area_sent = None;
            state.arrange_layers();
            if let Some(p) = &state.portal {
                p.send(crate::services::portal::Cmd::Refresh);
            }
            // The page that had the session took its controllers along.
            state.pads.clear();
            // A new page decides afresh what can be seen.
            let ids: Vec<u32> = state.windows.iter().filter(|w| w.hidden).map(|w| w.id).collect();
            for id in ids {
                set_hidden(state, id, false);
            }
            // Resend the whole world.
            let mut msgs = Vec::new();
            for w in state.windows.iter_mut() {
                w.stream.reset();
                w.canvas = Default::default();
                w.sent_geo = None;
                w.dirty = true;
            }
            for w in state.windows.iter().filter(|w| w.mapped) {
                msgs.push(state.announce(w));
            }
            for m in msgs {
                state.send_json(m);
            }
            if let Some(id) = state.focused {
                state.send_json(json!({"t": "focused", "id": id}));
            }
        }
        WebEvent::Closed(conn) => {
            if state.web.as_ref().is_some_and(|(c, _)| *c == conn) {
                tracing::info!("browser disconnected");
                state.web = None;
                state.audio_wanted = false;
                state.audio_opus = false;
                // Its controllers went with it.
                state.pads.clear();
                state.browser_drag_cancel();
                end_pinch(state, true);
                state.pen_away();
                if let Some(a) = state.audio.as_mut() {
                    a.stop_capture();
                    a.mic_stop();
                }
            }
        }
        WebEvent::Binary(conn, data) => {
            if !state.web.as_ref().is_some_and(|(c, _)| *c == conn) {
                return;
            }
            match data.first() {
                // u8 kind=1 | PNG: an image on the browser's clipboard.
                Some(1) => state.set_clipboard_from_browser(None, Some(data[1..].to_vec())),
                // u8 kind=2 | s16le mono 48 kHz: microphone audio.
                Some(2) => {
                    if let Some(a) = state.audio.as_mut() {
                        a.mic_data(&data[1..]);
                    }
                }
                // u8 kind=3 | u32 file index | bytes: a dropped file.
                Some(3) => state.browser_drop_data(&data[1..]),
                _ => {}
            }
        }
        WebEvent::Control(text) => {
            let v: serde_json::Value = serde_json::from_str(&text).unwrap_or_default();
            if v["t"] == "close_apps" {
                let names: Vec<String> = v["names"].as_array().into_iter().flatten().filter_map(|n| n.as_str()).map(String::from).collect();
                let pids: Vec<i64> = v["pids"].as_array().into_iter().flatten().filter_map(|n| n.as_i64()).collect();
                crate::session::procs::close_apps(state, &names, &pids, v["mode"].as_str().unwrap_or("close"));
            }
        }
        WebEvent::Text(conn, text) => {
            if !state.web.as_ref().is_some_and(|(c, _)| *c == conn) {
                return; // stale connection
            }
            match serde_json::from_str::<In>(&text) {
                Ok(msg) => handle_msg(state, msg),
                Err(e) => tracing::warn!("bad message {text:?}: {e}"),
            }
        }
    }
}

pub fn handle_msg(state: &mut State, msg: In) {
    let serial = SERIAL_COUNTER.next_serial();
    let time = state.time();
    match msg {
        In::Output { w, h, scale, full } => {
            // Down to a quarter of a 1× screen's pixels (Settings → Streaming →
            // Resolution).
            let scale = if scale.is_finite() { scale.clamp(0.25, 4.0) } else { 1.0 };
            // Apps are told the scale in steps of 1/120 (fractional-scale),
            // and draw for that. Composing for the page's own 1.53 would
            // scale each of their frames from 1.5333: slow, and blurry. (The
            // page shows a picture at its window's size, however many pixels
            // it has.)
            let scale = if scale >= 1.0 { (scale * 120.0).round() / 120.0 } else { scale };
            // Below 1, apps still see a 1× screen (State::output_scale);
            // their frames are scaled down when composed.
            let out = scale.max(1.0);
            let (fw, fh) = full.unwrap_or((w, h));
            for (output, w, h) in [(&state.output, fw.max(w), fh.max(h)), (&state.desk_output, w, h)] {
                let size = ((w.max(1) as f64 * out).round() as i32, (h.max(1) as f64 * out).round() as i32);
                let mode = Mode { size: size.into(), refresh: 60_000 };
                output.change_current_state(Some(mode), None, Some(Scale::Fractional(out)), None);
                output.set_preferred(mode);
            }
            state.arrange_layers();
            let scale_changed = (scale - state.scale).abs() > 1e-6;
            state.scale = scale;
            // Bounds are only a hint; clients pick them up on their next
            // configure, so no need to send one now.
            let bounds = state.desktop_bounds();
            for w in &state.windows {
                if let WinKind::Toplevel(t) = &w.kind {
                    t.with_pending_state(|s| s.bounds = Some(bounds));
                }
            }
            if scale_changed {
                // Tell every surface; clients re-render at the new scale.
                let roots: Vec<_> = state.windows.iter().map(|w| w.surface().clone()).collect();
                for root in roots {
                    for (s, _) in frame::surface_tree(&root) {
                        state.update_surface_scale(&s);
                    }
                }
                for w in state.windows.iter_mut() {
                    w.dirty = true;
                }
            }
        }
        In::Position { id, x, y } => {
            if let Some(w) = state.win_mut(id) {
                w.pos = (x, y).into();
                // X11 apps must know where they are (they place their own
                // menus in absolute coordinates).
                if let WinKind::X11(xs) = &w.kind
                    && !xs.is_override_redirect() {
                    let size = xs.geometry().size;
                    let _ = xs.configure(Rectangle::new((x, y).into(), size));
                }
            }
        }
        In::Motion { id, x, y, dx, dy } => {
            state.user_activity();
            let Some(w) = state.win(id) else { return };
            let p = Point::from((x, y));
            let focus = surface_at(w.surface(), x, y);
            let ptr = state.seat.get_pointer().unwrap();
            let locked = state.pointer.locked.as_ref().is_some_and(|s| s.is_alive());
            state.pointer.log.motion(locked);
            // A locked pointer stays put: only the movement counts. (Until
            // the browser's own lock takes over, or while it's let go, the
            // page still reports where its cursor is. Moving the pointer
            // there undoes the warps of games that lock it, Xwayland's
            // emulation of X11 pointer warps included, and the view jumps.)
            if locked {
                if dx != 0.0 || dy != 0.0 {
                    state.relative_motion(dx, dy);
                    ptr.frame(state);
                }
                return;
            }
            if focus.as_ref().map(|f| &f.0) != state.pointer.focus.as_ref().map(|f| &f.0) {
                state.toplevel_drag_action(DndAction::empty());
            }
            state.pointer.focus = focus.clone();
            state.pointer.loc = p;
            state.pointer.win = Some(id);
            raise_x11_under_pointer(state, id);
            ptr.motion(state, focus, &MotionEvent { location: p, serial, time });
            if dx != 0.0 || dy != 0.0 {
                state.relative_motion(dx, dy);
            }
            ptr.frame(state);
            state.update_pointer_constraint();
        }
        In::Rel { dx, dy } => {
            state.user_activity();
            state.relative_motion(dx, dy);
            state.seat.get_pointer().unwrap().frame(state);
        }
        In::PointerLockLost => state.pointer_lock_lost(),
        In::ListApps => {
            let msg = crate::session::procs::list(state);
            state.send_json(msg);
        }
        In::AppSignal { pid, kill } => {
            crate::session::procs::signal(state, pid, kill);
            let msg = crate::session::procs::list(state);
            state.send_json(msg);
        }
        In::TrayActivate { id, kind, x, y } => {
            state.shell_click = Some(std::time::Instant::now());
            tray(state, crate::services::tray::Cmd::Activate { id, kind, x, y })
        }
        In::TrayScroll { id, delta, horizontal } => tray(state, crate::services::tray::Cmd::Scroll { id, delta, horizontal }),
        In::TrayMenu { id } => tray(state, crate::services::tray::Cmd::Menu { id }),
        In::TrayMenuEvent { id, item } => {
            state.shell_click = Some(std::time::Instant::now());
            tray(state, crate::services::tray::Cmd::MenuEvent { id, item })
        }
        In::NotificationClosed { id, reason } => notification_closed(state, id, reason),
        In::NotificationAction { id, action } if id >= crate::services::portal::NOTIFY_BASE => {
            state.shell_click = Some(std::time::Instant::now());
            if let Some(p) = &state.portal {
                p.send(crate::services::portal::Cmd::NotificationAction { id, action });
            }
        }
        In::NotificationAction { id, action } => {
            state.shell_click = Some(std::time::Instant::now());
            tray(state, crate::services::tray::Cmd::NotificationAction { id, action })
        }
        In::Hidden { id, on } => set_hidden(state, id, on),
        In::Wm { id, s } => {
            // Small, and an object: it goes back to the page, and X11 windows
            // hear whether they're minimized.
            if s.is_object() && s.to_string().len() <= 2048
                && let Some(w) = state.win_mut(id) {
                if let WinKind::X11(x) = &w.kind {
                    crate::wayland::xwayland::set_minimized(x, s["min"] == true);
                }
                w.wm = Some(s);
            }
        }
        In::Desks { s } => {
            if s.is_object() && s.to_string().len() <= 4096 {
                state.desks = Some(s);
            }
        }
        In::PadAdd { i } => {
            let name = format!("WebDE {}", state.session.id);
            let tx = state.to_page.clone();
            if let Err(e) = state.pads.add(i, &name, tx) {
                state.send_json(json!({"t": "pad_error", "i": i, "error": e}));
            }
        }
        In::PadRemove { i } => state.pads.remove(i),
        In::Pad { i, b, a } => {
            state.user_activity();
            state.pads.update(i, &b, &a);
        }
        In::Appearance(v) => {
            // New apps get the cursor theme (XCURSOR_* for Qt, X11, Electron…).
            state.cursor_env = [("cursor_theme", "XCURSOR_THEME"), ("cursor_size", "XCURSOR_SIZE")]
                .iter()
                .filter_map(|(k, var)| {
                    let val = match &v[*k] {
                        Json::String(s) if !s.is_empty() => s.clone(),
                        Json::Number(n) => n.to_string(),
                        _ => return None,
                    };
                    Some((var.to_string(), val))
                })
                .collect();
            if let Some(p) = &state.portal {
                p.send(crate::services::portal::Cmd::Appearance(crate::services::portal::Appearance::from_page(&v)));
            }
        }
        In::FileChooserDone { id, paths, choices, filter } => {
            if let Some(p) = &state.portal {
                let uris: Option<Vec<String>> = paths.map(|p| p.iter().map(|p| crate::services::portal::file_uri(p)).collect());
                p.send(crate::services::portal::Cmd::FileChooserDone { id, reply: json!({"uris": uris, "choices": choices, "filter": filter}) });
            }
        }
        In::AppShortcutsDone { id, shortcuts } => {
            if let Some(p) = &state.portal {
                p.send(crate::services::portal::Cmd::ShortcutsDone { id, reply: shortcuts });
            }
        }
        In::AppShortcut { app, id, pressed } => {
            state.user_activity();
            if let Some(p) = &state.portal {
                p.send(crate::services::portal::Cmd::Shortcut { app, id, pressed });
            }
        }
        In::AppShortcutSet { app, id, keys, label } => {
            if let Some(p) = &state.portal {
                p.send(crate::services::portal::Cmd::ShortcutSet { app, id, keys, label });
            }
        }
        In::AppShortcutsForget { app } => {
            if let Some(p) = &state.portal {
                p.send(crate::services::portal::Cmd::ShortcutsForget { app });
            }
        }
        In::FsList { req, path, hidden } => {
            let mut v = crate::services::portal::list_dir(&path, hidden);
            v["t"] = "fs_list".into();
            v["req"] = req.into();
            state.send_json(v);
        }
        In::FsPlaces { req } => state.send_json(json!({"t": "fs_places", "req": req, "places": crate::services::portal::places()})),
        In::FsFind { req, path, query, hidden } => {
            // Off the main loop: a big tree takes a moment.
            let tx = state.to_page.clone();
            std::thread::spawn(move || {
                let mut v = crate::services::portal::find(&path, &query, hidden);
                v["t"] = "fs_find".into();
                v["req"] = req.into();
                if let Some(tx) = tx {
                    let _ = tx.send(v);
                }
            });
        }
        In::FsMkdir { req, path } => {
            let error = std::fs::create_dir(&path).err().map(|e| e.to_string());
            state.send_json(json!({"t": "fs_mkdir", "req": req, "path": path, "error": error}));
        }
        In::Media { player, action, position } => {
            if let Some(m) = &state.media {
                m.send(crate::services::media::Cmd::Action { player, action, position });
            }
        }
        In::ReleaseButtons => {
            state.pen_release();
            let held: Vec<u32> = state.pointer.buttons.drain().collect();
            if !held.is_empty() {
                state.toplevel_drag_drop();
                let ptr = state.seat.get_pointer().unwrap();
                for button in held {
                    ptr.button(state, &ButtonEvent { serial: SERIAL_COUNTER.next_serial(), time, button, state: ButtonState::Released });
                }
                ptr.frame(state);
            }
        }
        In::Leave => {
            state.toplevel_drag_action(DndAction::empty());
            state.pointer.focus = None;
            let ptr = state.seat.get_pointer().unwrap();
            ptr.motion(state, None, &MotionEvent { location: (0.0, 0.0).into(), serial, time });
            ptr.frame(state);
        }
        In::Button { button, pressed } => {
            state.user_activity();
            // A second press or a release without a press would confuse
            // the seat's grab (and X's).
            let fresh = if pressed { state.pointer.buttons.insert(button) } else { state.pointer.buttons.remove(&button) };
            if !fresh {
                return;
            }
            if pressed {
                state.pointer_clicked();
                state.layer_click(state.pointer.win);
            } else if state.pointer.buttons.is_empty() {
                state.toplevel_drag_drop();
            }
            let ptr = state.seat.get_pointer().unwrap();
            let st = if pressed { ButtonState::Pressed } else { ButtonState::Released };
            ptr.button(state, &ButtonEvent { serial, time, button, state: st });
            ptr.frame(state);
        }
        In::Axis { dx, dy, discrete } => {
            state.user_activity();
            let ptr = state.seat.get_pointer().unwrap();
            let mut f = AxisFrame::new(time).source(if discrete { AxisSource::Wheel } else { AxisSource::Finger });
            for (axis, v) in [(Axis::Horizontal, dx), (Axis::Vertical, dy)] {
                if v != 0.0 {
                    f = f.value(axis, v);
                    if discrete {
                        f = f.v120(axis, (v.signum() * 120.0) as i32);
                    }
                }
            }
            ptr.axis(state, f);
            ptr.frame(state);
        }
        In::AxisStop { h, v } => {
            let ptr = state.seat.get_pointer().unwrap();
            let mut f = AxisFrame::new(time).source(AxisSource::Finger);
            for (axis, on) in [(Axis::Horizontal, h), (Axis::Vertical, v)] {
                if on {
                    f = f.stop(axis);
                }
            }
            ptr.axis(state, f);
            ptr.frame(state);
        }
        In::Pinch { scale, rotation, end } => {
            state.user_activity();
            let ptr = state.seat.get_pointer().unwrap();
            if !end && !std::mem::replace(&mut state.pointer.pinching, true) {
                ptr.gesture_pinch_begin(state, &GesturePinchBeginEvent { serial, time, fingers: 2 });
            }
            if end {
                end_pinch(state, false);
            } else {
                ptr.gesture_pinch_update(state, &GesturePinchUpdateEvent { time, delta: (0.0, 0.0).into(), scale: scale.clamp(0.001, 1000.0), rotation });
            }
            ptr.frame(state);
        }
        In::Pen(s) => state.pen(s),
        In::PenAway => state.pen_away(),
        In::Key { code, pressed } => {
            state.user_activity();
            let kb = state.seat.get_keyboard().unwrap();
            let st = if pressed { KeyState::Pressed } else { KeyState::Released };
            // xkb keycodes are evdev codes + 8.
            kb.input::<(), _>(state, Keycode::new(code + 8), st, serial, time, |_, _, _| FilterResult::Forward);
        }
        In::SendKeys { id, codes } => {
            state.user_activity();
            send_keys(state, id, &codes);
        }
        In::Focus { id } => set_focus(state, id),
        In::ImePreedit { text, cursor } => state.ime_preedit(text, cursor),
        In::ImeCommit { text } => state.ime_commit(text),
        In::Text { text } => {
            state.user_activity();
            state.type_text(text);
        }
        In::DragStart { files, text, uri } => state.browser_drag_start(files, text, uri),
        In::DragCancel => state.browser_drag_cancel(),
        In::DropBegin { files, text, uris } => state.browser_drop_begin(files, text, uris),
        In::DropEnd => state.browser_drop_end(),
        In::Touch { kind, id, slot, x, y } => {
            state.user_activity();
            let Some(t) = state.seat.get_touch() else { return };
            let location = Point::from((x, y));
            let slot = TouchSlot::from(Some(slot));
            match kind {
                TouchKind::Down => {
                    let Some(w) = state.win(id) else { return };
                    let focus = surface_at(w.surface(), x, y);
                    t.down(state, focus, &touch::DownEvent { slot, location, serial, time });
                }
                // The point stays with the surface it went down on.
                TouchKind::Motion => t.motion(state, None, &touch::MotionEvent { slot, location, time }),
                TouchKind::Up => {
                    state.toplevel_drag_drop();
                    t.up(state, &touch::UpEvent { slot, serial, time });
                }
                TouchKind::Cancel => return t.cancel(state),
            }
            t.frame(state);
        }
        In::Configure { id, w, h, maximized, fullscreen, tiled } => {
            if fullscreen {
                tracing::debug!("window {id}: asked to be full screen at {w}x{h} (scale {})", state.scale);
            }
            if let Some(win) = state.win(id)
                && let WinKind::X11(x) = &win.kind {
                let _ = x.set_maximized(maximized && !fullscreen);
                let _ = x.set_fullscreen(fullscreen);
                let _ = x.configure(Rectangle::new(win.pos, (w.max(1), h.max(1)).into()));
            }
            if let Some(WinKind::Toplevel(t)) = state.win(id).map(|w| &w.kind) {
                t.with_pending_state(|s| {
                    s.size = Some((w.max(1), h.max(1)).into());
                    if maximized && !fullscreen {
                        s.states.set(xdg_toplevel::State::Maximized);
                    } else {
                        s.states.unset(xdg_toplevel::State::Maximized);
                    }
                    if fullscreen {
                        s.states.set(xdg_toplevel::State::Fullscreen);
                    } else {
                        s.states.unset(xdg_toplevel::State::Fullscreen);
                    }
                    // Snapped: square corners and no shadow on those edges
                    // (smithay leaves these out for apps too old for them).
                    let edges = [(1, xdg_toplevel::State::TiledTop), (2, xdg_toplevel::State::TiledBottom), (4, xdg_toplevel::State::TiledLeft), (8, xdg_toplevel::State::TiledRight)];
                    for (bit, st) in edges {
                        if tiled & bit != 0 && !fullscreen {
                            s.states.set(st);
                        } else {
                            s.states.unset(st);
                        }
                    }
                });
                t.send_configure();
            }
        }
        In::Close { id } => match state.win(id).map(|w| &w.kind) {
            Some(WinKind::Toplevel(t)) => t.send_close(),
            Some(WinKind::X11(x)) => {
                let x = x.clone();
                crate::wayland::xwayland::close(state, &x);
            }
            _ => {}
        },
        In::DismissPopups => {
            for w in state.windows.iter().rev() {
                if let WinKind::Popup { surface, .. } = &w.kind {
                    surface.send_popup_done();
                }
            }
        }
        In::Pong { n } => state.net.on_pong(n, std::time::Instant::now()),
        In::Ack { id, seq, held } => {
            let held = std::time::Duration::from_secs_f64((held / 1000.0).clamp(0.0, 10.0));
            if let Some(w) = state.windows.iter_mut().find(|w| w.id == id) {
                w.stream.ack(seq, held, Some(&mut state.net));
            }
            release_window(state, id);
            state.queue_pump();
        }
        In::Visible { on } => {
            if on != state.visible {
                tracing::debug!("session {}", if on { "visible" } else { "hidden" });
                state.visible = on;
                // The page kept the windows as they were last sent (and the
                // video decoders their state), so only what changed since
                // needs sending.
                if on {
                    for w in state.windows.iter_mut() {
                        w.dirty = true;
                    }
                    state.queue_pump();
                }
            }
        }
        In::Keyframe { id } => {
            if let Some(w) = state.win_mut(id) {
                w.stream.need_key = true;
                w.dirty = true;
                // Video only resumes with the next change; repaint all
                // meanwhile so nothing stale stays on screen.
                w.canvas = Default::default();
            }
            state.queue_pump();
        }
        In::Caps(caps) => {
            tracing::info!("browser decodes: h264 {}, webp {}", caps.h264, caps.webp);
            state.net.caps = caps;
        }
        In::Stream(prefs) => {
            tracing::info!("streaming settings: {prefs:?}");
            state.net.prefs = prefs;
            sound_format(state);
        }
        In::Spawn { cmd } => spawn_app(state, &cmd),
        In::SetClipboard { text } => state.set_clipboard_from_browser(Some(text), None),
        In::Audio { on, opus } => {
            state.audio_wanted = on;
            state.audio_opus = opus;
            sound_format(state);
            if let Some(a) = state.audio.as_mut() {
                if on { a.start_capture() } else { a.stop_capture() }
            }
        }
        In::MicOff => {
            if let Some(a) = state.audio.as_mut() {
                a.mic_stop();
            }
        }
        In::Volume(set) => {
            if let Some(m) = &state.mixer {
                m.send(crate::sound::mixer::Cmd::Set(set));
            }
        }
    }
}

/// How many open notifications a session keeps for its list; past that,
/// the oldest are closed (as expired).
const KEEP_NOTIFICATIONS: usize = 50;

/// A message for the page, on its way: notifications are kept (with the
/// time they came) until they close, for the page's list.
pub fn keep_notification(state: &mut State, mut m: Json) -> Json {
    match m.get("t").and_then(Json::as_str) {
        Some("notify") => {
            let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
            m["time"] = json!(now);
            let id = m["id"].clone();
            state.notifications.retain(|n| n["id"] != id);
            state.notifications.push(m.clone());
            while state.notifications.len() > KEEP_NOTIFICATIONS {
                let old = state.notifications.remove(0);
                if let Some(id) = old["id"].as_u64() {
                    let id = id as u32;
                    state.send_json(json!({"t": "notify_close", "id": id}));
                    notification_closed(state, id, 1);
                }
            }
        }
        Some("notify_close") => {
            let id = m["id"].clone();
            state.notifications.retain(|n| n["id"] != id);
        }
        _ => {}
    }
    m
}

/// The page closed a notification (1 expired, 2 dismissed): tell its app.
fn notification_closed(state: &mut State, id: u32, reason: u32) {
    state.notifications.retain(|n| n["id"] != json!(id));
    if id >= crate::services::portal::NOTIFY_BASE {
        if let Some(p) = &state.portal {
            p.send(crate::services::portal::Cmd::NotificationClosed { id });
        }
    } else {
        tray(state, crate::services::tray::Cmd::NotificationClosed { id, reason });
    }
}

fn tray(state: &State, cmd: crate::services::tray::Cmd) {
    if let Some(t) = &state.tray {
        t.send(cmd);
    }
}

/// Xwayland picks the X window for pointer events from its own stacking
/// order, and drops events that land on a window other than the one the
/// pointer is over in the browser (e.g. a minimized window that is still
/// mapped in X, or one the browser shows lower). Raising the window under
/// the pointer in X keeps the two in step.
pub fn raise_x11_under_pointer(state: &mut State, id: u32) {
    if state.pointer.x_top == Some(id) {
        return;
    }
    let Some(w) = state.win(id) else { return };
    let WinKind::X11(x) = &w.kind else { return };
    let x = x.clone();
    state.pointer.x_top = Some(id);
    if let Some(xwm) = state.xwm.as_mut() {
        let _ = xwm.raise_window(&x);
    }
}

/// End a pinch under way; `cancelled`: what it did so far shouldn't count.
fn end_pinch(state: &mut State, cancelled: bool) {
    if std::mem::take(&mut state.pointer.pinching) {
        let ptr = state.seat.get_pointer().unwrap();
        let time = state.time();
        ptr.gesture_pinch_end(state, &GesturePinchEndEvent { serial: SERIAL_COUNTER.next_serial(), time, cancelled });
    }
}

/// Give window `id` the keyboard just long enough to press and let go of
/// `codes`, then give it back to whatever had it. Nothing else changes:
/// not the stacking, nor which window looks active.
fn send_keys(state: &mut State, id: u32, codes: &[u32]) {
    let Some(target) = state.win(id).map(|w| w.focus_target()) else { return };
    if codes.is_empty() || codes.len() > 8 {
        return;
    }
    let kb = state.seat.get_keyboard().unwrap();
    let before = kb.current_focus();
    let moved = before.as_ref() != Some(&target);
    if moved {
        kb.set_focus(state, Some(target), SERIAL_COUNTER.next_serial());
    }
    let presses = codes.iter().map(|c| (*c, KeyState::Pressed)).chain(codes.iter().rev().map(|c| (*c, KeyState::Released)));
    for (code, st) in presses {
        let time = state.time();
        // xkb keycodes are evdev codes + 8.
        kb.input::<(), _>(state, Keycode::new(code + 8), st, SERIAL_COUNTER.next_serial(), time, |_, _, _| FilterResult::Forward);
    }
    if moved {
        kb.set_focus(state, before, SERIAL_COUNTER.next_serial());
    }
}

pub fn set_focus(state: &mut State, id: Option<u32>) {
    state.focused = id;
    // Whatever X11 app grabbed it has to ask again.
    state.x11_grab = None;
    let target = id.and_then(|id| state.win(id)).map(|w| w.focus_target());
    // Not minimized any more (before it gets the keyboard, which Wine
    // refuses for a minimized window).
    if let Some(crate::wayland::focus::KbFocus::X11(x)) = &target {
        crate::wayland::xwayland::set_minimized(x, false);
    }
    // X11 stacking: raise the window in the X server too, so X's idea of
    // what's on top matches the browser's.
    if let (Some(crate::wayland::focus::KbFocus::X11(x)), Some(xwm)) = (&target, state.xwm.as_mut()) {
        let _ = xwm.raise_window(x);
        state.pointer.x_top = id;
    }
    let kb = state.seat.get_keyboard().unwrap();
    kb.set_focus(state, target, SERIAL_COUNTER.next_serial());
    // The window in front may hold the pointer.
    state.update_pointer_constraint();
    // Tell toplevels whether they're active (affects e.g. cursor blinking,
    // title colors in CSD apps).
    for w in &state.windows {
        if let WinKind::Toplevel(t) = &w.kind {
            let active = Some(w.id) == id;
            let changed = t.with_pending_state(|s| {
                if active { s.states.set(xdg_toplevel::State::Activated) } else { s.states.unset(xdg_toplevel::State::Activated) }
            });
            if changed && t.is_initial_configure_sent() {
                t.send_configure();
            }
        }
        if let WinKind::X11(x) = &w.kind
            && !x.is_override_redirect() {
            let _ = x.set_activated(Some(w.id) == id);
        }
    }
}

/// The environment apps get: this session's displays, audio devices and
/// bus, and none of the host desktop's launch identity.
pub fn app_env(state: &State) -> Vec<(String, String)> {
    let mut env: Vec<(String, String)> = vec![
        ("WAYLAND_DISPLAY".into(), state.socket_name.clone()),
        ("XDG_SESSION_TYPE".into(), "wayland".into()),
        ("GDK_BACKEND".into(), "wayland".into()),
        ("QT_QPA_PLATFORM".into(), "wayland".into()),
    ];
    if let Some(a) = &state.audio {
        env.extend(a.env().iter().map(|(k, v)| (k.to_string(), v.to_string())));
    }
    // X11 apps go to our Xwayland (never the host's real X display).
    if let Some(n) = state.xdisplay {
        env.push(("DISPLAY".into(), format!(":{n}")));
    }
    if let Some(bus) = &state.bus {
        env.push(("DBUS_SESSION_BUS_ADDRESS".into(), bus.address.clone()));
    }
    // Toolkits with phone layouts: Qt Quick Controls and Kirigami (KDE)
    // switch to them. GTK 4 / libadwaita apps adapt to the narrow window
    // by themselves.
    env.extend(state.portal_env.iter().cloned());
    env.extend(state.cursor_env.iter().cloned());
    if state.mobile {
        env.push(("QT_QUICK_CONTROLS_MOBILE".into(), "1".into()));
        env.push(("PLASMA_PLATFORM".into(), "phone:handset".into()));
    }
    env
}

/// Variables removed from apps' environment. DISPLAY is set again when
/// Xwayland runs. The rest is launch identity meant for us, not for our
/// apps: started from VS Code, CHROME_DESKTOP=code.desktop made Chromium
/// call itself VS Code (and get its icon); GIO/startup ids would point at
/// the wrong launcher.
pub const ENV_REMOVE: &[&str] = &[
    "DISPLAY", "CHROME_DESKTOP", "GIO_LAUNCHED_DESKTOP_FILE", "GIO_LAUNCHED_DESKTOP_FILE_PID",
    "DESKTOP_STARTUP_ID", "XDG_ACTIVATION_TOKEN", "BAMF_DESKTOP_FILE_HINT", "DBUS_SESSION_BUS_PID",
];

pub fn spawn_app(state: &State, cmd: &str) {
    tracing::info!("spawning {cmd:?}");
    let mut command = std::process::Command::new("sh");
    command.arg("-c").arg(cmd);
    for var in ENV_REMOVE {
        command.env_remove(var);
    }
    command.envs(app_env(state));
    // Their output goes to the session's apps log, apart from WebDE's own.
    match crate::logging::open_append(&crate::logging::apps_log(&state.session.id)).and_then(|f| Ok((f.try_clone()?, f))) {
        Ok((out, err)) => {
            command.stdin(std::process::Stdio::null()).stdout(out).stderr(err);
        }
        Err(e) => tracing::warn!("can't open the apps log: {e}"),
    }
    let child = command.spawn();
    match child {
        Ok(mut c) => {
            let mut launched = state.launched.borrow_mut();
            // SAFETY: signal 0 only checks that the process exists.
            launched.retain(|&pid, _| unsafe { libc::kill(pid, 0) } == 0);
            launched.insert(c.id() as i32, cmd.to_string());
            drop(launched);
            // Exited at once: it may have handed over to a copy running
            // elsewhere (single-instance apps). The page checks.
            let (tx, cmd, at) = (state.to_page.clone(), cmd.to_string(), std::time::Instant::now());
            std::thread::spawn(move || {
                let status = c.wait();
                let secs = at.elapsed().as_secs_f64();
                if let Some(tx) = tx.filter(|_| secs < 15.0) {
                    let code = status.ok().and_then(|s| s.code());
                    let _ = tx.send(json!({"t": "spawn_exit", "cmd": cmd, "code": code, "secs": secs}));
                }
            });
        }
        Err(e) => {
            tracing::warn!("can't start {cmd:?}: {e}");
            state.error_to_page(format!("Couldn't start {cmd}: {e}"));
        }
    }
}

/// The page says whether a window can be seen. Hidden toplevels are also
/// told they're suspended (xdg-shell 6), so apps can stop animating.
fn set_hidden(state: &mut State, id: u32, on: bool) {
    let Some(w) = state.win_mut(id) else { return };
    if w.hidden == on {
        return;
    }
    w.hidden = on;
    if !on {
        // Its changes since it was hidden go out now.
        w.dirty = true;
    }
    if let WinKind::Toplevel(t) = &w.kind
        && t.xdg_toplevel().version() >= 6 {
        t.with_pending_state(|s| {
            if on {
                s.states.set(xdg_toplevel::State::Suspended);
            } else {
                s.states.unset(xdg_toplevel::State::Suspended);
            }
        });
        t.send_pending_configure();
    }
    if !on {
        state.pump_at(std::time::Instant::now());
    }
}

/// Captured app sound for the browser, a message ready to send: `u8 4 |
/// s16le stereo PCM` or `u8 8 | u8 flags | Opus packet`.
pub fn send_audio(state: &mut State, msg: Vec<u8>) {
    if !state.audio_wanted {
        return;
    }
    if let Some((_, tx)) = &state.web {
        let _ = tx.send(Message::Binary(msg.into()));
    }
}

/// How sound goes to this browser: Opus at the bitrate its settings ask
/// for, if it decodes Opus; PCM otherwise.
pub fn sound_format(state: &mut State) {
    let kbps = if state.audio_opus { state.net.prefs.sound.opus_kbps() } else { None };
    if let Some(a) = &state.audio {
        a.set_opus(kbps);
    }
}

/// A window's new picture.
enum Composed {
    /// In its canvas; these parts changed.
    Pixels(Vec<frame::Rect>),
    /// Drawn on the GPU. None: nothing changed.
    Gpu(Option<frame::Shot>),
}

impl Composed {
    fn is_empty(&self) -> bool {
        match self {
            Composed::Pixels(rects) => rects.is_empty(),
            Composed::Gpu(shot) => shot.is_none(),
        }
    }
}

/// Called every tick: encode and send dirty windows, and keep clients
/// ticking when there's nothing (or nobody) to send to.
pub fn pump_frames(state: &mut State) {
    pump_once(state);
    // Frames apps had queued behind the ones just taken (timing.rs).
    while state.resume_queued() {
        pump_once(state);
    }
}

fn pump_once(state: &mut State) {
    use crate::picture::stream::{Job, Picture, Work, WinStream};
    // Notice a pointer lock the client gave up.
    if state.pointer.locked.is_some() {
        state.update_pointer_constraint();
    }
    // Hidden or no viewer: windows run (their frame callbacks are
    // released) but aren't composed or sent.
    let out = state.web.as_ref().filter(|_| state.visible).map(|(_, tx)| tx.clone());
    let scale = state.scale;
    let now = std::time::Instant::now();
    let max_fps = state.net.prefs.max_fps;
    let max_in_flight = state.net.in_flight();
    let refine_after = WinStream::refine_delay(&state.net.prefs, &state.net);
    let render_node = state.gpu.as_ref().map(|g| g.path.to_string_lossy().into_owned()).unwrap_or_else(|| "/dev/dri/renderD128".into());
    let ids: Vec<u32> = state.windows.iter().map(|w| w.id).collect();
    // Earliest frame slot a waiting window needs.
    let mut wake: Option<std::time::Instant> = None;
    for id in ids {
        let Some(w) = state.win_mut(id) else { continue };
        let root = w.wl.clone();
        if let Some(t) = frame::free_spent_paced(&root, &mut w.stream.last_freed, crate::picture::stream::refresh(max_fps), now) {
            wake = Some(wake.map_or(t, |w: std::time::Instant| w.min(t)));
        }
        let Some(w) = state.win(id) else { continue };
        let Some(out) = out.clone().filter(|_| w.mapped) else {
            if w.dirty {
                // At the frame rate cap, though nobody looks: apps that draw
                // whenever they may would otherwise never rest.
                if let Some(t) = w.stream.callback_slot(max_fps, now).filter(|_| w.mapped) {
                    wake = Some(wake.map_or(t, |w: std::time::Instant| w.min(t)));
                    continue;
                }
                let root = w.wl.clone();
                state.win_mut(id).unwrap().dirty = false;
                state.release_callbacks(id, now);
                state.content_taken(&root, None);
            }
            continue;
        };
        // Nobody can see it: nothing is composed or sent (its changes add
        // up and go out when it shows again), and its app may draw once a
        // second, enough to stay alive without spending the CPU (a music
        // player in the background redrew at 60 fps).
        if w.hidden {
            if w.dirty && w.stream.last_callback.is_none_or(|t| now - t >= HIDDEN_FRAME_EVERY) {
                let root = w.wl.clone();
                state.release_callbacks(id, now);
                state.content_taken(&root, None);
            }
            continue;
        }
        let idle_lossy = !w.dirty
            && w.stream.lossy.is_some()
            && w.stream.last_change.is_none_or(|t| now - t >= refine_after);
        // Callbacks owed at the next refresh (below).
        if w.stream.callback_due {
            match w.stream.callback_slot(max_fps, now) {
                Some(t) => wake = Some(wake.map_or(t, |w: std::time::Instant| w.min(t))),
                None => state.release_callbacks(id, now),
            }
        }
        let Some(w) = state.win(id) else { continue };
        if !(w.dirty || idle_lossy) {
            continue;
        }
        // A commit that changes nothing on screen: it isn't a frame and
        // takes no slot (Mesa's Vulkan sends one after each frame, to wait
        // for it with fifo; waiting a refresh for each halved the rate).
        let empty = w.dirty && !w.drew && frame::up_to_date(&w.wl, scale, &w.canvas);
        // Sharpening isn't held to the frame rate: an app that redraws all
        // the time, changing nothing, would keep taking its turn.
        let cap = if idle_lossy { u32::MAX } else { max_fps };
        if !empty && !w.stream.can_send(cap, max_in_flight, now) {
            tracing::trace!("window {id}: waiting (encoding {}, unacked {}/{max_in_flight})", w.stream.encoding, w.stream.unacked());
            if let Some(t) = w.stream.waiting_for_slot(max_fps, max_in_flight, now) {
                wake = Some(wake.map_or(t, |w: std::time::Instant| w.min(t)));
            }
            if let Some(w) = state.win_mut(id) {
                let what = w.stream.waits_for(max_in_flight);
                w.stream.log.waiting(now, what);
            }
            continue;
        }
        let mut pre: Vec<Message> = Vec::new();
        if let Some(n) = state.net.probe(now) {
            pre.push(crate::web::text(json!({"t": "ping", "n": n}).to_string()));
        }
        let (net, enc_done, start) = (&state.net, state.enc_done.clone(), state.start);
        let w = state.windows.iter_mut().find(|w| w.id == id).unwrap();
        let fullscreen = w.is_fullscreen();
        let game = fullscreen || crate::wayland::timing::content_of(&w.wl) == crate::wayland::timing::Content::Motion;
        let mut taken = None;
        let shown = if empty { w.stream.last_shown(now) } else { w.stream.take_slot(now, max_fps) };
        let (img_w, img_h, work) = if w.dirty {
            w.dirty = false;
            w.drew = false;
            let root = w.wl.clone();
            // Only now are frames on the GPU read: those in between weren't.
            // Those sent as video aren't at all, if the GPU can draw them.
            let t0 = std::time::Instant::now();
            let drawn = match state.gpu.as_mut() {
                Some(gpu) if w.stream.on_gpu(net) => frame::draw_window(&root, scale, &mut w.canvas, gpu),
                _ => None,
            };
            let composed = if let Some((logical, shot)) = drawn {
                tracing::trace!("window {id}: drawn in {:?}", t0.elapsed());
                w.stream.log.drawn(t0.elapsed());
                Some((logical, Composed::Gpu(shot)))
            } else {
                let t0 = std::time::Instant::now();
                if frame::read_tree(&root, state.gpu.as_mut()) {
                    w.stream.log.read(t0.elapsed());
                }
                let t0 = std::time::Instant::now();
                let exact = !w.stream.video;
                let behind = w.canvas.behind();
                let composed = frame::compose_window(&root, scale, &mut w.canvas, exact);
                if !behind && composed.as_ref().is_some_and(|c| !c.1.is_empty()) {
                    w.stream.changed();
                }
                tracing::trace!("window {id}: composed in {:?}, changed {:?}", t0.elapsed(), composed.as_ref().map(|c| &c.1));
                w.stream.log.composed(t0.elapsed());
                composed.map(|(logical, changed)| (logical, Composed::Pixels(changed)))
            };
            if let Some(line) = w.stream.log.line(now, w.stream.video) {
                tracing::debug!("window {id}: {line}");
            }
            let Some((logical, changed)) = composed else {
                state.send_frame_callbacks(id);
                state.content_taken(&root, None);
                continue;
            };
            let geo = window_geometry(w.surface(), logical);
            let input = input_bbox(w.surface(), logical);
            let limits = match w.x11() {
                Some(x) => (x.min_size().unwrap_or_default(), x.max_size().unwrap_or_default()),
                None => size_limits(w.surface()),
            };
            // Everything here is in logical (CSS) px; the frame itself is
            // in device px, `scale` times larger.
            let geo_msg = json!({
                "t": "geometry", "id": id,
                "x": geo.loc.x, "y": geo.loc.y, "w": geo.size.w, "h": geo.size.h,
                "sw": logical.w, "sh": logical.h,
                "ix": input.loc.x, "iy": input.loc.y, "iw": input.size.w, "ih": input.size.h,
                "min_w": limits.0.w, "min_h": limits.0.h, "max_w": limits.1.w, "max_h": limits.1.h,
            });
            if w.sent_geo.as_ref() != Some(&geo_msg) {
                w.sent_geo = Some(geo_msg.clone());
                pre.push(crate::web::text(geo_msg.to_string()));
            }
            if changed.is_empty() {
                for m in pre {
                    let _ = out.send(m);
                }
                // The app may draw on at the next refresh.
                w.stream.callback_due = true;
                let t = w.stream.callback_slot(max_fps, now).unwrap_or(now);
                wake = Some(wake.map_or(t, |w: std::time::Instant| w.min(t)));
                state.content_taken(&root, Some(shown));
                continue;
            }
            taken = Some(root.clone());
            // What every video frame is sent with.
            let video = |stream: &mut WinStream, img: Picture, (iw, ih): (u32, u32)| {
                stream.note_lossy(frame::R::new(0, 0, iw as i32, ih as i32));
                Work::Video {
                    img,
                    key: std::mem::take(&mut stream.need_key),
                    kbps: WinStream::video_kbps(net, iw, ih, max_fps, game),
                    fps: max_fps,
                    encoder: net.prefs.video,
                    render_node: render_node.clone(),
                    time_ms: start.elapsed().as_millis() as i64,
                    half: !fullscreen && WinStream::half_video(&net.prefs, iw, ih, scale),
                }
            };
            match changed {
                Composed::Gpu(shot) => {
                    let Some(shot) = shot else { continue };
                    w.stream.drawn(shot.share, now);
                    let size = (shot.w, shot.h);
                    (size.0, size.1, video(&mut w.stream, Picture::Gpu(shot), size))
                }
                Composed::Pixels(changed) => {
                    let Some(img) = w.canvas.img.as_ref() else { continue };
                    let rects: Vec<frame::R> = changed.iter().map(|&(x, y, cw, ch)| frame::R::new(x as i32, y as i32, cw as i32, ch as i32)).collect();
                    let work = match w.stream.plan(net, img, &rects, crate::wayland::timing::content_of(&root), now) {
                        None => {
                            let copy = frame::Image { w: img.w, h: img.h, px: img.px.clone() };
                            video(&mut w.stream, Picture::Pixels(copy), (img.w, img.h))
                        }
                        Some(plans) => Work::Still(
                            rects
                                .iter()
                                .zip(plans)
                                .map(|(&r, plan)| {
                                    if plan.codec == crate::picture::stream::Codec::Jpeg {
                                        w.stream.note_lossy(r);
                                    }
                                    crate::picture::stream::Region {
                                        x: r.x as u32,
                                        y: r.y as u32,
                                        img: frame::Image { w: r.w as u32, h: r.h as u32, px: frame::extract(img, r) },
                                        codec: plan.codec,
                                        quality: plan.quality,
                                    }
                                })
                                .collect(),
                        ),
                    };
                    (img.w, img.h, work)
                }
            }
        } else {
            // Re-send what was sent lossily, now that it's settled.
            if w.canvas.behind() {
                // It was drawn on the GPU: read it, once.
                let root = w.wl.clone();
                let t0 = std::time::Instant::now();
                if frame::read_tree(&root, state.gpu.as_mut()) {
                    w.stream.log.read(t0.elapsed());
                }
                if frame::compose_window(&root, scale, &mut w.canvas, false).is_none() {
                    continue;
                }
            }
            w.canvas.free_targets();
            let Some(img) = w.canvas.img.as_ref() else { continue };
            let bounds = frame::R::new(0, 0, img.w as i32, img.h as i32);
            let lossy = w.stream.lossy.take().and_then(|r| r.intersect(bounds));
            if w.stream.video {
                w.stream.leave_video(now);
            }
            let Some(r) = lossy else { continue };
            tracing::trace!("window {id}: refining {r:?}");
            let codec = if net.budget_kbps() >= 150_000.0 || !net.caps.webp { crate::picture::stream::Codec::Png } else { crate::picture::stream::Codec::Webp };
            let px = frame::extract(img, r);
            let region = crate::picture::stream::Region { x: r.x as u32, y: r.y as u32, img: frame::Image { w: r.w as u32, h: r.h as u32, px }, codec, quality: 100 };
            (img.w, img.h, Work::Still(vec![region]))
        };
        let seq = w.stream.sent_seq.wrapping_add(1);
        let job = Job { out, pre, id, seq, buf_w: img_w, buf_h: img_h, work };
        w.stream.submit(job, &enc_done);
        // Let the client draw the next frame now if another may be in
        // flight; otherwise when the browser catches up.
        let release = w.stream.unacked() < max_in_flight;
        if release {
            w.stream.callbacks_pending = false;
            state.release_callbacks(id, now);
        } else {
            w.stream.hold_app(now);
        }
        if let Some(root) = taken {
            state.content_taken(&root, Some(shown));
        }
    }
    if let Some(t) = wake {
        state.pump_at(t);
    }
}

/// An encoder thread finished a frame.
pub fn frame_encoded(state: &mut State, d: crate::picture::stream::Done) {
    if let Some(w) = state.win_mut(d.id) {
        w.stream.encoded(&d);
        if d.gpu_failed {
            // Compose all of it again, our way.
            w.canvas = Default::default();
            w.stream.need_key = true;
            w.dirty = true;
        }
    }
    release_window(state, d.id);
    state.queue_pump();
}

/// Owed frame callbacks go out once the window may send again.
fn release_window(state: &mut State, id: u32) {
    let max_in_flight = state.net.in_flight();
    let Some(w) = state.win_mut(id) else { return };
    if w.hidden {
        return; // paced in pump_frames
    }
    if w.stream.callbacks_pending && w.stream.unacked() < max_in_flight {
        state.release_callbacks(id, std::time::Instant::now());
    }
}
