//! Compositor state and core Wayland protocol handlers.
//!
//! The compositor here is deliberately "dumb": it tracks surfaces and their
//! contents, but never decides where windows go. Layout, stacking and focus
//! belong to the browser; we just follow its instructions.
//!
//! Smaller protocols (decorations, dmabuf, activation, scaling…) live in
//! `protocols.rs`.

use std::sync::Arc;
use std::time::Instant;

use serde_json::json;
use smithay::input::pointer::{CursorImageStatus, CursorImageSurfaceData};
use smithay::input::{Seat, SeatHandler, SeatState};
use smithay::output::Output;
use smithay::reexports::wayland_protocols::xdg::shell::server::xdg_toplevel;
use smithay::reexports::wayland_server::backend::{ClientData, ClientId, DisconnectReason};
use smithay::reexports::wayland_server::protocol::{wl_buffer::WlBuffer, wl_data_device_manager::DndAction, wl_seat::WlSeat, wl_surface::WlSurface};
use smithay::reexports::wayland_server::{Client, DisplayHandle, Resource};
use smithay::utils::{Logical, Point, Rectangle, Serial, Size, Transform};
use smithay::wayland::buffer::BufferHandler;
use smithay::wayland::compositor::{
    CompositorClientState, CompositorHandler, CompositorState, SurfaceAttributes, get_parent,
    send_surface_state, with_states,
};
use smithay::wayland::cursor_shape::CursorShapeManagerState;
use smithay::wayland::dmabuf::{DmabufGlobal, DmabufState};
use smithay::wayland::fractional_scale::{FractionalScaleManagerState, with_fractional_scale};
use smithay::wayland::output::{OutputHandler, OutputManagerState};
use smithay::wayland::selection::data_device::{
    DataDeviceHandler, DataDeviceState, set_data_device_focus,
};
use smithay::wayland::selection::primary_selection::{PrimarySelectionState, set_primary_focus};
use smithay::wayland::shell::kde::decoration::KdeDecorationState;
use smithay::wayland::shell::xdg::decoration::XdgDecorationState;
use smithay::wayland::shell::xdg::{
    PopupSurface, PositionerState, SurfaceCachedState, ToplevelSurface, XdgShellHandler, XdgShellState,
    XdgToplevelSurfaceData,
};
use smithay::wayland::shm::{ShmHandler, ShmState};
use smithay::wayland::alpha_modifier::AlphaModifierState;
use smithay::wayland::single_pixel_buffer::SinglePixelBufferState;
use smithay::wayland::viewporter::ViewporterState;
use smithay::wayland::xdg_activation::XdgActivationState;
use smithay::{
    delegate_compositor, delegate_cursor_shape, delegate_output, delegate_seat, delegate_shm,
    delegate_xdg_shell,
};

use smithay::wayland::seat::WaylandFocus;
use smithay::wayland::xwayland_shell::XWaylandShellState;
use smithay::xwayland::{X11Surface, X11Wm, XWaylandClientData};

use crate::wayland::focus::KbFocus;
use crate::picture::{frame, pixels, surfaces};
use crate::picture::gpu::Gpu;
use crate::session::viewers::{OwnTab, Viewer};

pub enum WinKind {
    Toplevel(ToplevelSurface),
    Popup { surface: PopupSurface, parent: u32, geo: Rectangle<i32, Logical> },
    /// An X11 window (via Xwayland). Override-redirect windows (menus,
    /// tooltips) are placed by the app itself in desktop coordinates.
    X11(X11Surface),
    /// A wlr-layer-shell surface (see layer.rs): placed by its anchors.
    Layer { surface: smithay::wayland::shell::wlr_layer::LayerSurface, namespace: String },
}

pub struct Win {
    pub id: u32,
    /// The window's root Wayland surface.
    pub wl: WlSurface,
    pub kind: WinKind,
    /// Has a buffer and has been announced to the browser.
    pub mapped: bool,
    /// Something in the surface tree was committed since the last frame.
    pub dirty: bool,
    /// Its app drew since it was last composed (and didn't only commit).
    pub drew: bool,
    /// When it last drew: an assistant looks once it holds still.
    pub drew_at: Option<Instant>,
    /// Encoding, flow control and codec state of what's sent.
    pub stream: crate::picture::stream::WinStream,
    /// What the browser shows, for redrawing only damaged parts.
    pub canvas: frame::Canvas,
    /// Last geometry message sent to the browser.
    pub sent_geo: Option<serde_json::Value>,
    /// Server-side decorations negotiated (the browser draws the title bar).
    /// Otherwise the client draws its own (CSD).
    pub ssd: bool,
    /// Where the browser put the window geometry's origin, in desktop
    /// coordinates (toplevels only). Used to keep popups on screen.
    pub pos: Point<i32, Logical>,
    /// What the browser's icon for this window came from (to avoid resends).
    pub icon_key: Option<String>,
    /// The icon its app gave this window (else it's the app's own).
    pub icon: Option<std::sync::Arc<crate::wayland::toplevel_icon::WindowIcon>>,
    /// Fullscreen / maximized asked for before the window was shown (e.g.
    /// `foot --fullscreen`); passed on when it's announced.
    pub want_fullscreen: bool,
    pub want_maximized: bool,
    /// How the page last showed it (position, stacking, minimized,
    /// maximized, the size to restore to…): kept here so the next tab to
    /// connect shows it the same way. Opaque to the compositor.
    pub wm: Option<serde_json::Value>,
    /// Its app asked to have it back as it was, before it's shown.
    pub returning: Option<crate::wayland::app_sessions::Returning>,
    /// Nobody can see it (minimized, or under a maximized window, says
    /// the page): not streamed, and its app is told to draw only rarely.
    pub hidden: bool,
    /// Layer surfaces: placement last sent to the page, and whether it's
    /// shown (has had a buffer since its last configure).
    pub sent_geo_layer: Option<serde_json::Value>,
    pub layer_shown: bool,
    /// It's in this window's tab: its own id, or that of the window it hangs
    /// off (see viewers.rs). None: on the desktop.
    pub own_tab: Option<u32>,
}

