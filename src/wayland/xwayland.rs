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
//!
//! X11 has no notion of a screen's scale. So that its apps look sharp, X
//! counts in the screen's real pixels (smithay converts, by the scale we give
//! Xwayland's connection), and the apps are told the scale in the ways they
//! look for: see `tell_x11_scale`.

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
use smithay::wayland::compositor::{get_parent, with_states};
use smithay::wayland::seat::WaylandFocus;
use smithay::wayland::selection::SelectionTarget;
use smithay::wayland::xwayland_keyboard_grab::{
    XWaylandKeyboardGrab, XWaylandKeyboardGrabHandler, XWaylandKeyboardGrabState,
};
use smithay::wayland::xwayland_shell::{XWaylandShellHandler, XWaylandShellState};
use smithay::xwayland::xwm::{Reorder, ResizeEdge, WmWindowProperty, X11Window, XwmId, settings::Value};
use smithay::xwayland::{X11Surface, X11Wm, XWayland, XWaylandClientData, XWaylandEvent, XwmHandler};
use smithay::delegate_xwayland_shell;

use crate::picture::surfaces::logical_size;
use crate::wayland::focus::KbFocus;
use crate::session::state::{State, WinKind};

/// An X11 app still running this long after its last window was closed,
/// with no windows left, is ended.
const CLOSE_GRACE: std::time::Duration = std::time::Duration::from_secs(3);

