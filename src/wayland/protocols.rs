//! Handlers for the smaller protocols: decorations, GPU buffers, primary
//! selection, activation, viewporter and fractional scaling.

use std::time::Duration;

use serde_json::json;
use smithay::backend::allocator::dmabuf::Dmabuf;
use smithay::reexports::wayland_protocols::xdg::decoration::zv1::server::zxdg_toplevel_decoration_v1::Mode as DecorationMode;
use smithay::reexports::wayland_protocols_misc::server_decoration::server::org_kde_kwin_server_decoration::{
    Mode as KdeMode, OrgKdeKwinServerDecoration,
};
use smithay::reexports::wayland_server::WEnum;
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::wayland::compositor::with_states;
use smithay::wayland::dmabuf::{DmabufGlobal, DmabufHandler, DmabufState, ImportNotifier};
use smithay::wayland::fractional_scale::{FractionalScaleHandler, with_fractional_scale};
use smithay::wayland::selection::primary_selection::{PrimarySelectionHandler, PrimarySelectionState};
use smithay::wayland::shell::kde::decoration::{KdeDecorationHandler, KdeDecorationState};
use smithay::wayland::shell::xdg::ToplevelSurface;
use smithay::wayland::shell::xdg::decoration::XdgDecorationHandler;
use smithay::wayland::xdg_activation::{XdgActivationHandler, XdgActivationState, XdgActivationToken, XdgActivationTokenData};
use smithay::{
    delegate_dmabuf, delegate_fractional_scale, delegate_kde_decoration, delegate_primary_selection,
    delegate_viewporter, delegate_xdg_activation, delegate_xdg_decoration,
};

use crate::session::state::State;

// ------------------------------------------------------------ decorations
//
// Clients that support it get server-side decorations, i.e. the browser's
// title bar. Clients that ask for client-side decorations (or never use a
// decoration protocol, like GTK with a headerbar) draw their own, and the
// browser then draws no frame at all, so there's never a double title bar.

impl XdgDecorationHandler for State {
    fn new_decoration(&mut self, toplevel: ToplevelSurface) {
        toplevel.with_pending_state(|s| s.decoration_mode = Some(DecorationMode::ServerSide));
        self.set_ssd(toplevel.wl_surface(), true);
    }

    fn request_mode(&mut self, toplevel: ToplevelSurface, mode: DecorationMode) {
        toplevel.with_pending_state(|s| s.decoration_mode = Some(mode));
        self.set_ssd(toplevel.wl_surface(), mode == DecorationMode::ServerSide);
        if toplevel.is_initial_configure_sent() {
            toplevel.send_configure();
        }
    }

    fn unset_mode(&mut self, toplevel: ToplevelSurface) {
        // "No preference": we prefer server side.
        XdgDecorationHandler::request_mode(self, toplevel, DecorationMode::ServerSide);
    }
}

/// org_kde_kwin_server_decoration: older protocol, used by GTK3 (for windows
/// without a headerbar), Qt5 and some others.
impl KdeDecorationHandler for State {
    fn kde_decoration_state(&self) -> &KdeDecorationState {
        &self.kde_decoration_state
    }

    fn new_decoration(&mut self, surface: &WlSurface, _decoration: &OrgKdeKwinServerDecoration) {
        // The default mode we advertise is Server.
        self.set_ssd(surface, true);
    }

    fn request_mode(&mut self, surface: &WlSurface, decoration: &OrgKdeKwinServerDecoration, mode: WEnum<KdeMode>) {
        if let WEnum::Value(mode) = mode {
            decoration.mode(mode);
            self.set_ssd(surface, mode == KdeMode::Server);
        }
    }

    fn release(&mut self, _decoration: &OrgKdeKwinServerDecoration, surface: &WlSurface) {
        self.set_ssd(surface, false);
    }
}

// ------------------------------------------------------------ GPU buffers

impl DmabufHandler for State {
    fn dmabuf_state(&mut self) -> &mut DmabufState {
        &mut self.dmabuf_state
    }

    fn dmabuf_imported(&mut self, _global: &DmabufGlobal, dmabuf: Dmabuf, notifier: ImportNotifier) {
        if self.gpu.as_mut().is_some_and(|g| g.can_import(&dmabuf)) {
            let _ = notifier.successful::<State>();
        } else {
            notifier.failed();
        }
    }
}

// ------------------------------------------------------ primary selection
// (middle-click paste between host apps)

