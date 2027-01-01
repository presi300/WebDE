//! Acting on what the page sends (messages.rs): input, and the
//! window-manager decisions it makes. Frames going to it are in pump.rs.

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

use crate::picture::surfaces;
use crate::session::launch::spawn_app;
use crate::session::messages::{In, TouchKind};
use crate::session::notifications::{notification_closed, tray};
use crate::session::pump::release_window;
use crate::session::{app_colors, assistant, camera, files, screens, shared, terminals};
use crate::session::state::{State, WinKind};
use crate::session::viewers::Who;
use crate::wayland::xdnd::Held;
use crate::web::{Page, WebEvent};

/// Height of the web-drawn title bar (must match TITLEBAR_H in session/types.ts).
pub const TITLEBAR_H: i32 = 32;

/// The surface of a window under a window-local point, with its offset in
/// the window. The browser already decided *which window* is there.
pub fn surface_at(root: &WlSurface, x: f64, y: f64) -> Option<(WlSurface, Point<f64, Logical>)> {
    // Topmost first.
    let target = surfaces::surface_tree(root).into_iter().rev().find(|(s, loc)| {
        with_states(s, |st| {
            let Some(size) = surfaces::logical_size(st) else { return false };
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

pub fn handle(state: &mut State, ev: WebEvent) {
    match ev {
        WebEvent::Connected(conn, tx, Page::Shared(device)) => {
            tracing::info!("a shared device connected ({conn})");
            shared::connected(state, conn, tx, device);
        }
        WebEvent::Connected(conn, tx, Page::Window(window)) => {
            tracing::info!("browser connected ({conn}), for window {window}");
            let before = state.own_tabs.iter().position(|t| t.window == window && t.view.web.is_some());
            if before.is_some() && state.who_uses() == before {
                let_go(state);
            }
            if state.own_tab_connected(window, conn, tx)
                && let Some(who) = state.who(conn) {
                let mut hello = hello(state);
                hello["window"] = window.into();
                state.viewer(who).send(hello);
                state.show_all(who);
                state.queue_pump();
            }
        }
        WebEvent::Connected(conn, tx, Page::Desktop) => {
            tracing::info!("browser connected ({conn})");
            if state.audio_to.is_some_and(|c| state.desk.is(c)) {
                stop_sound(state);
            }
            if state.desk.web.is_some() && state.who_uses().is_none() {
                let_go(state);
            }
            state.desk_connected(conn, tx);
            state.slow.unwatched();
            state.send_json(hello(state));
            state.update_idle_inhibit();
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
            if let Some(d) = &state.shared {
                state.send_json(d.state_now());
            }
            camera::tell_page(state);
            screens::tell_page(state);
            assistant::tell_page(state);
            if let Some(p) = &state.portal {
                p.send(crate::services::portal::Cmd::Refresh);
            }
            // The page that had the session took its controllers along.
            if state.using.is_none() {
                state.pads.clear();
            }
            // Resend the whole world. (A new page decides afresh what can
            // be seen.)
            state.show_all(None);
            if let Some(id) = state.desk.focused {
                state.send_json(json!({"t": "focused", "id": id}));
            }
        }
        WebEvent::Closed(conn) => {
            if shared::closed(state, conn) {
                return;
            }
            let Some(who) = state.who(conn) else { return };
            tracing::info!("browser disconnected ({conn})");
            if state.audio_to == Some(conn) {
                stop_sound(state);
            }
            if state.who_uses() == who {
                // Its controllers went with it.
                state.pads.clear();
                state.browser_drag_cancel();
                let_go(state);
                end_pinch(state, true);
                state.pen_away();
            }
            match who {
                Some(i) => state.own_tab_closed(i),
                None => {
                    state.desk.web = None;
                    camera::offer(state, None);
                    state.tell_tabs_of_desktop();
                }
            }
        }
        WebEvent::Binary(conn, data) => {
            if shared::binary(state, conn, &data) || state.who(conn).is_none() {
                return;
            }
            match data.first() {
                // u8 kind=1 | PNG: an image on the browser's clipboard.
                Some(1) => state.set_clipboard_image(data[1..].to_vec()),
                // The microphone. (Not while a shared device's is used:
                // they'd be mixed up.)
                Some(2 | 7) => {
                    if !shared_mic(state)
                        && let Some(a) = state.audio.as_mut() {
                        a.mic_message(&data);
                    }
                }
                Some(5) => camera::picture(state, conn, &data),
                Some(6) if state.desk.is(conn) => screens::picture(state, &data),
                // u8 kind=3 | u32 file index | bytes: a dropped file.
                Some(3) => state.browser_drop_data(&data[1..]),
                // u8 kind=4 | the same: a pasted file.
                Some(4) => state.paste_data(&data[1..]),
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
        WebEvent::Ask(text, reply) => assistant::ask(state, &text, reply),
        WebEvent::Text(conn, text) => {
            if shared::text(state, conn, &text) {
                return;
            }
            let Some(who) = state.who(conn) else { return }; // stale connection
            match serde_json::from_str::<In>(&text) {
                Ok(msg) => {
                    state.assistant.user_did(&msg);
                    handle_msg(state, who, msg);
                }
                Err(e) => tracing::warn!("bad message {text:?}: {e}"),
            }
        }
    }
}

/// What a page hears first.
fn hello(state: &State) -> Json {
    json!({"t": "hello", "protocol": crate::web::PROTOCOL, "socket": state.socket_name, "audio": state.audio.is_some(), "microphone_opus": crate::sound::opus::can_decode(), "tray": state.tray.is_some(), "mobile": state.mobile, "desktop": state.desk.web.is_some(),
        "app_shortcuts_problem": crate::services::portal::shortcuts_problem(state.config.session.dbus, state.bus.is_some(), state.portal.is_some())})
}

/// Whether what a page says about a window counts: only who sees it decides
/// about it. (The desktop's page may not have heard yet that one moved to a
/// tab.) The desktop's `wm` does: it's where the window comes back to.
fn heeded(state: &State, who: Who, msg: &In) -> bool {
    let id = match msg {
        In::Position { id, .. } | In::Motion { id, .. } | In::Configure { id, .. } | In::Hidden { id, .. } | In::Ack { id, .. } | In::Keyframe { id } => *id,
        In::Touch { id, kind: TouchKind::Down, .. } => *id,
        In::Pen(s) => s.id,
        In::Focus { id: Some(id) } => *id,
        In::Wm { .. } | In::Desks { .. } => return who.is_none(),
        // The pointer left one tab for another: that one may have said so
        // first.
        In::Leave | In::ReleaseButtons | In::AxisStop { .. } | In::PointerLockLost => return state.pointer.win.is_none() || state.who_points() == who,
        _ => return true,
    };
    state.win(id).is_none() || state.who_sees(id) == who
}

/// Work out the answer to one of a page's questions on a thread, and send it
/// to the page that asked.
fn answer_later(state: &State, who: Who, t: &'static str, req: u32, answer: impl FnOnce() -> Json + Send + 'static) {
    let Some((_, tx)) = &state.viewer(who).web else { return };
    let tx = tx.clone();
    std::thread::spawn(move || {
        let mut v = answer();
        v["t"] = t.into();
        v["req"] = req.into();
        let _ = tx.send(crate::web::text(v.to_string()));
    });
}

/// The fingers on the screen count as never put down.
fn cancel_touches(state: &mut State) {
    let Some(t) = state.seat.get_touch() else { return };
    state.drag_over_x11(None, Point::default());
    if let Some(location) = state.x11_drag_motion(None, None, Point::default()) {
        let (serial, time) = (SERIAL_COUNTER.next_serial(), state.time());
        let ptr = state.seat.get_pointer().unwrap();
        ptr.motion(state, None, &MotionEvent { location, serial, time });
        ptr.frame(state);
        state.x11_drag_let_go();
    }
    t.cancel(state);
}

/// Let go of the pen and the mouse buttons held.
fn release_buttons(state: &mut State) {
    state.pen_release();
    let held: Vec<u32> = state.pointer.buttons.drain().collect();
    if !held.is_empty() {
        let time = state.time();
        state.toplevel_drag_drop();
        let ptr = state.seat.get_pointer().unwrap();
        for button in held {
            ptr.button(state, &ButtonEvent { serial: SERIAL_COUNTER.next_serial(), time, button, state: ButtonState::Released });
        }
        state.x11_drag_let_go();
        ptr.frame(state);
    }
}

/// The page in use is gone (closed, its network lost, or another took its
/// place): what it held down it can't let go of any more.
fn let_go(state: &mut State) {
    release_buttons(state);
    // (Something dropped on an X11 app that hasn't answered yet: the finger
    // is up, and the app goes on with it.)
    if state.seat.get_touch().is_some_and(|t| t.is_grabbed()) && !state.x11_holds_drop() {
        cancel_touches(state);
    }
    if let Some(p) = &state.portal {
        p.send(crate::services::portal::Cmd::LetGo);
    }
    let kb = state.seat.get_keyboard().unwrap();
    for key in kb.pressed_keys() {
        let time = state.time();
        kb.input::<(), _>(state, key, KeyState::Released, SERIAL_COUNTER.next_serial(), time, |_, _, _| FilterResult::Forward);
    }
}

/// The shell's look, for apps: those running through the Settings portal,
/// terminals by their colours, new ones also by their environment.
pub fn set_appearance(state: &mut State, a: crate::services::portal::Appearance) {
    // (XCURSOR_* are for Qt, X11, Electron…)
    state.cursor_env = vec![("XCURSOR_SIZE".into(), a.cursor_size.to_string())];
    if !a.cursor_theme.is_empty() {
        state.cursor_env.push(("XCURSOR_THEME".into(), a.cursor_theme.clone()));
    }
    terminals::set(state, a.terminals.then_some(a.colors.as_slice()));
    app_colors::set(state, a.apps, &a.colors, a.accent);
    app_colors::set_icons(state, &a.icon_theme);
    if let Some(p) = &state.portal {
        p.send(crate::services::portal::Cmd::Appearance(a.clone()));
    }
    state.appearance = a;
}

pub fn handle_msg(state: &mut State, who: Who, msg: In) {
    if !heeded(state, who, &msg) {
        return;
    }
    // Where the user is. (Moving the pointer over a tab isn't using it: that
    // can happen on the way to somewhere else.)
    if matches!(msg, In::Active | In::Button { pressed: true, .. } | In::Key { pressed: true, .. } | In::Touch { kind: TouchKind::Down, .. }) {
        state.use_viewer(who);
    }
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
            let scale_changed = (scale - state.viewer(who).scale).abs() > 1e-6;
            state.viewer_mut(who).scale = scale;
            if let Some(i) = who {
                return state.own_tab_output(i, (w, h), scale_changed);
            }
            let out = state.desk.output_scale();
            state.scale_x11_client();
            let (fw, fh) = full.unwrap_or((w, h));
            for (output, w, h) in [(&state.output, fw.max(w), fh.max(h)), (&state.desk_output, w, h)] {
                let size = ((w.max(1) as f64 * out).round() as i32, (h.max(1) as f64 * out).round() as i32);
                let mode = Mode { size: size.into(), refresh: 60_000 };
                output.change_current_state(Some(mode), None, Some(Scale::Fractional(out)), None);
                output.set_preferred(mode);
            }
            state.arrange_layers();
            state.place_screens();
            // Bounds are only a hint; clients pick them up on their next
            // configure, so no need to send one now.
            let bounds = state.desktop_bounds();
            for w in state.windows.iter().filter(|w| state.who_sees(w.id).is_none()) {
                if let WinKind::Toplevel(t) = &w.kind {
                    t.with_pending_state(|s| s.bounds = Some(bounds));
                }
            }
            if scale_changed {
                state.follow_x11_scale();
                state.tell_scale(None);
            }
        }
        In::Position { id, x, y } => {
            let origin = state.origin(who);
            state.move_window(id, origin + Point::from((x, y)));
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
            if let Some(location) = state.x11_drag_motion(Some(id), focus.as_ref(), p) {
                ptr.motion(state, None, &MotionEvent { location, serial, time });
                ptr.frame(state);
                return;
            }
            // (Its drag stays where it was let go.)
            if state.x11_holds_drop() {
                return;
            }
            state.drag_over_x11(Some(id), p);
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
            state.viewer(who).send(msg);
        }
        In::AppSignal { pid, kill } => {
            crate::session::procs::signal(state, pid, kill);
            let msg = crate::session::procs::list(state);
            state.viewer(who).send(msg);
        }
        In::TrayActivate { id, kind, x, y } => {
            let token = state.shell_clicked();
            tray(state, crate::services::tray::Cmd::Activate { id, kind, x, y, token })
        }
        In::TrayScroll { id, delta, horizontal } => tray(state, crate::services::tray::Cmd::Scroll { id, delta, horizontal }),
        In::TrayMenu { id } => tray(state, crate::services::tray::Cmd::Menu { id }),
        In::TrayMenuEvent { id, item } => {
            let token = state.shell_clicked();
            tray(state, crate::services::tray::Cmd::MenuEvent { id, item, token })
        }
        In::NotificationClosed { id, reason } => notification_closed(state, id, reason),
        In::NotificationAction { id, action } if id >= crate::services::portal::NOTIFY_BASE => {
            state.shell_clicked();
            if let Some(p) = &state.portal {
                p.send(crate::services::portal::Cmd::NotificationAction { id, action });
            }
        }
        In::NotificationAction { id, action } => {
            let token = state.shell_clicked();
            tray(state, crate::services::tray::Cmd::NotificationAction { id, action, token })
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
        // Two tabs of one browser see the same controllers: those of the tab
        // that's used count. Its page may have added them long ago, so
        // `Pad` adds what's missing.
        In::PadAdd { .. } | In::PadRemove { .. } | In::Pad { .. } if state.who_uses() != who => {}
        In::PadAdd { i } => {
            let name = format!("WebDE {}", state.session.id);
            let tx = state.to_page.clone();
            if let Err(e) = state.pads.add(i, &name, tx) {
                state.viewer(who).send(json!({"t": "pad_error", "i": i, "error": e}));
            }
        }
        In::PadRemove { i } => state.pads.remove(i),
        In::Pad { i, b, a } => {
            state.user_activity();
            if state.pads.missing(i) {
                handle_msg(state, who, In::PadAdd { i });
            }
            state.pads.update(i, &b, &a);
        }
        In::Appearance(v) => {
            let look = crate::services::portal::Appearance::from_page(&v);
            if look.apps.is_some() {
                state.viewer(who).send(json!({"t": "app_colors", "gtk_managed": app_colors::gtk_managed()}));
            }
            set_appearance(state, look);
        }
        In::FileChooserDone { id, paths, choices, filter } => {
            if let Some(p) = &state.portal {
                let uris: Option<Vec<String>> = paths.map(|p| p.iter().map(|p| crate::session::files::file_uri(p)).collect());
                p.send(crate::services::portal::Cmd::FileChooserDone { id, reply: json!({"uris": uris, "choices": choices, "filter": filter}) });
            }
        }
        In::AppShortcutsDone { id, shortcuts } => {
            if let Some(p) = &state.portal {
                p.send(crate::services::portal::Cmd::ShortcutsDone { id, reply: shortcuts });
            }
        }
        In::AccessDone { id, allow, choices } => {
            if let Some(p) = &state.portal {
                p.send(crate::services::portal::Cmd::AccessDone { id, reply: json!({"allow": allow, "choices": choices}) });
            }
        }
        In::CameraApps { forget } => {
            if let Some(p) = &state.portal {
                p.send(crate::services::portal::Cmd::CameraApps { forget });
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
        // Off the main loop: a folder can be on a disk that has to wake up, or
        // on a server that's gone, and a search takes a moment.
        In::FsList { req, path, hidden, names } => answer_later(state, who, "fs_list", req, move || match names {
            Some(names) => files::named(&path, &names),
            None => files::list_dir(&path, hidden),
        }),
        In::FsPlaces { req } => answer_later(state, who, "fs_places", req, || json!({"places": files::places()})),
        In::FsFind { req, path, query, hidden } => answer_later(state, who, "fs_find", req, move || files::find(&path, &query, hidden)),
        In::FsMkdir { req, path } => answer_later(state, who, "fs_mkdir", req, move || {
            let error = std::fs::create_dir(&path).err().map(|e| e.to_string());
            json!({"path": path, "error": error})
        }),
        In::Media { player, action, position } => {
            if let Some(m) = &state.media {
                m.send(crate::services::media::Cmd::Action { player, action, position });
            }
        }
        In::ReleaseButtons => release_buttons(state),
        In::Leave => {
            state.toplevel_drag_action(DndAction::empty());
            state.pointer.focus = None;
            if state.x11_holds_drop() {
                return;
            }
            state.drag_over_x11(None, Point::default());
            let location = state.x11_drag_motion(None, None, Point::default()).unwrap_or_default();
            let ptr = state.seat.get_pointer().unwrap();
            ptr.motion(state, None, &MotionEvent { location, serial, time });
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
                // (The user goes on before the last drop is through.)
                state.let_go_on_x11();
                state.pointer_clicked();
                state.layer_click(state.pointer.win);
            } else if state.pointer.buttons.is_empty() {
                state.toplevel_drag_drop();
                if state.hold_drop_on_x11(Held::Button(button)) {
                    return;
                }
            }
            let ptr = state.seat.get_pointer().unwrap();
            let st = if pressed { ButtonState::Pressed } else { ButtonState::Released };
            ptr.button(state, &ButtonEvent { serial, time, button, state: st });
            if state.pointer.buttons.is_empty() {
                state.x11_drag_let_go();
            }
            ptr.frame(state);
        }
        In::Axis { dx, dy, discrete } => {
            state.user_activity();
            let ptr = state.seat.get_pointer().unwrap();
            // X11 apps scroll by steps, which they make as big as the scale
            // asks for themselves; smithay would make each bigger again.
            let x11 = state.pointer.win.and_then(|id| state.win(id)).is_some_and(|w| w.x11().is_some());
            let steps = if x11 { state.x11_scale } else { 1.0 };
            let mut f = AxisFrame::new(time).source(if discrete { AxisSource::Wheel } else { AxisSource::Finger });
            for (axis, v) in [(Axis::Horizontal, dx / steps), (Axis::Vertical, dy / steps)] {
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
            if pressed {
                state.key_pressed(code);
            }
            let kb = state.seat.get_keyboard().unwrap();
            let st = if pressed { KeyState::Pressed } else { KeyState::Released };
            // xkb keycodes are evdev codes + 8.
            kb.input::<(), _>(state, Keycode::new(code + 8), st, serial, time, |_, _, _| FilterResult::Forward);
        }
        In::SendKeys { id, codes } => {
            state.user_activity();
            send_keys(state, id, &codes);
        }
        In::Focus { id } => {
            state.viewer_mut(who).focused = id;
            // (While the user is in another tab, it waits for them to come
            // back: an app opening a window mustn't take the keyboard from a
            // game over there.)
            if state.who_uses() == who {
                set_focus(state, id);
            }
        }
        In::Active => {}
        In::AssistantMay { n, allow } => assistant::answered(state, n, allow),
        In::AssistantGo { go } => assistant::go(state, go),
        In::OwnTabEnd { id } => state.own_tab_end(id),
        In::ImePreedit { text, cursor, replaces, n } => {
            state.ime_edit(n);
            state.ime_preedit(text, cursor, replaces);
        }
        In::ImeCommit { text, replaces, n } => {
            state.ime_edit(n);
            state.ime_commit(text, replaces);
        }
        In::Text { text, n } => {
            state.ime_edit(n);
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
                    // (As with a button: the user goes on.)
                    state.let_go_on_x11();
                    let Some(w) = state.win(id) else { return };
                    let focus = surface_at(w.surface(), x, y);
                    t.down(state, focus, &touch::DownEvent { slot, location, serial, time });
                }
                // The point stays with the surface it went down on, but for
                // a drag, which is over whatever is under it.
                TouchKind::Motion => {
                    if state.x11_holds_drop() {
                        return;
                    }
                    let focus = state.app_drag.is_some().then(|| state.win(id).and_then(|w| surface_at(w.surface(), x, y))).flatten();
                    let over = state.win(id).map(|w| w.id);
                    // (Another finger's moves are none of the drag's.)
                    if !state.drags_with(slot) {
                        return;
                    }
                    let to_source = state.x11_drag_motion(over, focus.as_ref(), location);
                    if let Some(location) = to_source {
                        let ptr = state.seat.get_pointer().unwrap();
                        ptr.motion(state, None, &MotionEvent { location, serial, time });
                        ptr.frame(state);
                    }
                    state.drag_over_x11(over, location);
                    t.motion(state, focus, &touch::MotionEvent { slot, location: to_source.unwrap_or(location), time })
                }
                TouchKind::Up => {
                    state.toplevel_drag_drop();
                    let drags = state.drags_with(slot);
                    if drags && state.hold_drop_on_x11(Held::Finger(slot)) {
                        return;
                    }
                    t.up(state, &touch::UpEvent { slot, serial, time });
                    if drags {
                        state.x11_drag_let_go();
                    }
                }
                TouchKind::Cancel => return cancel_touches(state),
            }
            t.frame(state);
        }
        In::Configure { id, w, h, maximized, fullscreen, tiled } => {
            if fullscreen {
                tracing::debug!("window {id}: asked to be full screen at {w}x{h} (scale {})", state.viewer(who).scale);
            }
            if let Some(win) = state.win(id)
                && let WinKind::X11(x) = &win.kind {
                let _ = x.set_maximized(maximized && !fullscreen);
                let _ = x.set_fullscreen(fullscreen);
                let _ = x.configure(Rectangle::new(win.pos, (w.max(1), h.max(1)).into()));
                if !fullscreen {
                    state.release_x11_scale();
                }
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
                if let WinKind::Popup { surface, .. } = &w.kind
                    && state.who_sees(w.id) == who {
                    surface.send_popup_done();
                }
            }
        }
        In::Shown(shown) => state.slow.shown(shown),
        In::Start(start) => tracing::debug!("{start}"),
        In::Pong { n } => state.viewer_mut(who).net.on_pong(n, std::time::Instant::now()),
        In::Ack { id, seq, held } => {
            let held = std::time::Duration::from_secs_f64((held / 1000.0).clamp(0.0, 10.0));
            let on_the_way = state.on_the_way(who);
            let net = match who.and_then(|i| state.own_tabs.get_mut(i)) {
                Some(t) => &mut t.view.net,
                None => &mut state.desk.net,
            };
            if let Some(w) = state.windows.iter_mut().find(|w| w.id == id) {
                w.stream.ack(seq, held, Some((net, on_the_way)));
            }
            release_window(state, id);
            state.queue_pump();
        }
        In::Visible { on } => {
            if on != state.viewer(who).visible {
                tracing::debug!("{} {}", if who.is_some() { "a window's own tab" } else { "session" }, if on { "visible" } else { "hidden" });
                state.viewer_mut(who).visible = on;
                // The page kept the windows as they were last sent (and the
                // video decoders their state), so only what changed since
                // needs sending.
                if on {
                    for id in state.seen_by(who) {
                        state.win_mut(id).unwrap().dirty = true;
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
            tracing::info!("browser decodes: h264 {}, hevc {}, webp {}, shapes {}, parts {}", caps.h264, caps.hevc, caps.webp, caps.shape, caps.parts);
            state.viewer_mut(who).net.caps = caps;
        }
        In::Stream { games, prefs } => {
            tracing::info!("streaming settings: {prefs:?}, {games:?}");
            let net = &mut state.viewer_mut(who).net;
            // A game that holds still is sent again at its new size.
            let again = games.resolution != net.games.resolution;
            net.prefs = prefs;
            net.games = games;
            if again {
                for id in state.seen_by(who) {
                    state.win_mut(id).unwrap().dirty = true;
                }
                state.queue_pump();
            }
            sound_format(state);
        }
        In::Spawn { cmd } => {
            let token = state.activation_token();
            spawn_app(state, &cmd, Some(token));
        }
        In::SetClipboard { text, html } => state.set_clipboard_text(text, html),
        In::PasteBegin { files } => state.paste_begin(files),
        In::PasteEnd => state.paste_end(),
        In::Audio { on, opus } => {
            let conn = state.viewer(who).web.as_ref().map(|(c, _)| *c);
            // (A page that stops doesn't stop another's.)
            if !on && state.audio_to != conn {
                return;
            }
            state.audio_to = conn.filter(|_| on);
            state.audio_opus = opus;
            route_sound(state);
        }
        In::MicOff => {
            if !shared_mic(state)
                && let Some(a) = state.audio.as_mut() {
                a.mic_stop();
            }
        }
        // (Only the desktop's page has the controls.)
        In::Camera { on } => {
            let conn = state.desk.web.as_ref().map(|(c, _)| *c);
            if who.is_none() {
                camera::offer(state, conn.filter(|_| on));
            }
        }
        In::ScreenShare { id, w, h, screen } => {
            if who.is_none() {
                screens::shared(state, id, w.zip(h), screen);
            }
        }
        In::ScreenStop { id } => {
            if who.is_none() {
                screens::stop(state, id);
            }
        }
        In::Volume(set) => {
            if let Some(m) = &state.mixer {
                m.send(crate::sound::mixer::Cmd::Set(set));
            }
        }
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

/// The page says whether a window can be seen. Hidden toplevels are also
/// told they're suspended (xdg-shell 6), so apps can stop animating.
pub fn set_hidden(state: &mut State, id: u32, on: bool) {
    let Some(w) = state.win_mut(id) else { return };
    if w.hidden == on {
        return;
    }
    w.hidden = on;
    if on {
        w.stream.log.hidden(std::time::Instant::now());
    } else {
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
    if let Some(d) = state.shared.as_ref().filter(|d| d.plays()) {
        d.play(msg);
    } else if let Some(who) = state.audio_to.and_then(|c| state.who(c)) {
        state.viewer(who).send_binary(msg);
    }
}

/// How sound goes to this browser: Opus at the bitrate its settings ask
/// for, if it decodes Opus; PCM otherwise.
pub fn sound_format(state: &mut State) {
    let kbps = if let Some(d) = state.shared.as_ref().filter(|d| d.plays()) {
        d.opus_kbps()
    } else if state.audio_opus {
        let who = state.audio_to.and_then(|c| state.who(c)).unwrap_or_default();
        state.viewer(who).net.prefs.sound.opus_kbps()
    } else {
        None
    };
    if let Some(a) = &state.audio {
        a.set_opus(kbps);
    }
}

/// The page that played the sound is gone, with its microphone.
fn stop_sound(state: &mut State) {
    state.audio_to = None;
    // Uncompressed until the next one says it decodes Opus.
    state.audio_opus = false;
    if !shared_mic(state)
        && let Some(a) = state.audio.as_mut() {
        a.mic_stop();
    }
    route_sound(state);
}

/// Whether the microphone is a shared device's.
fn shared_mic(state: &State) -> bool {
    state.shared.as_ref().is_some_and(|d| d.speaks())
}

/// Capture the sound while something plays it (a shared device before the
/// page), in the form that one wants.
pub fn route_sound(state: &mut State) {
    sound_format(state);
    let wanted = state.audio_to.is_some() || state.shared.as_ref().is_some_and(|d| d.plays());
    if let Some(a) = state.audio.as_mut() {
        if wanted { a.start_capture() } else { a.stop_capture() }
    }
}