/// For this long after the screen's scale changed, X11 apps don't get to
/// resize their windows: GTK answers the news by asking for the size it had
/// in its old pixels, which is another size now. (Longer than an app takes to
/// hear of it; short enough that nothing else is refused.)
const SCALE_SETTLES: std::time::Duration = std::time::Duration::from_secs(1);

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
        // (It gets nothing else of our environment.)
        crate::drivers::vars(),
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
    state.x11_client = Some(client.clone());
    state.x11_told = 1.0;
    state.scale_x11_client();
    let inserted = handle.insert_source(xwayland, move |event, _, state| match event {
        XWaylandEvent::Ready { x11_socket, display_number } => {
            match X11Wm::start_wm(state.loop_handle.clone(), x11_socket, client.clone()) {
                Ok(mut wm) => {
                    let (px, w, h) = default_cursor();
                    let _ = wm.set_cursor(&px, (w, h).into(), (1, 1).into());
                    state.xwm = Some(wm);
                    state.tell_x11_scale();
                    state.tell_x11_work_area();
                    state.xdisplay = Some(display_number);
                    crate::wayland::xdnd::start(state, display_number);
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

// --------------------------------------------------------------------- scale

/// An X11 app's letters at 1×, in dots per inch: X's own default.
const DPI: f64 = 96.0;

impl State {
    /// The scale X11 should be at: what Wayland apps are told too (Settings →
    /// Streaming → Resolution included).
    fn x11_scale_wanted(&self) -> f64 {
        if self.config.session.sharp_x11 { self.desk.output_scale() } else { 1.0 }
    }

    /// Whether X has to keep the scale it's at, and with it its screen's size
    /// in pixels: games don't follow a new one, and would go on drawing at the
    /// old size, in a corner of a black screen. (Scaled, their picture fills
    /// it.) That's any window that's full screen; and Wine's even when they
    /// aren't, as Proton never hears of a new size and would go full screen
    /// at the old one.
    fn x11_holds_scale(&self) -> bool {
        self.x11_windows.iter().any(|x| x.alive() && (x.is_fullscreen() || is_wine(&x.class())))
    }

    /// Have smithay convert everything between us and X. It has to know
    /// before Xwayland hears of the screen's new size.
    pub fn scale_x11_client(&mut self) {
        let wanted = self.x11_scale_wanted();
        if wanted != self.x11_scale {
            if self.x11_holds_scale() {
                tracing::debug!("X11 apps stay at {} (not {wanted}): a game or a Wine app is open", self.x11_scale);
            } else {
                self.x11_scale = wanted;
            }
        }
        if let Some(data) = self.x11_client.as_ref().and_then(|c| c.get_data::<XWaylandClientData>()) {
            data.compositor_state.set_client_scale(self.x11_scale);
        }
    }

    /// What kept X at an old scale may be gone: go to the screen's.
    pub fn release_x11_scale(&mut self) {
        if self.x11_scale == self.x11_scale_wanted() || self.x11_holds_scale() {
            return;
        }
        self.scale_x11_client();
        // Nothing about the screen changed, but its size is another for X.
        let tabs = self.own_tabs.iter().filter_map(|t| t.screen.as_ref()).map(|(o, _)| o);
        for output in [&self.output, &self.desk_output].into_iter().chain(tabs) {
            output.change_current_state(output.current_mode(), None, None, None);
        }
        self.follow_x11_scale();
    }

    /// The screen's scale changed: tell the apps, and give the open windows
    /// the same place and size in the new pixels.
    pub fn follow_x11_scale(&mut self) {
        if !self.tell_x11_scale() {
            return;
        }
        self.x11_scaled = Some(std::time::Instant::now());
        self.tell_x11_work_area();
        for x in self.windows.iter().filter_map(|w| w.x11()).filter(|x| !x.is_override_redirect()) {
            let _ = x.configure(x.geometry());
        }
    }

    /// Tell X11 apps the scale, each kind in the way it looks for. Until it
    /// first differs from 1 there's nothing to tell: they go by whatever the
    /// user has set up, as ever.
    /// Whether there was something new to tell.
    fn tell_x11_scale(&mut self) -> bool {
        let scale = self.x11_scale;
        let Some(xwm) = self.xwm.as_mut().filter(|_| scale != self.x11_told) else { return false };
        self.x11_told = scale;
        let (whole, dpi) = gtk_scale(scale);
        // GTK, and Chromium and Electron through it; they follow changes.
        let settings = [
            ("Gdk/WindowScalingFactor", whole),
            ("Gdk/UnscaledDPI", dpi * 1024 / whole),
            ("Xft/DPI", dpi * 1024),
        ];
        if let Err(e) = xwm.set_xsettings(settings.into_iter().map(|(name, value)| (name.to_string(), Value::Integer(value)))) {
            tracing::warn!("couldn't tell X11 apps the screen's scale: {e}");
        }
        // Qt and others, mostly as they start.
        match xwm.resources().map(|old| with_dpi(&old, dpi)) {
            Ok(resources) => drop(xwm.set_resources(&resources)),
            Err(e) => tracing::warn!("couldn't read the X resources ({e}); some X11 apps won't know the screen's scale"),
        }
        tracing::debug!("X11 apps draw at {scale}");
        true
    }
}

/// How long Xwayland gets to show a new screen to X11 apps, and how often
/// it's looked at: it hears of one over Wayland, in a few milliseconds.
const SCREEN_WAIT: std::time::Duration = std::time::Duration::from_secs(2);
const SCREEN_LOOK_EVERY: std::time::Duration = std::time::Duration::from_millis(20);

/// Make the screen of that name X11's primary one. Smithay has no way to, so
/// this is an X11 client of its own; on a thread, as Xwayland may be waiting
/// for us.
pub fn set_primary(display: u32, name: String) {
    use std::sync::atomic::{AtomicU64, Ordering};
    // Only the last one asked for counts.
    static ASKED: AtomicU64 = AtomicU64::new(0);
    let asked = ASKED.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::spawn(move || {
        let end = std::time::Instant::now() + SCREEN_WAIT;
        while ASKED.load(Ordering::SeqCst) == asked {
            match try_primary(display, &name) {
                Ok(true) => return tracing::debug!("X11's primary screen is {name}"),
                Err(e) => return tracing::warn!("couldn't make {name} X11's primary screen: {e}"),
                Ok(false) if std::time::Instant::now() >= end => return tracing::warn!("X11 has no screen {name} to make the primary one"),
                Ok(false) => std::thread::sleep(SCREEN_LOOK_EVERY),
            }
        }
    });
}

/// False if X has no such screen (yet).
fn try_primary(display: u32, name: &str) -> Result<bool, Box<dyn std::error::Error>> {
    use x11rb::connection::Connection;
    use x11rb::protocol::randr::ConnectionExt;
    let (conn, screen) = x11rb::connect(Some(&format!(":{display}")))?;
    let root = conn.setup().roots[screen].root;
    let now = conn.randr_get_screen_resources_current(root)?.reply()?;
    for output in now.outputs {
        if conn.randr_get_output_info(output, now.config_timestamp)?.reply()?.name == name.as_bytes() {
            conn.randr_set_output_primary(root, output)?.check()?;
            return Ok(true);
        }
    }
    Ok(false)
}

/// Whether an X11 window's class is one of Wine's: a program's file name, or
/// what Proton calls a game.
fn is_wine(class: &str) -> bool {
    let class = class.to_ascii_lowercase();
    class.ends_with(".exe") || class.starts_with("steam_app_") || class == "steam_proton"
}

/// The cursor themes' size, unless Settings → Appearance says another.
const CURSOR_SIZE: f64 = 24.0;

impl State {
    /// How much bigger to show an app's cursor than its pixels are on the
    /// screen: not at all (1), but X11 apps mostly load theirs at the size for
    /// 1× whatever the scale, and those would be too small to see.
    pub fn x11_cursor_scale(&self, cursor: &WlSurface) -> f64 {
        let scale = self.x11_scale;
        if self.x11_client.is_none() || cursor.client() != self.x11_client {
            return 1.0;
        }
        let Some(size) = with_states(cursor, logical_size) else { return 1.0 };
        let theme = self.cursor_env.iter().find(|(k, _)| k == "XCURSOR_SIZE").and_then(|(_, v)| v.parse().ok());
        if drawn_for(scale, size.w.max(size.h) as f64 * scale, theme.unwrap_or(CURSOR_SIZE)) { 1.0 } else { scale }
    }
}

/// Whether a cursor of that many pixels was made for the scale, going by the
/// theme's size. (Not quite that size: themes leave some room around.)
fn drawn_for(scale: f64, pixels: f64, theme: f64) -> bool {
    pixels >= theme * scale * 0.9
}

/// GTK scales its windows by whole numbers only, and letters by any: the
/// whole number, and the letters' dots per inch. (From 1.75 on, buttons a
/// little too big are better than ones nearly half the size.)
fn gtk_scale(scale: f64) -> (i32, i32) {
    (((scale + 0.25).floor() as i32).max(1), (DPI * scale).round() as i32)
}

/// The X resources with the letters' size in them, the user's own kept.
fn with_dpi(resources: &str, dpi: i32) -> String {
    let kept = resources.lines().filter(|l| !l.trim_start().starts_with("Xft.dpi:"));
    kept.map(String::from).chain([format!("Xft.dpi:\t{dpi}")]).map(|l| l + "\n").collect()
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
        self.release_x11_scale();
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
        let settling = self.x11_scaled.is_some_and(|at| at.elapsed() < SCALE_SETTLES) && self.win_for_x11(&window).is_some();
        if window.is_maximized() || window.is_fullscreen() || settling {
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
            let at = g.loc - self.origin_of(id);
            self.send_to(id, json!({"t": "set_position", "id": id, "x": at.x, "y": at.y}));
        }
    }

    fn configure_notify(&mut self, _xwm: XwmId, window: X11Surface, g: Rectangle<i32, Logical>, _above: Option<X11Window>) {
        // Override-redirect windows move themselves.
        if window.is_override_redirect()
            && let Some(id) = self.win_for_x11(&window) {
            let at = g.loc - self.origin_of(id);
            self.send_to(id, json!({"t": "override_moved", "id": id, "x": at.x, "y": at.y}));
        }
    }

    fn property_notify(&mut self, _xwm: XwmId, window: X11Surface, property: WmWindowProperty) {
        let Some(id) = self.win_for_x11(&window) else { return };
        match property {
            WmWindowProperty::Title | WmWindowProperty::Class => {
                self.send_about(id, json!({"t": "title", "id": id, "title": window.title(), "app_id": window.class()}));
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
            self.send_to(id, json!({"t": "resize_request", "id": id, "edges": edges_to_bits(edge)}));
        }
    }

    fn move_request(&mut self, _xwm: XwmId, window: X11Surface, _button: u32) {
        if let Some(id) = self.win_for_x11(&window) {
            self.send_to(id, json!({"t": "move_request", "id": id}));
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
        self.stop_x11_drags();
        self.xwm = None;
        self.x11_client = None;
        let number = self.xdisplay.take();
        if !self.xwayland_restarts.allow() {
            tracing::error!("Xwayland keeps stopping; not restarting it (X11 apps won't work until the session restarts)");
            self.error_to_page("X11 support (Xwayland) keeps stopping. X11 apps don’t work until you start a new session.".into());
            return;
        }
        tracing::warn!("Xwayland stopped; restarting it on display {number:?}");
        self.error_to_page("X11 support (Xwayland) stopped and was restarted. The X11 apps in this session were closed, so open them again.".into());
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
                crate::session::assistant::window_asks(self, id, kind, on);
                self.send_to(id, json!({"t": kind, "id": id, "on": on}));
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scales_for_gtk() {
        let told: Vec<_> = [1.0, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0].map(gtk_scale).into();
        assert_eq!(told, [(1, 96), (1, 120), (1, 144), (2, 168), (2, 192), (2, 240), (3, 288)]);
    }

    #[test]
    fn wines_windows() {
        assert!(["Warframe.x64.exe", "EXPLORER.EXE", "steam_app_230410", "steam_proton"].iter().all(|c| is_wine(c)));
        assert!(!["steam", "firefox", "Code", ""].iter().any(|c| is_wine(c)));
    }

    #[test]
    fn cursors_not_made_for_the_scale() {
        assert!(!drawn_for(2.0, 24.0, 24.0));
        assert!(!drawn_for(1.5, 32.0, 24.0), "one with room around it");
        assert!(drawn_for(2.0, 48.0, 24.0));
        assert!(drawn_for(1.0, 24.0, 24.0));
    }

    #[test]
    fn the_users_x_resources_stay() {
        assert_eq!(with_dpi("", 144), "Xft.dpi:\t144\n");
        let own = "XTerm*faceName: Mono\nXft.dpi:\t96\nXft.hinting: 1\n";
        assert_eq!(with_dpi(own, 192), "XTerm*faceName: Mono\nXft.hinting: 1\nXft.dpi:\t192\n");
    }
}
