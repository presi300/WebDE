//! Pens (tablet-v2): pressure, tilt and the eraser, for apps that take
//! them. The page sends a pen's whole state each time; an app that uses the
//! tablet protocol gets it as a tablet, any other as a mouse, as before.
//!
//! A drag and drop is a mouse's: smithay starts one only for a mouse or a
//! finger. So when an app starts one with its pen, the pen leaves the app and is
//! a mouse until it's lifted.

use std::collections::HashSet;

use serde::Deserialize;
use smithay::backend::input::{ButtonState, TabletToolCapabilities, TabletToolDescriptor, TabletToolType};
use smithay::input::pointer::{ButtonEvent, CursorImageStatus};
use smithay::reexports::wayland_protocols::wp::tablet::zv2::server::zwp_tablet_manager_v2::{self, ZwpTabletManagerV2};
use smithay::reexports::wayland_protocols::wp::tablet::zv2::server::zwp_tablet_seat_v2::ZwpTabletSeatV2;
use smithay::reexports::wayland_protocols::wp::tablet::zv2::server::zwp_tablet_tool_v2::ZwpTabletToolV2;
use smithay::reexports::wayland_protocols::wp::tablet::zv2::server::zwp_tablet_v2::ZwpTabletV2;
use smithay::reexports::wayland_server::backend::ClientId;
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::reexports::wayland_server::{
    Client, DataInit, Dispatch, DisplayHandle, Resource, delegate_dispatch, delegate_global_dispatch,
};
use smithay::utils::{Logical, Point, SERIAL_COUNTER, Serial};
use smithay::wayland::tablet_manager::{
    TabletDescriptor, TabletHandle, TabletManagerState, TabletSeatHandler, TabletSeatTrait, TabletSeatUserData,
    TabletToolHandle, TabletToolUserData, TabletUserData,
};

use crate::session::browser;
use crate::session::messages::In;
use crate::session::state::State;

/// A pen's state, as the page sends it (`x`/`y` like a pointer's motion).
#[derive(Deserialize)]
pub struct Sample {
    pub id: u32,
    x: f64,
    y: f64,
    #[serde(default)]
    dx: f64,
    #[serde(default)]
    dy: f64,
    /// `PointerEvent.buttons`: what's held.
    #[serde(default)]
    buttons: u32,
    /// 0 to 1.
    #[serde(default)]
    pressure: f64,
    /// Degrees from upright, to the right and towards the user.
    #[serde(default)]
    tilt: (f64, f64),
    /// Degrees clockwise around its own axis.
    #[serde(default)]
    twist: f64,
    /// How many ms before the message this was: browsers collect a pen's
    /// movements for a frame and hand them over together.
    #[serde(default)]
    ago: f64,
}

// Bits of `PointerEvent.buttons`.
const TIP: u32 = 1;
const BARREL: u32 = 2;
const BARREL2: u32 = 4;
const ERASER: u32 = 32;
// evdev codes
const BTN_LEFT: u32 = 0x110;
const BTN_RIGHT: u32 = 0x111;
const BTN_MIDDLE: u32 = 0x112;
const BTN_STYLUS: u32 = 0x14b;
const BTN_STYLUS2: u32 = 0x14c;

/// The pen's buttons as an app that knows pens sees them.
const STYLUS: [(u32, u32); 2] = [(BARREL, BTN_STYLUS), (BARREL2, BTN_STYLUS2)];
/// And as a mouse.
const MOUSE: [(u32, u32); 3] = [(TIP | ERASER, BTN_LEFT), (BARREL, BTN_RIGHT), (BARREL2, BTN_MIDDLE)];

/// Older movements than this are put here: no page waits longer.
const MAX_AGO: f64 = 100.0;

#[derive(Default)]
pub struct Pen {
    /// Apps that asked for tablets.
    users: HashSet<ClientId>,
    /// How the pen reaches the app it's over now.
    way: Way,
    /// What was held at the last message.
    buttons: u32,
    last_time: u32,
}