impl Win {
    pub fn surface(&self) -> &WlSurface {
        &self.wl
    }

    pub fn is_fullscreen(&self) -> bool {
        match &self.kind {
            WinKind::Toplevel(t) => t.with_pending_state(|s| s.states.contains(xdg_toplevel::State::Fullscreen)),
            WinKind::X11(x) => x.is_fullscreen(),
            _ => false,
        }
    }

    /// Whether the window shows a game or a video: it's full screen, or says
    /// so.
    pub fn is_game(&self) -> bool {
        use crate::wayland::timing::{Content, content_of};
        self.is_fullscreen() || content_of(&self.wl) == Content::Motion
    }

    pub fn x11(&self) -> Option<&X11Surface> {
        match &self.kind {
            WinKind::X11(x) => Some(x),
            _ => None,
        }
    }

    /// The keyboard focus target for this window.
    pub fn focus_target(&self) -> KbFocus {
        match &self.kind {
            WinKind::X11(x) => KbFocus::X11(x.clone()),
            _ => KbFocus::Wayland(self.wl.clone()),
        }
    }
}

pub struct State {
    pub dh: DisplayHandle,
    pub loop_handle: smithay::reexports::calloop::LoopHandle<'static, State>,
    /// A frame pump is queued to run once the current dispatch is done.
    pub pump_queued: bool,
    /// A pump is scheduled for this moment (a window waiting for its next
    /// frame slot).
    pub pump_at: Option<std::time::Instant>,
    /// The next `pump::TICK` is set; and that was what the main loop last woke
    /// up for.
    pub ticking: bool,
    pub ticked: bool,
    /// Virtual audio devices (None if there's no sound server).
    pub audio: Option<crate::sound::audio::Audio>,
    /// The connection that asked for audio (it can play it).
    pub audio_to: Option<u64>,
    /// The browser decodes Opus (it said so with `audio`).
    pub audio_opus: bool,
    /// The session's camera, as apps see it.
    pub camera: crate::session::camera::Camera,
    /// Screens of the page's device that apps share.
    pub screens: crate::session::screens::Screens,
    /// Another device's microphone, speakers and camera, used here.
    pub shared: Option<crate::session::shared::Shared>,
    /// Apps' notifications still open (oldest first), for viewers that
    /// come later: the page's notification list.
    pub notifications: Vec<serde_json::Value>,
    /// The page's virtual desktops (see `In::Desks`), for the next page.
    pub desks: Option<serde_json::Value>,
    /// The session's private D-Bus session bus.
    pub bus: Option<crate::services::dbus::Bus>,
    /// The mixer reports here when the sound devices are gone; they're set
    /// up again (see restart.rs).
    pub audio_lost: Option<smithay::reexports::calloop::channel::Sender<()>>,
    pub audio_restarts: crate::session::restart::Restarts,
    /// What WebDE started each app with (by the app's top process), so it
    /// can be started again (layout.rs).
    pub launched: std::cell::RefCell<std::collections::HashMap<i32, String>>,
    /// Saved windows still to come back, while the session is restored.
    pub restore: Option<crate::session::layout::Restore>,
    /// The bus is restarted if it dies (see restart.rs).
    pub bus_restarts: crate::session::restart::Restarts,
    /// Where the portal backend's threads send their events.
    pub portal_events: Option<smithay::reexports::calloop::channel::Sender<crate::services::portal::Event>>,
    /// The system tray, served on that bus.
    pub tray: Option<crate::services::tray::Tray>,
    /// Media players (MPRIS) on that bus.
    pub media: Option<crate::services::media::Media>,
    /// Volumes of the session's sound devices and app streams.
    pub mixer: Option<crate::sound::mixer::Mixer>,
    /// Messages for the page, from other threads.
    /// WebDE's portal backend, and the session's portal environment.
    pub portal: Option<crate::services::portal::Portal>,
    pub portal_env: Vec<(String, String)>,
    /// The shell's look, for apps.
    pub appearance: crate::services::portal::Appearance,
    pub terminals: crate::session::terminals::Terminals,
    /// XCURSOR_THEME/SIZE for new apps (Settings → Appearance).
    pub cursor_env: Vec<(String, String)>,
    /// Virtual game controllers, from the browser's.
    pub pads: crate::input::gamepad::Pads,
    pub to_page: Option<smithay::reexports::calloop::channel::Sender<serde_json::Value>>,
    /// A mobile session (see `sessions::Meta::mobile`).
    pub mobile: bool,
    pub extras: crate::wayland::extras::Extras,
    pub timing: crate::wayland::timing::Timing,
    pub pointer: crate::input::pointer::PointerExtra,
    pub pen: crate::input::pen::Pen,
    /// An X11 window that asked for every key.
    pub x11_grab: Option<crate::wayland::xwayland::Grab>,
    pub start: Instant,
    pub socket_name: String,

    pub compositor_state: CompositorState,
    pub xdg_shell_state: XdgShellState,
    pub layer_shell_state: smithay::wayland::shell::wlr_layer::WlrLayerShellState,
    /// The desktop area left by layer surfaces' exclusive zones, as last
    /// sent to the page.
    pub work_area_sent: Option<serde_json::Value>,
    pub shm_state: ShmState,
    pub seat_state: SeatState<State>,
    pub data_device_state: DataDeviceState,
    pub primary_selection_state: PrimarySelectionState,
    pub ext_data_control_state: smithay::wayland::selection::ext_data_control::DataControlState,
    pub wlr_data_control_state: smithay::wayland::selection::wlr_data_control::DataControlState,
    pub dmabuf_state: DmabufState,
    /// Explicit sync, when the render node supports it.
    pub syncobj_state: Option<smithay::wayland::drm_syncobj::DrmSyncobjState>,
    pub kde_decoration_state: KdeDecorationState,
    pub activation_state: XdgActivationState,
    pub foreign: crate::wayland::foreign::Foreign,
    /// When the user last clicked a notification or tray item in the
    /// page: the app may then raise its window (see protocols.rs).
    pub shell_click: Option<std::time::Instant>,
    // Kept alive so their globals stay registered.
    #[allow(dead_code)]
    pub globals: (
        OutputManagerState,
        XdgDecorationState,
        CursorShapeManagerState,
        ViewporterState,
        SinglePixelBufferState,
        AlphaModifierState,
        FractionalScaleManagerState,
        Option<DmabufGlobal>,
    ),

