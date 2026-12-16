//! X11 apps via Xwayland.
//!
//! Xwayland is started at launch; apps spawned from WebDE get its DISPLAY.
//! If it dies, it's started again on the same display (X11 apps that were
//! open are gone, but new ones work).
//! The X11 window manager (smithay's `X11Wm`) reports X windows to us; once
//! a window has a wl_surface it becomes an ordinary WebDE window.
//!
//! The awkward part is coordinates. X11 apps know their absolute position
//! and place their menus/tooltips (override-redirect windows) themselves in
//! desktop coordinates. So the browser reports every window position here
//! (see `browser.rs`), we tell the X server, and override-redirect windows
//! are shown by the browser at whatever position the app chose.

use std::process::Stdio;

use serde_json::json;
use smithay::input::Seat;
use smithay::reexports::wayland_protocols::xwayland::keyboard_grab::zv1::server::{
    zwp_xwayland_keyboard_grab_manager_v1::ZwpXwaylandKeyboardGrabManagerV1,
    zwp_xwayland_keyboard_grab_v1::{self, ZwpXwaylandKeyboardGrabV1},
};
use smithay::reexports::wayland_server::backend::ClientId;
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::reexports::wayland_server::{
    Client, DataInit, Dispatch, DisplayHandle, Resource, delegate_dispatch, delegate_global_dispatch,
};
use smithay::reexports::calloop::timer::{TimeoutAction, Timer};
use smithay::utils::{IsAlive, Logical, Rectangle, SERIAL_COUNTER};
use smithay::wayland::compositor::get_parent;
use smithay::wayland::seat::WaylandFocus;
use smithay::wayland::selection::SelectionTarget;
use smithay::wayland::xwayland_keyboard_grab::{
    XWaylandKeyboardGrab, XWaylandKeyboardGrabHandler, XWaylandKeyboardGrabState,
};
use smithay::wayland::xwayland_shell::{XWaylandShellHandler, XWaylandShellState};
use smithay::xwayland::xwm::{Reorder, ResizeEdge, WmWindowProperty, X11Window, XwmId};
use smithay::xwayland::{X11Surface, X11Wm, XWayland, XWaylandEvent, XwmHandler};
use smithay::delegate_xwayland_shell;

use crate::wayland::focus::KbFocus;
use crate::session::state::{State, WinKind};

/// An X11 app still running this long after its last window was closed,
/// with no windows left, is ended.
const CLOSE_GRACE: std::time::Duration = std::time::Duration::from_secs(3);

/// Start Xwayland. It becomes usable (DISPLAY set for new apps) once it
/// reports ready; failing to start (e.g. no `Xwayland` binary) is not fatal.
pub fn start(state: &mut State) {
    start_on(state, None);
}

/// Start Xwayland on `display` (any free one if None).
fn start_on(state: &mut State, display: Option<u32>) {
    let (handle, dh) = (state.loop_handle.clone(), state.dh.clone());
    // The last one's source holds the display's lock: let it go first.
    if let Some(old) = state.xwayland_source.take() {
        handle.remove(old);
    }
    let spawned = XWayland::spawn(
        &dh,
        display,
        std::iter::empty::<(String, String)>(),
        true,
        Stdio::null(),
        Stdio::inherit(),
        |_| (),
    );
    let (xwayland, client) = match spawned {
        Ok(x) => x,
        Err(e) => {
            tracing::warn!("couldn't start Xwayland ({e}); X11 apps won't work");
            return;
        }
    };
    let inserted = handle.insert_source(xwayland, move |event, _, state| match event {
        XWaylandEvent::Ready { x11_socket, display_number } => {
            match X11Wm::start_wm(state.loop_handle.clone(), x11_socket, client.clone()) {
                Ok(mut wm) => {
                    let (px, w, h) = default_cursor();
                    let _ = wm.set_cursor(&px, (w, h).into(), (1, 1).into());
                    state.xwm = Some(wm);
                    state.tell_x11_work_area();
                    state.xdisplay = Some(display_number);
                    state.report_session();
                    // Services the bus starts from now on can use X too.
                    if let Some(bus) = &state.bus {
                        bus.update_env(&[("DISPLAY", format!(":{display_number}"))]);
                    }
                    tracing::info!("Xwayland ready: DISPLAY=:{display_number}");
                }
                Err(e) => tracing::warn!("X11 window manager failed to start: {e}"),
            }
        }
        XWaylandEvent::Error => tracing::warn!("Xwayland exited during startup; X11 apps won't work"),
    });
    match inserted {
        Ok(token) => state.xwayland_source = Some(token),
        Err(e) => tracing::warn!("couldn't watch Xwayland: {e}"),
    }
}