impl PrimarySelectionHandler for State {
    fn primary_selection_state(&self) -> &PrimarySelectionState {
        &self.primary_selection_state
    }
}

// ------------------------------------------------------------ activation
// Lets apps raise their windows, e.g. a running app asked to open a file,
// or a launcher handing focus to the app it started. Only when the user
// asked for it: apps also ask on their own (a chat app on each new
// message), which would pull minimized windows back up. As in KWin and
// GNOME, a request counts when its token comes from the user's input in
// the window that has the keyboard (since it got it), when WebDE made it
// for something the user did in the page (started the app, clicked its
// notification or tray item), or when the request follows such a click
// (for apps that don't use the token they're told over D-Bus).

/// Older tokens are ignored: a request that late isn't the user's.
const TOKEN_MAX_AGE: Duration = Duration::from_secs(10);
/// How long after a click on a notification or tray item the app may
/// raise itself: enough for an app that has to start up first, short
/// enough that a later message doesn't count.
const SHELL_CLICK_GRACE: Duration = Duration::from_secs(5);

impl State {
    /// A token for an app the user has just asked for in the page, to bring
    /// its window to the front with.
    pub fn activation_token(&mut self) -> String {
        // (Smithay keeps every token until told otherwise.)
        self.activation_state.retain_tokens(|_, data| data.timestamp.elapsed() < TOKEN_MAX_AGE);
        self.activation_state.create_external_token(None).0.to_string()
    }

    /// The user clicked an app's notification or tray item: the app may
    /// raise its window for a while, also without the token this gives.
    pub fn shell_clicked(&mut self) -> String {
        self.shell_click = Some(std::time::Instant::now());
        self.activation_token()
    }
}

impl XdgActivationHandler for State {
    fn activation_state(&mut self) -> &mut XdgActivationState {
        &mut self.activation_state
    }

    fn request_activation(&mut self, _token: XdgActivationToken, data: XdgActivationTokenData, surface: WlSurface) {
        let Some(id) = self.win_for_surface(&surface) else { return };
        if data.timestamp.elapsed() >= TOKEN_MAX_AGE {
            tracing::debug!("window {id}: activation refused (token too old)");
            return;
        }
        // One of ours (activation_token): apps' own name the app.
        let ours = data.client_id.is_none();
        // The token was made for input since the keyboard focus last changed.
        // (A session has one seat.)
        let enter = self.seat.get_keyboard().and_then(|k| k.last_enter());
        let from_input = data.serial.as_ref().zip(enter).is_some_and(|((serial, _), enter)| serial.is_no_older_than(&enter));
        let after_click = self.shell_click.is_some_and(|c| data.timestamp >= c && data.timestamp.duration_since(c) < SHELL_CLICK_GRACE);
        if ours || from_input || after_click {
            self.send_about(id, json!({"t": "activate", "id": id}));
        } else {
            tracing::debug!("window {id}: activation refused (not asked for by the user)");
        }
    }
}

// ------------------------------------------------- fractional scale (HiDPI)

impl FractionalScaleHandler for State {
    fn new_fractional_scale(&mut self, surface: WlSurface) {
        let scale = self.viewer_of(&surface).output_scale();
        with_states(&surface, |states| with_fractional_scale(states, |fs| fs.set_preferred_scale(scale)));
    }
}

delegate_xdg_decoration!(State);
delegate_kde_decoration!(State);
delegate_dmabuf!(State);

impl smithay::wayland::drm_syncobj::DrmSyncobjHandler for State {
    fn drm_syncobj_state(&mut self) -> Option<&mut smithay::wayland::drm_syncobj::DrmSyncobjState> {
        self.syncobj_state.as_mut()
    }
}
smithay::delegate_drm_syncobj!(State);
delegate_primary_selection!(State);
delegate_xdg_activation!(State);

/// Windows of one app belonging to another's (a portal's dialog to the
/// window that asked); the parent then changes as with any dialog
/// (`XdgShellHandler::parent_changed`).
impl smithay::wayland::xdg_foreign::XdgForeignHandler for State {
    fn xdg_foreign_state(&mut self) -> &mut smithay::wayland::xdg_foreign::XdgForeignState {
        &mut self.xdg_foreign_state
    }
}
smithay::delegate_xdg_foreign!(State);
delegate_fractional_scale!(State);
delegate_viewporter!(State);
smithay::delegate_single_pixel_buffer!(State);
smithay::delegate_alpha_modifier!(State);