    pub gpu: Option<Gpu>,
    pub seat: Seat<State>,
    /// The screen as apps see it: what a full-screen window fills.
    pub output: Output,
    /// The desktop: the screen without the shell's bars, where windows,
    /// popups and apps' own bars go. Not known to apps.
    pub desk_output: Output,
    pub cursor: CursorImageStatus,
    /// The icon of the drag in progress.
    pub dnd_icon: crate::wayland::dnd::DndIcon,
    /// Drags that can take a window along (see toplevel_drag.rs).
    pub toplevel_drags: Vec<crate::wayland::toplevel_drag::ToplevelDrag>,
    /// Apps that remember their windows (see app_sessions.rs).
    pub app_sessions: Vec<crate::wayland::app_sessions::AppSession>,
    pub ime: crate::input::ime::Ime,
    /// A drop from the browser in progress.
    pub browser_drop: Option<crate::wayland::dnd::BrowserDrop>,
    /// Files apps copied or drag, for the page to offer as downloads.
    pub offers: crate::downloads::Offers,
    /// The drag an app has going on, if one does (dnd.rs).
    pub app_drag: Option<crate::wayland::dnd::AppDrag>,
    /// Files being pasted in the browser.
    pub pasted: Option<crate::wayland::upload::Upload>,
    /// Effective settings.
    pub config: crate::config::Config,
    pub slow: crate::session::slow::Slow,
    /// The AI assistant that works here, if one does.
    pub assistant: crate::session::assistant::Assistant,
    /// Encoder threads report finished jobs here.
    pub enc_done: smithay::reexports::calloop::channel::Sender<crate::picture::encoder::Done>,

    pub windows: Vec<Win>,
    pub next_id: u32,

    /// Xwayland: its window manager once running, the X display number, and
    /// every X11 window it knows about (mapped or not).
    pub xwm: Option<X11Wm>,
    pub xdisplay: Option<u32>,
    /// Drags between X11 apps and the rest (xdnd.rs).
    pub xdnd: Option<crate::wayland::xdnd::Bridge>,
    /// Xwayland's event source (it holds the display's lock until removed),
    /// and its restarts if it dies (see restart.rs).
    pub xwayland_source: Option<smithay::reexports::calloop::RegistrationToken>,
    pub xwayland_restarts: crate::session::restart::Restarts,
    pub x11_windows: Vec<X11Surface>,
    /// Xwayland's own connection.
    pub x11_client: Option<Client>,
    /// How many of X11's pixels one logical pixel is: the screen's scale,
    /// except while something needs the old one (see `x11_holds_scale`).
    pub x11_scale: f64,
    /// The scale X11 apps were last told (1: nothing yet).
    pub x11_told: f64,
    /// When that last changed with apps open.
    pub x11_scaled: Option<std::time::Instant>,
    pub xwayland_shell_state: XWaylandShellState,
    pub focused: Option<u32>,

    /// The tab with the desktop, and the windows in tabs of their own (see
    /// viewers.rs).
    pub desk: Viewer,
    pub own_tabs: Vec<OwnTab>,
    /// The window whose own tab the user is at; none: at the desktop.
    pub using: Option<u32>,
    /// This session's files in the runtime directory (removed on exit).
    pub session: crate::sessions::Own,
}

impl State {
    pub fn time(&self) -> u32 {
        self.start.elapsed().as_millis() as u32
    }

    /// Tell the server (through the session's files) how to reach us.
    pub fn report_session(&self) {
        self.session.report(&crate::sessions::Run {
            pid: std::process::id(),
            wayland_display: self.socket_name.clone(),
            x_display: self.xdisplay,
            build: crate::sessions::BUILD.into(),
            start: crate::sessions::start_of(std::process::id()).unwrap_or(0),
        });
    }

    /// Tell the page something failed (it shows the message).
    pub fn error_to_page(&self, msg: String) {
        if let Some(tx) = &self.to_page {
            let _ = tx.send(serde_json::json!({"t": "error", "msg": msg}));
        }
    }

    pub fn win(&self, id: u32) -> Option<&Win> {
        self.windows.iter().find(|w| w.id == id)
    }

    pub fn win_mut(&mut self, id: u32) -> Option<&mut Win> {
        self.windows.iter_mut().find(|w| w.id == id)
    }

    pub fn win_for_surface(&self, surface: &WlSurface) -> Option<u32> {
        let mut root = surface.clone();
        while let Some(p) = get_parent(&root) {
            root = p;
        }
        self.windows.iter().find(|w| *w.surface() == root).map(|w| w.id)
    }

    pub fn add_window(&mut self, kind: WinKind, wl: WlSurface) -> u32 {
        // (One that had its pty before its window.)
        if !matches!(kind, WinKind::Popup { .. }) {
            crate::session::terminals::look_soon(self);
        }
        let id = self.next_id;
        self.next_id += 1;
        self.windows.push(Win {
            id,
            wl,
            kind,
            mapped: false,
            dirty: false,
            drew: false,
            drew_at: None,
            stream: Default::default(),
            canvas: Default::default(),
            sent_geo: None,
            ssd: false,
            pos: Point::from((0, 0)),
            icon_key: None,
            icon: None,
            want_fullscreen: false,
            want_maximized: false,
            wm: None,
            returning: None,
            hidden: false,
            sent_geo_layer: None,
            layer_shown: false,
            own_tab: None,
        });
        id
    }

