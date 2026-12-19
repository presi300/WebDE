//! Smaller protocols that map onto something the browser can do: idle
//! inhibit (Screen Wake Lock) and idle notify (browser input activity),
//! dialogs (modality), keyboard shortcut inhibitors (Keyboard Lock in
//! fullscreen) and the system bell, plus the globals for pointer
//! constraints (see pointer.rs), touchpad gestures (browser.rs), pens
//! (pen.rs) and X11 keyboard grabs (xwayland.rs).

use std::collections::HashSet;

use serde_json::json;
use smithay::reexports::calloop::LoopHandle;
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::reexports::wayland_server::{DisplayHandle, Resource};
use smithay::wayland::idle_inhibit::{IdleInhibitHandler, IdleInhibitManagerState};
use smithay::wayland::idle_notify::{IdleNotifierHandler, IdleNotifierState};
use smithay::wayland::keyboard_shortcuts_inhibit::{
    KeyboardShortcutsInhibitHandler, KeyboardShortcutsInhibitState, KeyboardShortcutsInhibitor,
};
use smithay::wayland::pointer_constraints::PointerConstraintsState;
use smithay::wayland::pointer_gestures::PointerGesturesState;
use smithay::wayland::relative_pointer::RelativePointerManagerState;
use smithay::wayland::shell::xdg::ToplevelSurface;
use smithay::wayland::shell::xdg::dialog::{XdgDialogHandler, XdgDialogState};
use smithay::wayland::tablet_manager::TabletManagerState;
use smithay::wayland::xdg_system_bell::{XdgSystemBellHandler, XdgSystemBellState};
use smithay::wayland::xwayland_keyboard_grab::XWaylandKeyboardGrabState;
use smithay::{
    delegate_idle_inhibit, delegate_idle_notify, delegate_keyboard_shortcuts_inhibit,
    delegate_pointer_gestures, delegate_xdg_dialog, delegate_xdg_system_bell,
};

use crate::session::state::State;

/// Protocol state for this module.
pub struct Extras {
    pub idle_notifier: IdleNotifierState<State>,
    pub shortcuts_inhibit: KeyboardShortcutsInhibitState,
    /// Surfaces asking that the screen not blank (video players…).
    pub idle_inhibitors: HashSet<WlSurface>,
    /// An app asked through the Inhibit portal.
    pub portal_inhibit: bool,
    // Globals that need no further access.
    _globals: (
        IdleInhibitManagerState,
        XdgDialogState,
        XdgSystemBellState,
        PointerConstraintsState,
        RelativePointerManagerState,
        PointerGesturesState,
        TabletManagerState,
        XWaylandKeyboardGrabState,
    ),
}

impl Extras {
    pub fn new(dh: &DisplayHandle, handle: LoopHandle<'static, State>) -> Extras {
        Extras {
            idle_notifier: IdleNotifierState::new(dh, handle),
            shortcuts_inhibit: KeyboardShortcutsInhibitState::new::<State>(dh),
            idle_inhibitors: HashSet::new(),
            portal_inhibit: false,
            _globals: (
                IdleInhibitManagerState::new::<State>(dh),
                XdgDialogState::new::<State>(dh),
                XdgSystemBellState::new::<State>(dh),
                PointerConstraintsState::new::<State>(dh),
                RelativePointerManagerState::new::<State>(dh),
                PointerGesturesState::new::<State>(dh),
                TabletManagerState::new::<State>(dh),
                XWaylandKeyboardGrabState::new::<State>(dh),
            ),
        }
    }
}

impl State {
    /// Input arrived from the browser: the user is active.
    pub fn user_activity(&mut self) {
        let seat = self.seat.clone();
        self.extras.idle_notifier.notify_activity(&seat);
    }

    pub fn set_portal_inhibit(&mut self, on: bool) {
        self.extras.portal_inhibit = on;
        self.update_idle_inhibit();
    }

    /// Also for a page that just connected.
    pub fn update_idle_inhibit(&mut self) {
        self.extras.idle_inhibitors.retain(|s| s.is_alive());
        let on = !self.extras.idle_inhibitors.is_empty() || self.extras.portal_inhibit;
        self.extras.idle_notifier.set_is_inhibited(on);
        // The page keeps the (browser's) screen awake with the Wake Lock API.
        self.send_json(json!({"t": "wake_lock", "on": on}));
    }
}

impl IdleNotifierHandler for State {
    fn idle_notifier_state(&mut self) -> &mut IdleNotifierState<Self> {
        &mut self.extras.idle_notifier
    }
}

impl IdleInhibitHandler for State {
    fn inhibit(&mut self, surface: WlSurface) {
        self.extras.idle_inhibitors.insert(surface);
        self.update_idle_inhibit();
    }

    fn uninhibit(&mut self, surface: WlSurface) {
        self.extras.idle_inhibitors.remove(&surface);
        self.update_idle_inhibit();
    }
}

impl KeyboardShortcutsInhibitHandler for State {
    fn keyboard_shortcuts_inhibit_state(&mut self) -> &mut KeyboardShortcutsInhibitState {
        &mut self.extras.shortcuts_inhibit
    }

    fn new_inhibitor(&mut self, inhibitor: KeyboardShortcutsInhibitor) {
        // The browser's own shortcuts can only be captured while the page
        // is fullscreen (Keyboard Lock), which the page does. The shell's
        // keep working all the same: they're the way out of a full-screen
        // app.
        inhibitor.activate();
    }
}

impl XdgDialogHandler for State {
    fn modal_changed(&mut self, toplevel: ToplevelSurface, is_modal: bool) {
        if let Some(id) = self.win_for_surface(toplevel.wl_surface()) {
            self.send_to(id, json!({"t": "modal", "id": id, "on": is_modal}));
        }
    }
}

impl XdgSystemBellHandler for State {
    fn ring(&mut self, surface: Option<WlSurface>) {
        let id = surface.and_then(|s| self.win_for_surface(&s));
        self.send_json(json!({"t": "bell", "id": id}));
    }
}

delegate_idle_inhibit!(State);
delegate_idle_notify!(State);
delegate_keyboard_shortcuts_inhibit!(State);
delegate_pointer_gestures!(State);
delegate_xdg_dialog!(State);
delegate_xdg_system_bell!(State);