#[derive(Default)]
enum Way {
    /// No pen.
    #[default]
    Away,
    Mouse,
    Tablet {
        tool: TabletToolHandle,
        eraser: bool,
        surface: WlSurface,
        offset: Point<f64, Logical>,
        /// Its tip touches: it stays with the surface it went down on.
        down: bool,
        /// Of the last touch: what an app starts a drag with.
        serial: Serial,
    },
}

fn tool(state: &mut State, eraser: bool) -> TabletToolHandle {
    let desc = TabletToolDescriptor {
        tool_type: if eraser { TabletToolType::Eraser } else { TabletToolType::Pen },
        hardware_serial: 0,
        hardware_id_wacom: 0,
        capabilities: TabletToolCapabilities::PRESSURE | TabletToolCapabilities::TILT | TabletToolCapabilities::ROTATION,
    };
    let dh = state.dh.clone();
    state.seat.tablet_seat().add_tool(state, &dh, &desc)
}

fn tablet(state: &State) -> TabletHandle {
    let desc = TabletDescriptor { name: "WebDE pen".into(), usb_id: None, syspath: None };
    state.seat.tablet_seat().add_tablet::<State>(&state.dh, &desc)
}

impl State {
    /// The pen moved, or what's held on it changed.
    pub fn pen(&mut self, s: Sample) {
        self.user_activity();
        let (tip, buttons) = (s.buttons & (TIP | ERASER) != 0 || (s.buttons != 0 && s.pressure > 0.0), s.buttons);
        let over = match &self.pen.way {
            Way::Tablet { surface, offset, down: true, .. } if surface.is_alive() => Some((surface.clone(), *offset)),
            _ => self.win(s.id).and_then(|w| browser::surface_at(w.surface(), s.x, s.y)),
        };
        // A click or drag that began as a mouse's stays one.
        let takes = over.filter(|(surface, _)| {
            self.pointer.buttons.is_empty() && surface.client().is_some_and(|c| self.pen.users.contains(&c.id()))
        });
        let Some((surface, offset)) = takes else {
            return self.pen_as_mouse(&s);
        };
        if !matches!(self.pen.way, Way::Tablet { .. }) {
            // Not the mouse's any more, whether it was the pen or a mouse.
            browser::handle_msg(self, self.who_points(), In::Leave);
        }
        browser::raise_x11_under_pointer(self, s.id);

        // Only touching tells which end it is, so it stays that end until
        // the other one touches.
        let (was_down, eraser, mut touched) = match &self.pen.way {
            Way::Tablet { eraser, down, serial, .. } => (*down, if tip && !down { buttons & ERASER != 0 } else { *eraser }, *serial),
            _ => (false, buttons & ERASER != 0, 0.into()),
        };
        let time = self.time().saturating_sub(s.ago.clamp(0.0, MAX_AGO) as u32).max(self.pen.last_time);
        self.pen.last_time = time;
        if let Way::Tablet { tool, eraser: old, .. } = &self.pen.way
            && *old != eraser {
            tool.proximity_out(time);
            self.pen.way = Way::Away;
        }
        let tablet = tablet(self);
        let tool = tool(self, eraser);
        let entered = matches!(&self.pen.way, Way::Tablet { surface: s, .. } if *s == surface);
        let at = Point::from((s.x, s.y));
        let serial = SERIAL_COUNTER.next_serial();
        let focus = Some((surface.clone(), offset));
        if !entered {
            // (Arriving says where, but not how hard or at what angle.)
            tool.motion(at, focus.clone(), &tablet, serial, time);
        }
        tool.pressure(if tip { s.pressure.clamp(0.0, 1.0) } else { 0.0 });
        tool.tilt((s.tilt.0.clamp(-90.0, 90.0), s.tilt.1.clamp(-90.0, 90.0)));
        tool.rotation(s.twist);
        tool.motion(at, focus, &tablet, serial, time);
        if tip && !was_down {
            self.layer_click(Some(s.id));
            touched = SERIAL_COUNTER.next_serial();
            tool.tip_down(touched, time);
        } else if was_down && !tip {
            tool.tip_up(time);
        }
        for (bit, code) in STYLUS {
            if (buttons ^ self.pen.buttons) & bit != 0 {
                let st = if buttons & bit != 0 { ButtonState::Pressed } else { ButtonState::Released };
                tool.button(code, st, SERIAL_COUNTER.next_serial(), time);
            }
        }
        self.pen.buttons = buttons;
        self.pen.way = Way::Tablet { tool, eraser, surface, offset, down: tip, serial: touched };
    }