    /// The message that tells the browser a window exists.
    pub fn announce(&self, w: &Win) -> serde_json::Value {
        let mut msg = self.announce_kind(w);
        if w.own_tab == Some(w.id) {
            msg["own_tab"] = true.into();
        }
        msg
    }

    fn announce_kind(&self, w: &Win) -> serde_json::Value {
        match &w.kind {
            WinKind::Toplevel(t) => {
                let (title, app_id) = toplevel_title(t);
                // Dialogs open centred on their parent.
                let parent = t.parent().and_then(|p| self.win_for_surface(&p));
                json!({"t": "new_toplevel", "id": w.id, "title": title, "app_id": app_id, "ssd": w.ssd, "parent": parent,
                       "fullscreen": w.want_fullscreen || (w.own_tab.is_some() && w.is_fullscreen()), "maximized": w.want_maximized, "wm": w.wm,
                       "drag": self.dragged_at(&w.wl)})
            }
            WinKind::Popup { parent, geo, .. } => {
                json!({"t": "new_popup", "id": w.id, "parent": parent, "x": geo.loc.x, "y": geo.loc.y})
            }
            WinKind::X11(x) if x.is_override_redirect() => {
                let at = x.geometry().loc - self.origin_of(w.id);
                json!({"t": "new_override", "id": w.id, "x": at.x, "y": at.y})
            }
            WinKind::Layer { .. } => {
                let mut m = self.layer_placement(w).unwrap_or_else(|| json!({"id": w.id, "x": 0, "y": 0, "layer": 2, "keyboard": "none"}));
                m["t"] = "new_layer".into();
                m
            }
            WinKind::X11(x) => {
                // X11 apps often ask for a specific position (e.g. restoring
                // where they were last time); the browser may honour it.
                let at = x.geometry().loc - self.origin_of(w.id);
                let parent = x.is_transient_for().and_then(|p| {
                    self.windows.iter().find(|w| w.x11().is_some_and(|y| y.window_id() == p)).map(|w| w.id)
                });
                json!({"t": "new_toplevel", "id": w.id, "title": x.title(), "app_id": x.class(), "ssd": w.ssd,
                       "x": at.x, "y": at.y, "x11": true, "parent": parent,
                       "fullscreen": w.want_fullscreen || x.is_fullscreen(), "maximized": w.want_maximized || x.is_maximized(), "wm": w.wm})
            }
        }
    }

    /// Record the decoration mode for a toplevel and tell the browser.
    pub fn set_ssd(&mut self, surface: &WlSurface, ssd: bool) {
        let Some(id) = self.win_for_surface(surface) else { return };
        let w = self.win_mut(id).unwrap();
        if w.ssd == ssd {
            return;
        }
        w.ssd = ssd;
        if w.mapped {
            self.send_to(id, json!({"t": "decorations", "id": id, "ssd": ssd}));
        }
    }

    pub fn remove_window_by_id(&mut self, id: u32) {
        let Some(pos) = self.windows.iter().position(|w| w.id == id) else { return };
        if self.windows[pos].mapped {
            self.window_gone(id);
        }
        let w = self.windows.remove(pos);
        self.toplevel_drag_detach(&w.wl);
        if self.focused == Some(id) {
            self.focused = None;
        }
        self.forget_focus(id);
    }

    /// A window that was shown isn't any more: tell whoever saw it.
    fn window_gone(&mut self, id: u32) {
        self.send_about(id, json!({"t": "destroy", "id": id}));
        let pid = self.win(id).and_then(|w| self.pid_of(w));
        self.own_tab_window_closed(id, pid);
    }

    pub fn remove_window(&mut self, surface: &WlSurface) {
        self.note_app_window(surface);
        self.app_window_closed(surface);
        if let Some(id) = self.windows.iter().find(|w| w.surface() == surface).map(|w| w.id) {
            self.remove_window_by_id(id);
        }
    }

    /// Fire frame callbacks for every surface in a tree, telling the client
    /// it may draw its next frame.
    pub fn send_frame_callbacks_tree(&self, root: &WlSurface) {
        let time = self.time();
        for (s, _) in surfaces::surface_tree(root) {
            with_states(&s, |states| {
                let mut guard = states.cached_state.get::<SurfaceAttributes>();
                for cb in guard.current().frame_callbacks.drain(..) {
                    cb.done(time);
                }
            });
        }
    }

    /// Send a window's frame callbacks, noting when.
    pub fn release_callbacks(&mut self, id: u32, now: std::time::Instant) {
        let game = self.win(id).is_some_and(Win::is_game);
        let max_fps = self.viewer(self.who_sees(id)).net.max_fps(game);
        if let Some(w) = self.win_mut(id) {
            w.stream.called_back(now, max_fps);
        }
        self.send_frame_callbacks(id);
    }

    pub fn send_frame_callbacks(&self, id: u32) {
        if let Some(w) = self.win(id) {
            self.send_frame_callbacks_tree(w.surface());
        }
    }

    /// The window a popup (or a popup's popup) belongs to.
    fn root_of(&self, id: u32) -> u32 {
        match self.win(id).map(|w| &w.kind) {
            Some(WinKind::Popup { parent, .. }) => self.root_of(*parent),
            _ => id,
        }
    }

    /// Absolute desktop position of a window's geometry origin.
    pub fn abs_origin(&self, id: u32) -> Point<i32, Logical> {
        match self.win(id).map(|w| &w.kind) {
            Some(WinKind::Popup { parent, geo, .. }) => self.abs_origin(*parent) + geo.loc,
            Some(WinKind::Toplevel(_) | WinKind::X11(_) | WinKind::Layer { .. }) => self.win(id).unwrap().pos,
            None => Point::from((0, 0)),
        }
    }