impl State {
    pub fn win_for_x11(&self, x: &X11Surface) -> Option<u32> {
        self.windows.iter().find(|w| w.x11().is_some_and(|y| same(x, y))).map(|w| w.id)
    }
}

/// Whether two handles refer to the same X window. (`X11Surface`'s `==` is
/// false once the window is dead, which is exactly when we need to find it
/// for cleanup.)
fn same(a: &X11Surface, b: &X11Surface) -> bool {
    a.xwm_id() == b.xwm_id() && a.window_id() == b.window_id()
}

/// Turn an X11 window into a WebDE window once it has a wl_surface.
pub fn adopt(state: &mut State, x: &X11Surface) {
    if !x.alive() {
        return;
    }
    let Some(wl) = x.wl_surface() else { return };
    if state.windows.iter().any(|w| w.wl == wl) {
        return;
    }
    // A window hidden and shown again gets a new surface. If the app did
    // both at once, X11 told us before the first surface even came: the
    // window opened on that one, which is gone, and stayed empty.
    if let Some(id) = state.win_for_x11(x) {
        tracing::debug!("window {id}: X11 window {} has a new surface", x.window_id());
        state.remove_window_by_id(id);
    }
    let or = x.is_override_redirect();
    let id = state.add_window(WinKind::X11(x.clone()), wl.clone());
    let w = state.win_mut(id).unwrap();
    // `is_decorated` means "draws its own decorations" (Motif hints).
    w.ssd = !or && !x.is_decorated();
    w.pos = x.geometry().loc;
    state.update_surface_scale(&wl);
    state.refresh_mapped(id);
    state.give_x11_grab();
}

/// Commit on an unknown surface: maybe it belongs to an X11 window.
pub fn adopt_for_surface(state: &mut State, surface: &WlSurface) {
    let mut root = surface.clone();
    while let Some(p) = get_parent(&root) {
        root = p;
    }
    if let Some(x) = state.x11_windows.iter().find(|x| x.wl_surface().as_ref() == Some(&root)).cloned() {
        adopt(state, &x);
    }
}

/// Tell an X11 window that it's minimized, or not any more. Apps that asked
/// wait for this: a Wine game ignores everything else until it's told, the
/// keyboard focus too. (It stays mapped, so its picture can still be shown.)
pub fn set_minimized(x: &X11Surface, on: bool) {
    if !x.is_override_redirect() && x.is_minimized() != on {
        let _ = x.set_suspended(on);
        let _ = x.set_mapped(true);
    }
}

fn edges_to_bits(edge: ResizeEdge) -> u32 {
    // xdg_toplevel resize edge bits: top=1 bottom=2 left=4 right=8
    match edge {
        ResizeEdge::Top => 1,
        ResizeEdge::Bottom => 2,
        ResizeEdge::Left => 4,
        ResizeEdge::TopLeft => 5,
        ResizeEdge::BottomLeft => 6,
        ResizeEdge::Right => 8,
        ResizeEdge::TopRight => 9,
        ResizeEdge::BottomRight => 10,
    }
}

// ------------------------------------------------------------ keyboard grabs
//
// Menus and launchers (rofi, dmenu) that place themselves never get the
// keyboard from the page; they take it with an X11 grab. Between X11
// windows the X server sees to that, but while a Wayland window has the
// keyboard no key reaches it: then the grab gives it to the window that
// asked, until it lets go or the user goes to another window.
//
// Smithay's own grab isn't used: it refuses every change of focus, so a
// game could keep the keyboard from the rest of the desktop. Ordinary
// windows get nothing from a grab for the same reason: they have the
// keyboard when they're in front.

pub struct Grab {
    grab: ZwpXwaylandKeyboardGrabV1,
    surface: WlSurface,
    /// It has the keyboard, and what had it before.
    given: Option<Option<KbFocus>>,
}

impl State {
    /// Give the keyboard to the window that grabbed it, once it's known
    /// what window that is.
    fn give_x11_grab(&mut self) {
        let Some(g) = self.x11_grab.as_ref().filter(|g| g.given.is_none()) else { return };
        let surface = g.surface.clone();
        let Some(x) = self.x11_windows.iter().find(|x| x.wl_surface().as_ref() == Some(&surface)) else { return };
        let kb = self.seat.get_keyboard().unwrap();
        let before = kb.current_focus();
        let has = before.as_ref().and_then(|f| f.wl_surface()).is_some_and(|s| s.id().same_client_as(&surface.id()));
        if has || !x.is_override_redirect() {
            self.x11_grab = None;
            return;
        }
        self.x11_grab.as_mut().unwrap().given = Some(before);
        // (Not as an X11 window: that would also change which window X
        // thinks is active.)
        kb.set_focus(self, Some(KbFocus::Wayland(surface)), SERIAL_COUNTER.next_serial());
    }
}

