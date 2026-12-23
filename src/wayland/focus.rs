//! Keyboard focus target: a Wayland surface or an X11 window.
//!
//! X11 windows need their own focus handling (the X server has to be told
//! which window has input focus), which smithay's `X11Surface` does in its
//! `KeyboardTarget` impl; this enum just dispatches to the right one.

use std::borrow::Cow;

use smithay::backend::input::KeyState;
use smithay::input::Seat;
use smithay::input::keyboard::{KeyboardTarget, KeysymHandle, ModifiersState};
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::utils::{IsAlive, Serial};
use smithay::wayland::seat::WaylandFocus;
use smithay::xwayland::X11Surface;

use crate::session::state::State;

#[derive(Debug, Clone, PartialEq)]
pub enum KbFocus {
    Wayland(WlSurface),
    X11(X11Surface),
}

impl IsAlive for KbFocus {
    fn alive(&self) -> bool {
        match self {
            KbFocus::Wayland(s) => s.alive(),
            KbFocus::X11(x) => x.alive(),
        }
    }
}

impl WaylandFocus for KbFocus {
    fn wl_surface(&self) -> Option<Cow<'_, WlSurface>> {
        match self {
            KbFocus::Wayland(s) => Some(Cow::Borrowed(s)),
            KbFocus::X11(x) => x.wl_surface().map(Cow::Owned),
        }
    }
}

macro_rules! dispatch {
    ($self:ident, $t:ident => $e:expr) => {
        match $self {
            KbFocus::Wayland($t) => $e,
            KbFocus::X11($t) => $e,
        }
    };
}

impl KeyboardTarget<State> for KbFocus {
    fn enter(&self, seat: &Seat<State>, data: &mut State, keys: Vec<KeysymHandle<'_>>, serial: Serial) {
        dispatch!(self, t => KeyboardTarget::enter(t, seat, data, keys, serial));
        // The X server hears of its focus from us as the window manager, and of keys from us as the
        // compositor: two connections, read in any order. A key that overtakes the focus is lost,
        // so wait until the focus has moved (this asks the server something).
        if let KbFocus::X11(x) = self {
            let _ = x.get_client_pid();
        }
    }

    fn leave(&self, seat: &Seat<State>, data: &mut State, serial: Serial) {
        dispatch!(self, t => KeyboardTarget::leave(t, seat, data, serial))
    }

    fn key(
        &self,
        seat: &Seat<State>,
        data: &mut State,
        key: KeysymHandle<'_>,
        state: KeyState,
        serial: Serial,
        time: u32,
    ) {
        dispatch!(self, t => KeyboardTarget::key(t, seat, data, key, state, serial, time))
    }

    fn modifiers(&self, seat: &Seat<State>, data: &mut State, modifiers: ModifiersState, serial: Serial) {
        dispatch!(self, t => KeyboardTarget::modifiers(t, seat, data, modifiers, serial))
    }
}