    /// Popup geometry, slid/flipped (per the client's positioner rules) to
    /// stay inside the browser viewport.
    pub fn place_popup(&self, parent: u32, positioner: PositionerState) -> Rectangle<i32, Logical> {
        let origin = self.abs_origin(parent);
        // (A full-screen window's popups may use the whole screen.)
        let full = self.win(self.root_of(parent)).is_some_and(|w| w.is_fullscreen());
        let who = self.who_sees(parent);
        let output = if full || who.is_some() { self.screen(who) } else { &self.desk_output };
        let size = output.current_mode().map(|m| m.size).unwrap_or((1280, 800).into());
        let size = (size.to_f64().to_logical(self.viewer(who).output_scale())).to_i32_round();
        // Target area expressed relative to the parent's geometry.
        let target = Rectangle::new(self.origin(who) - origin, size);
        positioner.get_unconstrained_geometry(target)
    }

    /// Tell a surface about our output and its preferred scale.
    pub fn update_surface_scale(&self, surface: &WlSurface) {
        let who = self.who_shows(surface);
        self.screen(who).enter(surface);
        let scale = self.viewer(who).output_scale();
        with_states(surface, |states| {
            send_surface_state(surface, states, scale.ceil() as i32, Transform::Normal);
            with_fractional_scale(states, |fs| fs.set_preferred_scale(scale));
        });
    }

    /// Send the current cursor to the page the pointer is in.
    pub fn send_cursor(&mut self) {
        let who = self.who_points();
        match self.cursor.clone() {
            CursorImageStatus::Hidden => self.viewer(who).send(json!({"t": "cursor", "name": "none"})),
            // Named cursors (cursor-shape-v1) map 1:1 to CSS cursor names.
            CursorImageStatus::Named(icon) => self.viewer(who).send(json!({"t": "cursor", "name": icon.name()})),
            // A client-drawn cursor: send the pixels.
            CursorImageStatus::Surface(s) => {
                let hotspot = with_states(&s, |st| {
                    st.data_map.get::<CursorImageSurfaceData>().map(|d| d.lock().unwrap().hotspot).unwrap_or_default()
                });
                // CSS cursors are drawn at 1 device px per CSS px.
                let times = self.x11_cursor_scale(&s);
                let hotspot = hotspot.to_f64().upscale(times).to_i32_round();
                match frame::compose(&s, times, self.gpu.as_mut()) {
                    Some((img, _)) if img.w <= 256 && img.h <= 256 => {
                        self.viewer(who).send_binary(pixels::encode_cursor(&img, hotspot));
                    }
                    _ => self.viewer(who).send(json!({"t": "cursor", "name": "default"})),
                }
                self.send_frame_callbacks_tree(&s);
            }
        }
    }
}

pub fn toplevel_title(t: &ToplevelSurface) -> (String, String) {
    with_states(t.wl_surface(), |states| {
        let data = states.data_map.get::<XdgToplevelSurfaceData>().unwrap().lock().unwrap();
        (data.title.clone().unwrap_or_default(), data.app_id.clone().unwrap_or_default())
    })
}

/// The client's window geometry (excludes CSD shadows), defaulting to the
/// whole surface.
pub fn window_geometry(surface: &WlSurface, logical: Size<i32, Logical>) -> Rectangle<i32, Logical> {
    with_states(surface, |states| states.cached_state.get::<SurfaceCachedState>().current().geometry)
        .unwrap_or_else(|| Rectangle::from_size(logical))
}

/// The client's min/max window size (0 = unlimited).
pub fn size_limits(surface: &WlSurface) -> (Size<i32, Logical>, Size<i32, Logical>) {
    with_states(surface, |states| {
        let mut guard = states.cached_state.get::<SurfaceCachedState>();
        let c = guard.current();
        (c.min_size, c.max_size)
    })
}

/// Bounding box of where a surface accepts pointer input (its input
/// region), so the browser doesn't let invisible CSD shadows eat clicks
/// meant for windows below.
pub fn input_bbox(surface: &WlSurface, logical: Size<i32, Logical>) -> Rectangle<i32, Logical> {
    use smithay::wayland::compositor::RectangleKind;
    let full = Rectangle::from_size(logical);
    let region = with_states(surface, |st| st.cached_state.get::<SurfaceAttributes>().current().input_region.clone());
    let Some(region) = region else { return full };
    let mut bbox: Option<Rectangle<i32, Logical>> = None;
    for (kind, r) in &region.rects {
        if matches!(kind, RectangleKind::Add) {
            bbox = Some(bbox.map_or(*r, |b| b.merge(*r)));
        }
    }
    bbox.and_then(|b| b.intersection(full)).unwrap_or(full)
}

// ---------------------------------------------------------------- clients

#[derive(Default)]
pub struct ClientState {
    pub compositor_state: CompositorClientState,
    /// It's in a sandbox (see sandbox.rs).
    pub sandboxed: bool,
}

impl ClientData for ClientState {
    fn initialized(&self, _client_id: ClientId) {}
    /// (An app that's cut off for a protocol error often ends without a word:
    /// Wine ends the whole game. So the log says what it was.)
    fn disconnected(&self, _client_id: ClientId, reason: DisconnectReason) {
        if let DisconnectReason::ProtocolError(e) = reason {
            tracing::warn!("app disconnected, protocol error: {e}");
        }
    }
}

pub fn new_client_data() -> Arc<ClientState> {
    Arc::new(ClientState::default())
}

// ------------------------------------------------------------- compositor

impl CompositorHandler for State {
    fn compositor_state(&mut self) -> &mut CompositorState {
        &mut self.compositor_state
    }