impl XWaylandKeyboardGrabHandler for State {
    fn grab(&mut self, surface: WlSurface, _seat: Seat<State>, grab: XWaylandKeyboardGrab<State>) {
        self.x11_grab = Some(Grab { grab: grab.grab().clone(), surface, given: None });
        self.give_x11_grab();
    }

    fn keyboard_focus_for_xsurface(&self, surface: &WlSurface) -> Option<KbFocus> {
        Some(KbFocus::Wayland(surface.clone()))
    }
}

impl Dispatch<ZwpXwaylandKeyboardGrabV1, ()> for State {
    fn request(
        _: &mut State,
        _: &Client,
        _: &ZwpXwaylandKeyboardGrabV1,
        _: zwp_xwayland_keyboard_grab_v1::Request,
        _: &(),
        _: &DisplayHandle,
        _: &mut DataInit<'_, State>,
    ) {
        // Only `destroy`: see below.
    }

    fn destroyed(state: &mut State, _: ClientId, grab: &ZwpXwaylandKeyboardGrabV1, _: &()) {
        let Some(g) = state.x11_grab.take_if(|g| g.grab == *grab) else { return };
        let Some(before) = g.given else { return };
        let kb = state.seat.get_keyboard().unwrap();
        if kb.current_focus() == Some(KbFocus::Wayland(g.surface)) {
            kb.set_focus(state, before.filter(|f| f.alive()), SERIAL_COUNTER.next_serial());
        }
    }
}

delegate_global_dispatch!(State: [ZwpXwaylandKeyboardGrabManagerV1: ()] => XWaylandKeyboardGrabState);
delegate_dispatch!(State: [ZwpXwaylandKeyboardGrabManagerV1: ()] => XWaylandKeyboardGrabState);

impl XwmHandler for State {
    fn xwm_state(&mut self, _xwm: XwmId) -> &mut X11Wm {
        self.xwm.as_mut().expect("X11 event without a window manager")
    }

    fn new_window(&mut self, _xwm: XwmId, window: X11Surface) {
        self.x11_windows.push(window);
    }

    fn new_override_redirect_window(&mut self, _xwm: XwmId, window: X11Surface) {
        self.x11_windows.push(window);
    }


    fn map_window_request(&mut self, _xwm: XwmId, window: X11Surface) {
        // Allow it, at the geometry it asked for; the browser will tell us
        // where it actually put it.
        let _ = window.set_mapped(true);
        let _ = window.configure(window.geometry());
        adopt(self, &window);
    }

    fn map_window_notify(&mut self, _xwm: XwmId, window: X11Surface) {
        adopt(self, &window);
    }

    fn mapped_override_redirect_window(&mut self, _xwm: XwmId, window: X11Surface) {
        tracing::debug!("X11 override-redirect window {} mapped", window.window_id());
        adopt(self, &window);
    }

    fn unmapped_window(&mut self, _xwm: XwmId, window: X11Surface) {
        // X apps unmap and re-map windows (menus especially) all the time;
        // keep tracking the X window, drop the WebDE window.
        if let Some(id) = self.win_for_x11(&window) {
            self.remove_window_by_id(id);
        }
        if !window.is_override_redirect() {
            let _ = window.set_mapped(false);
        }
    }

    fn destroyed_window(&mut self, _xwm: XwmId, window: X11Surface) {
        if let Some(id) = self.win_for_x11(&window) {
            self.remove_window_by_id(id);
        }
        self.x11_windows.retain(|x| !same(x, &window));
    }