    fn pen_as_mouse(&mut self, s: &Sample) {
        if matches!(self.pen.way, Way::Tablet { .. }) {
            self.pen_away();
        }
        self.pen.way = Way::Mouse;
        browser::handle_msg(self, self.who_sees(s.id), In::Motion { id: s.id, x: s.x, y: s.y, dx: s.dx, dy: s.dy });
        let was = std::mem::replace(&mut self.pen.buttons, s.buttons);
        for (bits, button) in MOUSE {
            let pressed = s.buttons & bits != 0;
            if pressed != (was & bits != 0) {
                browser::handle_msg(self, self.who_points(), In::Button { button, pressed });
            }
        }
    }

    /// An app starts a drag with this serial. If it's the pen's touch, the
    /// pen is a mouse with its button held from here on.
    pub fn pen_drags(&mut self, with: Serial) {
        let surface = match &self.pen.way {
            Way::Tablet { surface, down: true, serial, .. } if *serial == with => surface.clone(),
            _ => return,
        };
        let held = self.pen.buttons;
        self.pen_away();
        self.pen.way = Way::Mouse;
        self.pen.buttons = held;
        // Whose page shows the drag.
        self.pointer.win = self.win_for_surface(&surface);
        self.pointer.buttons.insert(BTN_LEFT);
        // (The pointer isn't over anything, so no app hears of this press.)
        let time = self.time();
        self.seat.get_pointer().unwrap().button(self, &ButtonEvent { serial: with, time, button: BTN_LEFT, state: ButtonState::Pressed });
    }

    /// Nothing is held on the pen any more (the page lost track of it, or
    /// saw it let go over something else).
    pub fn pen_release(&mut self) {
        let time = self.time().max(self.pen.last_time);
        let held = std::mem::take(&mut self.pen.buttons);
        // (As a mouse, its buttons are let go with the mouse's.)
        if let Way::Tablet { tool, down, .. } = &mut self.pen.way {
            if std::mem::take(down) {
                tool.tip_up(time);
            }
            for (bit, code) in STYLUS {
                if held & bit != 0 {
                    tool.button(code, ButtonState::Released, SERIAL_COUNTER.next_serial(), time);
                }
            }
        }
    }

    /// The pen left the window, or the screen.
    pub fn pen_away(&mut self) {
        self.pen_release();
        let time = self.time().max(self.pen.last_time);
        match std::mem::take(&mut self.pen.way) {
            Way::Tablet { tool, .. } => tool.proximity_out(time),
            Way::Mouse => browser::handle_msg(self, self.who_points(), In::Leave),
            Way::Away => {}
        }
    }
}

impl TabletSeatHandler for State {
    fn tablet_tool_image(&mut self, _tool: &TabletToolDescriptor, image: CursorImageStatus) {
        self.cursor = image;
        self.send_cursor();
    }
}

// Smithay doesn't say which apps asked for tablets, and the others need a
// mouse: the request is noted on its way to it.
impl Dispatch<ZwpTabletManagerV2, ()> for State {
    fn request(
        state: &mut State,
        client: &Client,
        manager: &ZwpTabletManagerV2,
        request: zwp_tablet_manager_v2::Request,
        data: &(),
        dh: &DisplayHandle,
        init: &mut DataInit<'_, State>,
    ) {
        if matches!(request, zwp_tablet_manager_v2::Request::GetTabletSeat { .. }) {
            state.pen.users.insert(client.id());
        }
        <TabletManagerState as Dispatch<ZwpTabletManagerV2, (), State>>::request(state, client, manager, request, data, dh, init);
    }
}

delegate_global_dispatch!(State: [ZwpTabletManagerV2: ()] => TabletManagerState);
delegate_dispatch!(State: [ZwpTabletSeatV2: TabletSeatUserData] => TabletManagerState);
delegate_dispatch!(State: [ZwpTabletV2: TabletUserData] => TabletManagerState);
delegate_dispatch!(State: [ZwpTabletToolV2: TabletToolUserData] => TabletManagerState);