    fn client_compositor_state<'a>(&self, client: &'a Client) -> &'a CompositorClientState {
        // Xwayland is a client too, with its own client data.
        if let Some(x) = client.get_data::<XWaylandClientData>() {
            return &x.compositor_state;
        }
        &client.get_data::<ClientState>().unwrap().compositor_state
    }

    fn new_surface(&mut self, surface: &WlSurface) {
        self.update_surface_scale(surface);
        State::watch_commit_times(surface);
        // A GPU buffer may still be being rendered when it's committed.
        // Hold the commit until it's ready, so reading it back (in
        // `commit`) never waits for the client's GPU work: that stalled the
        // whole compositor for games.
        use smithay::reexports::calloop::Interest;
        use smithay::wayland::compositor::{BufferAssignment, add_blocker, add_pre_commit_hook};
        add_pre_commit_hook::<State, _>(surface, |state, _dh, surface| {
            use smithay::wayland::drm_syncobj::DrmSyncobjCachedState;
            let (dmabuf, acquire) = with_states(surface, |states| {
                let mut attrs = states.cached_state.get::<SurfaceAttributes>();
                let dmabuf = match attrs.pending().buffer.as_ref() {
                    Some(BufferAssignment::NewBuffer(buffer)) => smithay::wayland::dmabuf::get_dmabuf(buffer).cloned().ok(),
                    _ => None,
                };
                // Explicit sync: the client's acquire point says when.
                let acquire = dmabuf.as_ref().and(states.cached_state.get::<DrmSyncobjCachedState>().pending().acquire_point.clone());
                (dmabuf, acquire)
            });
            let (Some(dmabuf), Some(client)) = (dmabuf, surface.client()) else { return };
            let cleared = move |state: &mut State| {
                let dh = state.dh.clone();
                state.client_compositor_state(&client).blocker_cleared(state, &dh);
            };
            if let Some(point) = acquire {
                match point.generate_blocker() {
                    Ok((blocker, source)) => {
                        let ok = state.loop_handle.insert_source(source, move |_, _, state| {
                            cleared(state);
                            Ok(())
                        });
                        if ok.is_ok() {
                            add_blocker(surface, blocker);
                        }
                    }
                    Err(e) => tracing::warn!("explicit sync: can't wait for acquire point: {e}"),
                }
                return;
            }
            let Ok((blocker, source)) = dmabuf.generate_blocker(Interest::READ) else { return };
            let ok = state.loop_handle.insert_source(source, move |_, _, state| {
                cleared(state);
                Ok(())
            });
            if ok.is_ok() {
                add_blocker(surface, blocker);
            }
        });
    }

    fn commit(&mut self, surface: &WlSurface) {
        // A frame of a window that's streaming: let its app start on the
        // next one now (see `WinStream::early_callback`).
        if let Some(id) = self.win_for_surface(surface)
            && let view = self.viewer(self.who_sees(id))
            && view.out().is_some() {
            let game = self.win(id).is_some_and(Win::is_game);
            let (max_fps, in_flight, now) = (view.net.max_fps(game), view.net.in_flight(game), std::time::Instant::now());
            if self.win(id).is_some_and(|w| w.mapped && !w.hidden && w.stream.early_callback(max_fps, in_flight, now)) {
                self.release_callbacks(id, now);
            }
        }
        // Take the new buffer, if any.
        let t0 = std::time::Instant::now();
        let drew = with_states(surface, surfaces::apply_commit);
        let took = t0.elapsed();
        tracing::trace!("commit applied in {took:?}");

        // Windows' replaced buffers go back in time with their frames
        // (pump_frames); others at once.
        if self.win_for_surface(surface).is_none() {
            with_states(surface, surfaces::free_spent);
        }

        // The pointer cursor is a surface too.
        if matches!(&self.cursor, CursorImageStatus::Surface(s) if s == surface) {
            self.send_cursor();
            self.shown_at_once(surface);
            return;
        }
        if self.dnd_icon_commit(surface) {
            self.shown_at_once(surface);
            return;
        }

        let id = match self.win_for_surface(surface) {
            Some(id) => id,
            None => {
                // Maybe an X11 window whose surface just became usable.
                crate::wayland::xwayland::adopt_for_surface(self, surface);
                match self.win_for_surface(surface) {
                    Some(id) => id,
                    None => {
                        self.shown_at_once(surface);
                        return;
                    }
                }
            }
        };
        if drew {
            let w = self.win_mut(id).unwrap();
            w.drew = true;
            w.drew_at = Some(Instant::now());
            w.stream.log.commit(took);
        }
        let w = self.win(id).unwrap();
        let is_root = w.surface() == surface;

        // xdg-shell: the first commit must be answered with a configure.
        if is_root {
            if matches!(&w.kind, WinKind::Toplevel(t) if !t.is_initial_configure_sent()) {
                self.app_window_configure(id);
            }
            match &self.win(id).unwrap().kind {
                WinKind::Toplevel(t) if !t.is_initial_configure_sent() => {
                    t.send_configure();
                }
                WinKind::Popup { surface: p, .. } if !p.is_initial_configure_sent() => {
                    let _ = p.send_configure();
                }
                _ => {}
            }
        }

        if is_root {
            self.icon_commit(id, surface);
        }
        self.refresh_mapped(id);
        if is_root {
            self.layer_commit(id);
        }
    }
}

impl State {
    /// A surface that isn't part of a window (a cursor, a drag's icon) has
    /// no frames to wait for: whatever its app queued can follow.
    fn shown_at_once(&mut self, surface: &WlSurface) {
        let now = std::time::Instant::now();
        let shown = crate::picture::stream::Shown { at: now, seq: self.timing.refreshes(now, self.desk.net.prefs.max_fps) };
        self.content_taken(surface, Some(shown));
        self.queue_pump();
    }

    /// Mark a window dirty and announce/withdraw it to the browser when it
    /// gains or loses its buffer.
    /// Send frames as soon as the current batch of client requests is
    /// handled, rather than at the next tick of the fallback timer (which
    /// would add up to a frame of latency to every update, e.g. to menus
    /// appearing).
    pub fn queue_pump(&mut self) {
        if !self.pump_queued {
            self.pump_queued = true;
            self.loop_handle.insert_idle(|state| {
                state.pump_queued = false;
                crate::session::pump::pump_frames(state);
            });
        }
    }