    fn configure_request(
        &mut self,
        _xwm: XwmId,
        window: X11Surface,
        x: Option<i32>,
        y: Option<i32>,
        w: Option<u32>,
        h: Option<u32>,
        _reorder: Option<Reorder>,
    ) {
        // Grant size and position requests; if the window is on screen,
        // move it in the browser too. A maximized window stays where the
        // browser put it: apps (e.g. Steam) ask to move back to a saved
        // position, and if X believed that while the browser shows the window
        // at 0,0, every menu the app places would be off by the difference.
        let mut g = window.geometry();
        if window.is_maximized() || window.is_fullscreen() {
            let _ = window.configure(g); // ICCCM: always answer with a ConfigureNotify
            return;
        }
        if let Some(x) = x {
            g.loc.x = x;
        }
        if let Some(y) = y {
            g.loc.y = y;
        }
        if let Some(w) = w {
            g.size.w = w as i32;
        }
        if let Some(h) = h {
            g.size.h = h as i32;
        }
        let _ = window.configure(g);
        if (x.is_some() || y.is_some())
            && let Some(id) = self.win_for_x11(&window) {
            self.win_mut(id).unwrap().pos = g.loc;
            self.send_json(json!({"t": "set_position", "id": id, "x": g.loc.x, "y": g.loc.y}));
        }
    }

    fn configure_notify(&mut self, _xwm: XwmId, window: X11Surface, g: Rectangle<i32, Logical>, _above: Option<X11Window>) {
        // Override-redirect windows move themselves.
        if window.is_override_redirect()
            && let Some(id) = self.win_for_x11(&window) {
            self.send_json(json!({"t": "override_moved", "id": id, "x": g.loc.x, "y": g.loc.y}));
        }
    }

    fn property_notify(&mut self, _xwm: XwmId, window: X11Surface, property: WmWindowProperty) {
        let Some(id) = self.win_for_x11(&window) else { return };
        match property {
            WmWindowProperty::Title | WmWindowProperty::Class => {
                self.send_json(json!({"t": "title", "id": id, "title": window.title(), "app_id": window.class()}));
                self.refresh_icon(id);
            }
            WmWindowProperty::MotifHints if !window.is_override_redirect() => {
                let wl = self.win(id).unwrap().wl.clone();
                self.set_ssd(&wl, !window.is_decorated());
            }
            _ => {}
        }
    }

    fn maximize_request(&mut self, _xwm: XwmId, window: X11Surface) {
        self.x11_state_request(&window, "maximize_request", true);
    }

    fn unmaximize_request(&mut self, _xwm: XwmId, window: X11Surface) {
        self.x11_state_request(&window, "maximize_request", false);
    }

    fn fullscreen_request(&mut self, _xwm: XwmId, window: X11Surface) {
        self.x11_state_request(&window, "fullscreen_request", true);
    }

    fn unfullscreen_request(&mut self, _xwm: XwmId, window: X11Surface) {
        self.x11_state_request(&window, "fullscreen_request", false);
    }

    fn minimize_request(&mut self, _xwm: XwmId, window: X11Surface) {
        // The page always goes along with it.
        set_minimized(&window, true);
        self.x11_state_request(&window, "minimize_request", true);
    }

    fn resize_request(&mut self, _xwm: XwmId, window: X11Surface, _button: u32, edge: ResizeEdge) {
        if let Some(id) = self.win_for_x11(&window) {
            self.send_json(json!({"t": "resize_request", "id": id, "edges": edges_to_bits(edge)}));
        }
    }

    fn move_request(&mut self, _xwm: XwmId, window: X11Surface, _button: u32) {
        if let Some(id) = self.win_for_x11(&window) {
            self.send_json(json!({"t": "move_request", "id": id}));
        }
    }

    // ---- clipboard (see clipboard.rs) ----

    fn allow_selection_access(&mut self, _xwm: XwmId, _selection: SelectionTarget) -> bool {
        true
    }

    fn send_selection(&mut self, _xwm: XwmId, selection: SelectionTarget, mime_type: String, fd: std::os::fd::OwnedFd) {
        self.x11_send_selection(selection, mime_type, fd);
    }

    fn new_selection(&mut self, _xwm: XwmId, selection: SelectionTarget, mime_types: Vec<String>) {
        self.x11_new_selection(selection, mime_types);
    }

    fn cleared_selection(&mut self, _xwm: XwmId, selection: SelectionTarget) {
        self.x11_cleared_selection(selection);
    }

    fn disconnected(&mut self, _xwm: XwmId) {
        let ids: Vec<u32> = self.windows.iter().filter(|w| w.x11().is_some()).map(|w| w.id).collect();
        for id in ids {
            self.remove_window_by_id(id);
        }
        self.x11_windows.clear();
        self.xwm = None;
        let number = self.xdisplay.take();
        if !self.xwayland_restarts.allow() {
            tracing::error!("Xwayland keeps stopping; not restarting it (X11 apps won't work until the session restarts)");
            self.error_to_page("X11 apps keep stopping (Xwayland quit several times), so they're off until this session restarts.".into());
            return;
        }
        tracing::warn!("Xwayland stopped; restarting it on display {number:?}");
        self.error_to_page("X11 apps stopped (Xwayland quit unexpectedly). It was restarted: open them again.".into());
        let timer = Timer::from_duration(crate::session::restart::RESTART_DELAY);
        let _ = self.loop_handle.insert_source(timer, move |_, _, state| {
            start_on(state, number);
            TimeoutAction::Drop
        });
    }
}