    /// Pump at `at` (the earliest requested time wins).
    pub fn pump_at(&mut self, at: std::time::Instant) {
        if self.pump_at.is_some_and(|t| t <= at) {
            return;
        }
        self.pump_at = Some(at);
        let delay = at.saturating_duration_since(std::time::Instant::now());
        let timer = smithay::reexports::calloop::timer::Timer::from_duration(delay);
        tracing::trace!("pump scheduled in {delay:?}");
        let _ = self.loop_handle.insert_source(timer, move |_, _, state| {
            tracing::trace!("pump timer late by {:?}", std::time::Instant::now().saturating_duration_since(at));
            if state.pump_at == Some(at) {
                state.pump_at = None;
            }
            crate::session::pump::pump_frames(state);
            smithay::reexports::calloop::timer::TimeoutAction::Drop
        });
    }

    pub fn refresh_mapped(&mut self, id: u32) {
        let Some(w) = self.win(id) else { return };
        let has_buffer = with_states(w.surface(), |s| surfaces::surface_buf(s).lock().unwrap().is_some());
        let was_mapped = w.mapped;
        if was_mapped && !has_buffer {
            let wl = w.wl.clone();
            self.note_app_window(&wl);
        }
        let w = self.win_mut(id).unwrap();
        w.dirty = true;
        self.queue_pump();
        let w = self.win_mut(id).unwrap();
        if has_buffer && !was_mapped {
            w.mapped = true;
            w.canvas = Default::default();
            w.sent_geo = None;
            w.stream.reset();
            self.app_window_shown(id);
            crate::session::layout::match_window(self, id);
            self.own_tab_take(id);
            self.send_new(id);
            tracing::debug!("window {id} announced");
            self.win_mut(id).unwrap().icon_key = None;
            self.refresh_icon(id);
            crate::session::assistant::window_opened(self, id);
        } else if !has_buffer && was_mapped {
            w.mapped = false;
            let wl = w.wl.clone();
            self.toplevel_drag_detach(&wl);
            self.window_gone(id);
        }
    }
}

impl BufferHandler for State {
    fn buffer_destroyed(&mut self, _buffer: &WlBuffer) {}
}

impl ShmHandler for State {
    fn shm_state(&self) -> &ShmState {
        &self.shm_state
    }
}

// --------------------------------------------------------------- xdg-shell

impl XdgShellHandler for State {
    fn xdg_shell_state(&mut self) -> &mut XdgShellState {
        &mut self.xdg_shell_state
    }

    fn new_toplevel(&mut self, surface: ToplevelSurface) {
        // Tell the client how much room there is, so it picks a sensible
        // initial size instead of its "natural" one.
        let bounds = self.desktop_bounds();
        surface.with_pending_state(|s| s.bounds = Some(bounds));
        let wl = surface.wl_surface().clone();
        self.add_window(WinKind::Toplevel(surface), wl);
    }

    fn new_popup(&mut self, surface: PopupSurface, positioner: PositionerState) {
        let parent = surface.get_parent_surface().and_then(|p| self.win_for_surface(&p)).unwrap_or(0);
        let geo = self.place_popup(parent, positioner);
        surface.with_pending_state(|s| s.geometry = geo);
        let wl = surface.wl_surface().clone();
        self.add_window(WinKind::Popup { surface, parent, geo }, wl);
    }

    fn grab(&mut self, surface: PopupSurface, _seat: WlSeat, _serial: Serial) {
        // Simplified grab: give the popup keyboard focus so menus can be
        // navigated. Outside clicks are detected by the browser, which asks
        // us to dismiss popups.
        if let Some(kb) = self.seat.get_keyboard() {
            kb.set_focus(self, Some(KbFocus::Wayland(surface.wl_surface().clone())), smithay::utils::SERIAL_COUNTER.next_serial());
        }
    }

    fn reposition_request(&mut self, surface: PopupSurface, positioner: PositionerState, token: u32) {
        let Some(id) = self.win_for_surface(surface.wl_surface()) else { return };
        let parent = match &self.win(id).unwrap().kind {
            WinKind::Popup { parent, .. } => *parent,
            _ => return,
        };
        let geo = self.place_popup(parent, positioner);
        surface.with_pending_state(|s| {
            s.geometry = geo;
            s.positioner = positioner;
        });
        surface.send_repositioned(token);
        let _ = surface.send_configure();
        if let Some(Win { kind: WinKind::Popup { geo: g, .. }, .. }) = self.win_mut(id) {
            *g = geo;
        }
        self.send_to(id, json!({"t": "popup_moved", "id": id, "x": geo.loc.x, "y": geo.loc.y}));
    }

    fn toplevel_destroyed(&mut self, surface: ToplevelSurface) {
        self.remove_window(surface.wl_surface());
    }

    fn popup_destroyed(&mut self, surface: PopupSurface) {
        let parent = self.win_for_surface(surface.wl_surface()).and_then(|id| match &self.win(id)?.kind {
            WinKind::Popup { parent, .. } => Some(*parent),
            _ => None,
        });
        self.remove_window(surface.wl_surface());
        // Give keyboard focus back to whatever the popup came from.
        if let Some(p) = parent.and_then(|p| self.win(p)).map(|w| w.focus_target())
            && let Some(kb) = self.seat.get_keyboard() {
            kb.set_focus(self, Some(p), smithay::utils::SERIAL_COUNTER.next_serial());
        }
    }

    fn parent_changed(&mut self, surface: ToplevelSurface) {
        // (Before it's shown, the page hears it with the window.)
        if let Some(id) = self.win_for_surface(surface.wl_surface()).filter(|id| self.win(*id).is_some_and(|w| w.mapped)) {
            let parent = surface.parent().and_then(|p| self.win_for_surface(&p));
            self.send_about(id, json!({"t": "parent", "id": id, "parent": parent}));
        }
    }

    fn title_changed(&mut self, surface: ToplevelSurface) {
        self.send_title(&surface);
    }

    fn app_id_changed(&mut self, surface: ToplevelSurface) {
        self.send_title(&surface);
    }