impl State {
    fn x11_state_request(&mut self, window: &X11Surface, kind: &str, on: bool) {
        if let Some(id) = self.win_for_x11(window) {
            let w = self.win_mut(id).unwrap();
            if w.mapped {
                self.send_json(json!({"t": kind, "id": id, "on": on}));
            } else if kind == "fullscreen_request" {
                w.want_fullscreen = on;
            } else if kind == "maximize_request" {
                w.want_maximized = on;
            }
        }
    }
}

impl XWaylandShellHandler for State {
    fn xwayland_shell_state(&mut self) -> &mut XWaylandShellState {
        &mut self.xwayland_shell_state
    }

    fn surface_associated(&mut self, _xwm: XwmId, _wl_surface: WlSurface, window: X11Surface) {
        // The association takes effect on the surface's next commit; try
        // once the current dispatch is done (commits also retry).
        self.loop_handle.insert_idle(move |state| adopt(state, &window));
    }
}

delegate_xwayland_shell!(State);

/// A plain arrow cursor for X11 windows that don't set their own (X's
/// default is an ugly "X"). Returns premultiplied BGRA pixels, width, height.
fn default_cursor() -> (Vec<u8>, u16, u16) {
    const W: i32 = 12;
    const H: i32 = 19;
    // Classic pointer outline.
    let poly = [(0.0, 0.0), (0.0, 16.0), (4.0, 12.5), (7.0, 18.5), (9.0, 17.5), (6.5, 11.5), (11.5, 11.5)];
    let inside = |x: f64, y: f64| {
        let mut c = false;
        let mut j = poly.len() - 1;
        for i in 0..poly.len() {
            let (xi, yi) = poly[i];
            let (xj, yj) = poly[j];
            if (yi > y) != (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi {
                c = !c;
            }
            j = i;
        }
        c
    };
    let mut px = vec![0u8; (W * H * 4) as usize];
    for y in 0..H {
        for x in 0..W {
            let (cx, cy) = (x as f64 + 0.5, y as f64 + 0.5);
            if !inside(cx, cy) {
                continue;
            }
            // Pixels near the edge are white (the outline), the rest black.
            let edge = [(-1.0, 0.0), (1.0, 0.0), (0.0, -1.0), (0.0, 1.0)].iter().any(|(dx, dy)| !inside(cx + dx, cy + dy));
            let v = if edge { 255 } else { 0 };
            let i = ((y * W + x) * 4) as usize;
            px[i..i + 4].copy_from_slice(&[v, v, v, 255]);
        }
    }
    (px, W as u16, H as u16)
}

/// Close an X11 window at the user's request.
///
/// Apps that support `WM_DELETE_WINDOW` are asked to close; for the rest,
/// smithay destroys the window. Some of those (e.g. glxgears) then hang
/// instead of exiting, so like other X window managers we end such a client
/// if, a few seconds later, it is still running but has no X windows left.
/// Apps that merely hide (e.g. to a tray) keep their windows and are left
/// alone.
pub fn close(state: &mut State, x: &X11Surface) {
    let pid = x.get_client_pid();
    tracing::debug!("closing X11 window {} (client {pid:?})", x.window_id());
    let pid = pid.ok().filter(|&p| p != 0 && p != std::process::id());
    let _ = x.close();
    let Some(pid) = pid else { return };
    let timer = Timer::from_duration(CLOSE_GRACE);
    let _ = state.loop_handle.insert_source(timer, move |_, _, state| {
        let has_windows = state.x11_windows.iter().any(|w| w.get_client_pid().ok() == Some(pid));
        // SAFETY: plain syscalls; signal 0 only checks that the process exists.
        let alive = unsafe { libc::kill(pid as libc::pid_t, 0) } == 0;
        if alive && !has_windows {
            tracing::info!("X11 client {pid} kept running without windows after close; terminating it");
            unsafe { libc::kill(pid as libc::pid_t, libc::SIGTERM) };
        }
        TimeoutAction::Drop
    });
}