    // Client-side-decorated apps (GTK headerbars) ask the compositor to
    // start interactive moves/resizes; the browser owns those, so forward.
    fn move_request(&mut self, surface: ToplevelSurface, _seat: WlSeat, _serial: Serial) {
        if let Some(id) = self.win_for_surface(surface.wl_surface()) {
            self.send_to(id, json!({"t": "move_request", "id": id}));
        }
    }

    fn resize_request(&mut self, surface: ToplevelSurface, _seat: WlSeat, _serial: Serial, edges: xdg_toplevel::ResizeEdge) {
        if let Some(id) = self.win_for_surface(surface.wl_surface()) {
            self.send_to(id, json!({"t": "resize_request", "id": id, "edges": u32::from(edges)}));
        }
    }

    fn maximize_request(&mut self, surface: ToplevelSurface) {
        self.forward_state_request(&surface, "maximize_request", true);
    }

    fn unmaximize_request(&mut self, surface: ToplevelSurface) {
        self.forward_state_request(&surface, "maximize_request", false);
    }

    fn fullscreen_request(&mut self, surface: ToplevelSurface, _output: Option<smithay::reexports::wayland_server::protocol::wl_output::WlOutput>) {
        self.forward_state_request(&surface, "fullscreen_request", true);
    }

    fn unfullscreen_request(&mut self, surface: ToplevelSurface) {
        self.forward_state_request(&surface, "fullscreen_request", false);
    }

    fn minimize_request(&mut self, surface: ToplevelSurface) {
        self.forward_state_request(&surface, "minimize_request", true);
    }
}

impl State {
    /// Room available to a window's content in logical px: the browser
    /// desktop minus the web title bar.
    pub fn desktop_bounds(&self) -> Size<i32, Logical> {
        let size = self.desk_output.current_mode().map(|m| m.size).unwrap_or((1280, 800).into());
        let size = size.to_f64().to_logical(self.desk.output_scale()).to_i32_round::<i32>();
        (size.w, (size.h - crate::session::browser::TITLEBAR_H).max(1)).into()
    }

    fn send_title(&mut self, t: &ToplevelSurface) {
        // (Before it's shown, the page hears it with the window.)
        if let Some(id) = self.win_for_surface(t.wl_surface()).filter(|id| self.win(*id).is_some_and(|w| w.mapped)) {
            let (title, app_id) = toplevel_title(t);
            self.send_about(id, json!({"t": "title", "id": id, "title": title, "app_id": app_id}));
            self.refresh_icon(id);
        }
    }

    fn forward_state_request(&mut self, t: &ToplevelSurface, kind: &str, on: bool) {
        if let Some(id) = self.win_for_surface(t.wl_surface()) {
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
        // xdg-shell requires a configure in response even if nothing changes.
        if t.is_initial_configure_sent() {
            t.send_configure();
        }
    }
}

// -------------------------------------------------------------------- seat

impl SeatHandler for State {
    type KeyboardFocus = KbFocus;
    type PointerFocus = WlSurface;
    type TouchFocus = WlSurface;

    fn seat_state(&mut self) -> &mut SeatState<State> {
        &mut self.seat_state
    }

    fn focus_changed(&mut self, seat: &Seat<Self>, focused: Option<&KbFocus>) {
        // Clipboard and primary-selection offers follow keyboard focus.
        let client = focused.and_then(|f| f.wl_surface()).and_then(|s| self.dh.get_client(s.id()).ok());
        set_data_device_focus(&self.dh, seat, client.clone());
        set_primary_focus(&self.dh, seat, client);
        self.ime_focus(focused.and_then(|f| f.wl_surface()).map(|s| s.into_owned()));
    }

    fn cursor_image(&mut self, _seat: &Seat<Self>, image: CursorImageStatus) {
        self.cursor = image;
        self.send_cursor();
    }
}

impl DataDeviceHandler for State {
    fn data_device_state(&self) -> &DataDeviceState {
        &self.data_device_state
    }

    fn action_choice(&mut self, available: DndAction, preferred: DndAction) -> DndAction {
        let action = smithay::wayland::selection::data_device::default_action_chooser(available, preferred);
        self.toplevel_drag_action(action);
        action
    }
}

impl OutputHandler for State {}

delegate_compositor!(State);
delegate_shm!(State);
delegate_xdg_shell!(State);
delegate_seat!(State);
delegate_output!(State);
delegate_cursor_shape!(State);

impl State {
    /// Send the window's icon (its own, or its app's `.desktop` file's) to
    /// the browser if it changed.
    pub fn refresh_icon(&mut self, id: u32) {
        let Some(w) = self.win(id) else { return };
        if !w.mapped {
            return;
        }
        let (key, icon) = match &w.kind {
            _ if w.icon.is_some() => {
                let icon = w.icon.as_ref().unwrap();
                (icon.key(), icon.image())
            }
            WinKind::Toplevel(t) => {
                let app = toplevel_title(t).1;
                (format!("app:{app}"), crate::icons::for_app(&app))
            }
            WinKind::X11(x) if !x.is_override_redirect() => {
                let class = x.class();
                (format!("app:{class}"), crate::icons::for_app(&class))
            }
            _ => return,
        };
        if w.icon_key.as_deref() == Some(key.as_str()) {
            return;
        }
        let had = self.win_mut(id).unwrap().icon_key.replace(key).is_some();
        let icon = match icon {
            Some(i) => i,
            // None after one: the page forgets it.
            None if had => crate::icons::Icon { mime: "", data: Vec::new() },
            None => return,
        };
        // u8 kind=5 | u32 window id | u8 mime length | mime | image bytes
        let mut msg = vec![5u8];
        msg.extend_from_slice(&id.to_le_bytes());
        msg.push(icon.mime.len() as u8);
        msg.extend_from_slice(icon.mime.as_bytes());
        msg.extend_from_slice(&icon.data);
        let who = self.who_sees(id);
        if self.win(id).is_some_and(|w| w.own_tab == Some(id)) {
            self.desk.send_binary(msg.clone());
        }
        self.viewer(who).send_binary(msg);
    }
}
