//! Drag and drop between X11 apps and the rest: Wayland apps, and files from
//! the browser's device.
//!
//! X11 apps drag among themselves without us (the XDND protocol: messages
//! from the one's window to the other's). Smithay 0.7 has nothing for drags
//! that leave them, so this is an X11 client of our own that takes the other
//! side's part. (Smithay's next release does this itself: this file can go
//! then.)
//!
//! *From an X11 app* (`FromX`). It has a drag on when it takes the
//! `XdndSelection` with a button held. It looks for what's under the pointer
//! among X11's windows only, so over anything else an invisible window of
//! ours covers X11's screen, and it talks to that. What it says goes on to
//! the Wayland app as an ordinary data offer. The app needs the pointer's
//! moves all along: it gets them in its own window's coordinates, as
//! while any button is held. (With a finger, it gets a mouse's as well: GTK 3
//! begins a drag with either, but goes on with a mouse's only.)
//!
//! *To an X11 app* (`ToX`), from a Wayland app or the browser. Smithay runs
//! the drag, and here we play the X11 app dragging. Smithay knows of no X11
//! app that could take a drop, and tells the Wayland app it was cancelled as
//! soon as the button is released; the app may then throw the data away. So
//! the release is kept from smithay (`Held`) until the X11 app has it all.

use std::os::fd::{AsFd, OwnedFd};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde_json::json;
use smithay::backend::input::{ButtonState, TouchSlot};
use smithay::input::pointer::{ButtonEvent, MotionEvent};
use smithay::input::touch::UpEvent;
use smithay::reexports::calloop::RegistrationToken;
use smithay::reexports::calloop::channel::{Event as ChannelEvent, channel};
use smithay::reexports::calloop::timer::{TimeoutAction, Timer};
use smithay::reexports::wayland_server::protocol::wl_data_device::WlDataDevice;
use smithay::reexports::wayland_server::protocol::wl_data_device_manager::DndAction;
use smithay::reexports::wayland_server::protocol::wl_data_offer::{self, WlDataOffer};
use smithay::reexports::wayland_server::protocol::wl_data_source;
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::reexports::wayland_server::{Client, DataInit, Dispatch, DisplayHandle, Resource};
use smithay::utils::x11rb::X11Source;
use smithay::utils::{Logical, Point, SERIAL_COUNTER};
use smithay::wayland::selection::data_device::{default_action_chooser, with_source_metadata};
use x11rb::connection::{Connection, RequestConnection};
use x11rb::errors::ReplyOrIdError;
use x11rb::protocol::Event;
use x11rb::protocol::xfixes::{ConnectionExt as _, SelectionEventMask};
use x11rb::protocol::xproto::{
    Atom, AtomEnum, ClientMessageEvent, ConfigureWindowAux, ConnectionExt as _, CreateWindowAux, EventMask, PropMode, Property, SELECTION_NOTIFY_EVENT,
    SelectionNotifyEvent, SelectionRequestEvent, StackMode, Timestamp, Window, WindowClass,
};
use x11rb::rust_connection::RustConnection;
use x11rb::wrapper::ConnectionExt as _;

use crate::session::state::State;
use crate::wayland::clipboard::read_all;
use crate::wayland::dnd::{AppDrag, BTN_LEFT, write_pipe};

/// The version of XDND we speak, and the oldest that says what's done with
/// the data.
const VERSION: u32 = 5;
const OLDEST_VERSION: u32 = 2;

/// The covering window's sides: the most X allows, so it's over any screen.
const EVERYWHERE: u16 = i16::MAX as u16;

/// How long an app gets to answer a drop. The next drag can't start before
/// that, so it isn't much; reading what was dropped may take longer.
const ANSWER_TIME: Duration = Duration::from_secs(5);

/// A Wayland app that was told its drop is done throws its data source away.
/// It gets this long to, before smithay tells it of a cancelled drag; looked
/// at this often.
const TIDY_TIME: Duration = Duration::from_millis(500);
const TIDY_LOOK_EVERY: Duration = Duration::from_millis(10);

const UTF8_TEXT: &str = "text/plain;charset=utf-8";

x11rb::atom_manager! {
    Atoms: AtomsCookie {
        XdndSelection, XdndAware, XdndProxy, XdndTypeList,
        XdndEnter, XdndPosition, XdndStatus, XdndLeave, XdndDrop, XdndFinished,
        XdndActionCopy, XdndActionMove,
        TARGETS, INCR, _NET_CLIENT_LIST_STACKING,
        FILES: b"text/uri-list",
        // Where apps put what's read from them: one each, at the same time.
        PLACE_1: b"_WEBDE_DND_1", PLACE_2: b"_WEBDE_DND_2", PLACE_3: b"_WEBDE_DND_3", PLACE_4: b"_WEBDE_DND_4",
        PLACE_5: b"_WEBDE_DND_5", PLACE_6: b"_WEBDE_DND_6", PLACE_7: b"_WEBDE_DND_7", PLACE_8: b"_WEBDE_DND_8",
    }
}

impl Atoms {
    fn places(&self) -> [Atom; 8] {
        [self.PLACE_1, self.PLACE_2, self.PLACE_3, self.PLACE_4, self.PLACE_5, self.PLACE_6, self.PLACE_7, self.PLACE_8]
    }

    /// (XDND has more kinds; a copy is what's always allowed.)
    fn action(&self, atom: Atom) -> DndAction {
        if atom == self.XdndActionMove { DndAction::Move } else { DndAction::Copy }
    }

    fn of_action(&self, action: DndAction) -> Atom {
        if action.contains(DndAction::Copy) {
            self.XdndActionCopy
        } else if action.contains(DndAction::Move) {
            self.XdndActionMove
        } else {
            x11rb::NONE
        }
    }
}

/// Our connection to X, and the drag that goes through it.
pub struct Bridge {
    conn: Arc<RustConnection>,
    atoms: Atoms,
    root: Window,
    /// Our window: what X11 apps talk to, and what covers the screen.
    window: Window,
    covers: bool,
    events: Option<RegistrationToken>,
    from: Option<FromX>,
    to: Option<ToX>,
    reads: Vec<Read>,
}

/// An X11 app's drag.
struct FromX {
    /// Its window, and the X one that has the data.
    window: u32,
    owner: Window,
    finger: Option<TouchSlot>,
    /// Where the pointer is on the desktop.
    at: Point<f64, Logical>,
    /// The Wayland surface under the pointer, and where on it.
    over: Option<(WlSurface, Point<f64, Logical>)>,
    /// What the app told our window, while it finds that one under the pointer.
    entered: Option<Entered>,
    target: Option<Target>,
    /// The files couldn't be read as the drag began: some apps only give
    /// them for the time of a message of theirs.
    files_unread: bool,
    released: bool,
    dropped: bool,
    /// Tells `offer_dragged` that it's over.
    over_for_page: Arc<AtomicBool>,
}

struct Entered {
    from: Window,
    types: Vec<(String, Atom)>,
    time: Timestamp,
    wants: DndAction,
}

/// The Wayland app under an X11 app's drag.
struct Target {
    surface: WlSurface,
    devices: Vec<WlDataDevice>,
    offers: Vec<WlDataOffer>,
    accepted: bool,
    /// What it can do with the data, would rather do, and will.
    can: DndAction,
    prefers: DndAction,
    chosen: DndAction,
}

/// Data being read from an X11 app, and who it's for.
struct Read {
    kind: Atom,
    place: Atom,
    to: OwnedFd,
    data: Vec<u8>,
    /// It comes in pieces.
    pieces: bool,
    /// It's for the page's download.
    for_page: bool,
}

/// A drag over X11 windows from elsewhere.
#[derive(Default)]
struct ToX {
    over: Option<Over>,
    held: Option<Held>,
    dropped: bool,
    /// What the browser dropped, by type.
    goods: Option<Vec<(String, String)>>,
}

/// The X11 window under such a drag.
struct Over {
    id: u32,
    window: Window,
    /// Who gets its messages: itself, or a window it named for that.
    to: Window,
    /// 0: it takes no drops.
    version: u32,
    action: Atom,
    /// In X's pixels.
    at: (i32, i32),
    /// The app hasn't answered to the last place yet; the pointer moved since.
    waiting: bool,
    moved: bool,
    accepted: bool,
}

/// The release that ends a drag.
#[derive(Clone, Copy)]
pub enum Held {
    Button(u32),
    Finger(TouchSlot),
}

/// Connect to Xwayland's new server. On a thread, as Xwayland may be waiting
/// for us.
pub fn start(state: &State, display: u32) {
    let (tx, rx) = channel();
    std::thread::spawn(move || match connect(display) {
        Ok(bridge) => drop(tx.send(bridge)),
        Err(e) => tracing::warn!("no drag and drop between X11 apps and others: {e}"),
    });
    let _ = state.loop_handle.insert_source(rx, |event, _, state| {
        let ChannelEvent::Msg(mut bridge) = event else { return };
        let source = X11Source::new(bridge.conn.clone(), bridge.window, bridge.atoms.INCR);
        let inserted = state.loop_handle.insert_source(source, |event, _, state| {
            if let ChannelEvent::Msg(event) = event
                && let Err(e) = state.x11_drag_event(event) {
                tracing::warn!("X11 drag and drop: {e}");
            }
        });
        match inserted {
            Ok(token) => bridge.events = Some(token),
            Err(e) => return tracing::warn!("no drag and drop between X11 apps and others: {e}"),
        }
        state.stop_x11_drags();
        state.xdnd = Some(bridge);
    });
}

fn connect(display: u32) -> Result<Bridge, Box<dyn std::error::Error + Send + Sync>> {
    let (conn, screen) = x11rb::connect(Some(&format!(":{display}")))?;
    let root = conn.setup().roots[screen].root;
    let atoms = Atoms::new(&conn)?.reply()?;
    conn.xfixes_query_version(5, 0)?.reply()?;
    conn.prefetch_maximum_request_bytes();
    let window = conn.generate_id()?;
    // Input only: it has no picture, so Xwayland makes no surface for it,
    // and it never becomes a window on the desktop.
    let aux = CreateWindowAux::new().override_redirect(1).event_mask(EventMask::PROPERTY_CHANGE | EventMask::STRUCTURE_NOTIFY);
    conn.create_window(0, window, root, 0, 0, EVERYWHERE, EVERYWHERE, 0, WindowClass::INPUT_ONLY, x11rb::COPY_FROM_PARENT, &aux)?.check()?;
    conn.change_property32(PropMode::REPLACE, window, atoms.XdndAware, AtomEnum::ATOM, &[VERSION])?;
    conn.change_property8(PropMode::REPLACE, window, AtomEnum::WM_NAME, AtomEnum::STRING, b"WebDE drag and drop")?;
    let changes = SelectionEventMask::SET_SELECTION_OWNER | SelectionEventMask::SELECTION_WINDOW_DESTROY | SelectionEventMask::SELECTION_CLIENT_CLOSE;
    conn.xfixes_select_selection_input(window, atoms.XdndSelection, changes)?.check()?;
    Ok(Bridge { conn: Arc::new(conn), atoms, root, window, covers: false, events: None, from: None, to: None, reads: Vec::new() })
}

type Done = Result<(), ReplyOrIdError>;

impl Bridge {
    fn tell(&self, to: Window, about: Window, message: Atom, data: [u32; 5]) -> Done {
        self.conn.send_event(false, to, EventMask::NO_EVENT, ClientMessageEvent::new(32, about, message, data))?;
        Ok(self.conn.flush()?)
    }

    /// Cover X11's screen with our window, or stop.
    fn cover(&mut self, on: bool) -> Done {
        if self.covers == on {
            return Ok(());
        }
        self.covers = on;
        if on {
            self.conn.configure_window(self.window, &ConfigureWindowAux::new().stack_mode(StackMode::ABOVE))?;
            self.conn.map_window(self.window)?;
        } else {
            self.conn.unmap_window(self.window)?;
        }
        // Chromium looks for windows in the window manager's list.
        let list = self.atoms._NET_CLIENT_LIST_STACKING;
        let now = self.conn.get_property(false, self.root, list, AtomEnum::WINDOW, 0, u32::MAX / 4)?.reply()?;
        let mut windows: Vec<u32> = now.value32().into_iter().flatten().filter(|&w| w != self.window).collect();
        windows.extend(on.then_some(self.window));
        self.conn.change_property32(PropMode::REPLACE, self.root, list, AtomEnum::WINDOW, &windows)?;
        Ok(self.conn.flush()?)
    }

    // ------------------------------------------------------ from an X11 app

    /// Ask the app dragging for its data. `to` is closed without any if it
    /// has none.
    fn read(&mut self, kind: Atom, time: Timestamp, to: OwnedFd, for_page: bool) -> Done {
        let place = self.atoms.places().into_iter().find(|p| self.reads.iter().all(|r| r.place != *p));
        let Some(place) = place else {
            tracing::debug!("an X11 app's drag is read too often at once");
            return Ok(());
        };
        self.conn.convert_selection(self.window, self.atoms.XdndSelection, kind, place, time)?;
        self.conn.flush()?;
        self.reads.push(Read { kind, place, to, data: Vec::new(), pieces: false, for_page });
        Ok(())
    }

    /// The app answered. (`place` is none if it won't.)
    fn read_answered(&mut self, kind: Atom, place: Atom) -> Done {
        if place == x11rb::NONE {
            if let Some(i) = self.reads.iter().position(|r| r.kind == kind)
                && self.reads.remove(i).for_page
                && let Some(drag) = &mut self.from {
                drag.files_unread = true;
            }
            return Ok(());
        }
        let Some(i) = self.reads.iter().position(|r| r.place == place && r.kind == kind) else { return Ok(()) };
        let answer = self.conn.get_property(true, self.window, place, AtomEnum::ANY, 0, u32::MAX / 4)?.reply()?;
        if answer.type_ == self.atoms.INCR {
            // (Deleting the property was asking for the first piece.)
            self.reads[i].pieces = true;
        } else {
            write_pipe(self.reads.remove(i).to, answer.value);
        }
        Ok(())
    }

    /// A piece of something big; an empty one is the end.
    fn read_piece(&mut self, place: Atom) -> Done {
        let Some(i) = self.reads.iter().position(|r| r.place == place && r.pieces) else { return Ok(()) };
        let piece = self.conn.get_property(true, self.window, place, AtomEnum::ANY, 0, u32::MAX / 4)?.reply()?.value;
        if piece.is_empty() {
            let read = self.reads.remove(i);
            write_pipe(read.to, read.data);
        } else {
            self.reads[i].data.extend(piece);
        }
        Ok(())
    }

    /// The types an app says it has, by name.
    fn types(&self, from: Window, message: [u32; 5]) -> Result<Vec<(String, Atom)>, ReplyOrIdError> {
        let atoms: Vec<Atom> = if message[1] & 1 == 0 {
            message[2..].to_vec()
        } else {
            let list = self.conn.get_property(false, from, self.atoms.XdndTypeList, AtomEnum::ATOM, 0, u32::MAX / 4)?.reply()?;
            list.value32().into_iter().flatten().collect()
        };
        let mut asked = Vec::new();
        for atom in atoms.into_iter().filter(|&a| a != x11rb::NONE) {
            asked.push((atom, self.conn.get_atom_name(atom)?));
        }
        let mut types = Vec::new();
        for (atom, name) in asked {
            types.push((String::from_utf8_lossy(&name.reply()?.name).into_owned(), atom));
        }
        // Wayland apps look for text by its proper name.
        if let Some(&(_, text)) = types.iter().find(|(name, _)| name == "UTF8_STRING")
            && !types.iter().any(|(name, _)| name == UTF8_TEXT) {
            types.push((UTF8_TEXT.into(), text));
        }
        Ok(types)
    }

    /// Whether the Wayland app takes the drop, and what for.
    fn tell_source(&self) -> Done {
        let Some((drag, entered)) = self.from.as_ref().and_then(|d| Some((d, d.entered.as_ref()?))) else { return Ok(()) };
        let takes = drag.target.as_ref().filter(|t| t.takes()).map_or(DndAction::empty(), |t| t.chosen);
        // (2: go on telling of every move.)
        let flags = 2 | u32::from(!takes.is_empty());
        self.tell(entered.from, entered.from, self.atoms.XdndStatus, [self.window, flags, 0, 0, self.atoms.of_action(takes)])
    }

    /// The app under the pointer is another, or the X11 app now says what it
    /// drags: end the drag for the one before, and begin it for this one.
    fn enter_target(&mut self, dh: &DisplayHandle) {
        let Some(drag) = &mut self.from else { return };
        if let Some(old) = drag.target.take() {
            old.devices.iter().for_each(|d| d.leave());
        }
        let Some(((surface, at), entered)) = drag.over.as_ref().zip(drag.entered.as_ref()) else { return };
        let Some(client) = surface.client() else { return };
        let mut objects = Vec::new();
        let _ = dh.backend_handle().with_all_objects_for(client.id(), |id| objects.push(id));
        let devices: Vec<_> = objects.into_iter().filter_map(|id| WlDataDevice::from_id(dh, id).ok()).collect();
        let (mut offers, mut old) = (Vec::new(), false);
        for device in &devices {
            let Ok(offer) = client.create_resource::<WlDataOffer, (), State>(dh, device.version(), ()) else { continue };
            device.data_offer(&offer);
            for (name, _) in &entered.types {
                offer.offer(name.clone());
            }
            if offer.version() >= wl_data_offer::EVT_SOURCE_ACTIONS_SINCE {
                offer.source_actions(DndAction::Copy | entered.wants);
            } else {
                old = true;
            }
            device.enter(SERIAL_COUNTER.next_serial().into(), surface, at.x, at.y, Some(&offer));
            offers.push(offer);
        }
        // An app from before there were actions says what it accepts; others
        // pick an action.
        let chosen = if old { DndAction::Copy } else { DndAction::empty() };
        drag.target = Some(Target { surface: surface.clone(), devices, offers, accepted: !old, can: chosen, prefers: chosen, chosen });
    }

    /// End an X11 app's drag; `done`: the Wayland app has the data.
    fn end_from(&mut self, done: bool) -> Done {
        let Some(drag) = self.from.take() else { return Ok(()) };
        self.cover(false)?;
        let chosen = drag.target.as_ref().map_or(DndAction::empty(), |t| t.chosen);
        if !drag.dropped
            && let Some(target) = &drag.target {
            target.devices.iter().for_each(|d| d.leave());
        }
        if let Some(entered) = drag.entered.filter(|_| drag.dropped) {
            let action = if done { self.atoms.of_action(chosen) } else { x11rb::NONE };
            self.tell(entered.from, entered.from, self.atoms.XdndFinished, [self.window, done.into(), action, 0, 0])?;
        }
        Ok(())
    }

    // -------------------------------------------------------- to an X11 app

    /// The one 32-bit value of a window's property.
    fn number(&self, window: Window, property: Atom) -> Result<Option<u32>, ReplyOrIdError> {
        let reply = self.conn.get_property(false, window, property, AtomEnum::ANY, 0, 1)?.reply()?;
        Ok(reply.value32().and_then(|mut v| v.next()))
    }

    /// The drag is over an X11 window now.
    fn enter_x11(&mut self, id: u32, window: Window, types: &[String], actions: DndAction, at: (i32, i32)) -> Done {
        // (A proxy has to name itself too, or it's one of an app that's gone.)
        let proxy = self.number(window, self.atoms.XdndProxy)?;
        let proxy = proxy.filter(|&p| matches!(self.number(p, self.atoms.XdndProxy), Ok(Some(q)) if q == p));
        let to = proxy.unwrap_or(window);
        let version = self.number(to, self.atoms.XdndAware)?.filter(|&v| v >= OLDEST_VERSION).unwrap_or(0).min(VERSION);
        let action = self.atoms.of_action(actions);
        let over = Over { id, window, to, version, action, at, waiting: false, moved: false, accepted: false };
        self.to.get_or_insert_default().over = Some(over);
        if version == 0 {
            return Ok(());
        }
        let mut asked = Vec::new();
        for name in types {
            asked.push(self.conn.intern_atom(false, name.as_bytes())?);
        }
        let mut atoms = Vec::new();
        for atom in asked {
            atoms.push(atom.reply()?.atom);
        }
        self.conn.set_selection_owner(self.window, self.atoms.XdndSelection, x11rb::CURRENT_TIME)?;
        self.conn.change_property32(PropMode::REPLACE, self.window, self.atoms.XdndTypeList, AtomEnum::ATOM, &atoms)?;
        let first = |i| atoms.get(i).copied().unwrap_or(x11rb::NONE);
        let more = u32::from(atoms.len() > 3);
        self.tell(to, window, self.atoms.XdndEnter, [self.window, version << 24 | more, first(0), first(1), first(2)])?;
        self.tell_place()
    }

    /// Where the pointer is; apps get one place at a time.
    fn tell_place(&mut self) -> Done {
        let Some(over) = self.to.as_mut().and_then(|t| t.over.as_mut()).filter(|o| o.version > 0) else { return Ok(()) };
        if over.waiting {
            over.moved = true;
            return Ok(());
        }
        (over.waiting, over.moved) = (true, false);
        let place = (over.at.0.clamp(0, 0xffff) as u32) << 16 | over.at.1.clamp(0, 0xffff) as u32;
        let (to, window, action) = (over.to, over.window, over.action);
        self.tell(to, window, self.atoms.XdndPosition, [self.window, 0, place, x11rb::CURRENT_TIME, action])
    }

    /// The drag left the X11 window, if it was over one.
    fn leave_x11(&mut self) -> Done {
        let Some(over) = self.to.as_mut().and_then(|t| t.over.take()).filter(|o| o.version > 0) else { return Ok(()) };
        self.tell(over.to, over.window, self.atoms.XdndLeave, [self.window, 0, 0, 0, 0])
    }

    fn drop_on_x11(&mut self) -> Done {
        let Some(to) = &mut self.to else { return Ok(()) };
        let Some((to_window, window)) = to.over.as_ref().map(|o| (o.to, o.window)) else { return Ok(()) };
        to.dropped = true;
        self.tell(to_window, window, self.atoms.XdndDrop, [self.window, 0, x11rb::CURRENT_TIME, 0, 0])
    }
}

impl Target {
    fn takes(&self) -> bool {
        self.accepted && !self.chosen.is_empty()
    }

    /// Settle on an action out of those the X11 app offers.
    fn choose(&mut self, offered: DndAction) {
        let chosen = default_action_chooser(offered & self.can, self.prefers);
        if chosen != self.chosen {
            self.chosen = chosen;
            for offer in self.offers.iter().filter(|o| o.version() >= wl_data_offer::EVT_ACTION_SINCE) {
                offer.action(chosen);
            }
        }
    }
}

impl State {
    /// Xwayland is gone, and any drag with it.
    pub fn stop_x11_drags(&mut self) {
        let Some(bridge) = self.xdnd.take() else { return };
        if let Some(target) = bridge.from.as_ref().filter(|d| !d.dropped).and_then(|d| d.target.as_ref()) {
            target.devices.iter().for_each(|d| d.leave());
        }
        if let Some(events) = bridge.events {
            self.loop_handle.remove(events);
        }
        if let Some(drag) = bridge.from {
            self.x11_drag_released(drag.released, drag.finger, &drag.over_for_page);
        }
        if let Some(held) = bridge.to.and_then(|t| t.held) {
            self.release_held(held);
        }
    }

    fn x11_drag_event(&mut self, event: Event) -> Done {
        let Some(bridge) = &mut self.xdnd else { return Ok(()) };
        match event {
            Event::XfixesSelectionNotify(e) if e.owner != bridge.window => return self.x11_drag_owner(e.owner, e.selection_timestamp),
            // The app dragging may have looked just before our window was
            // there: have it look again.
            Event::MapNotify(e) if e.window == bridge.window => {
                let drag = bridge.from.as_ref().filter(|d| !d.released).map(|d| (d.window, d.at));
                if let Some((window, at)) = drag
                    && let Some(corner) = self.corner(window) {
                    let location = at - corner + Point::from((1.0, 0.0));
                    let (serial, time) = (SERIAL_COUNTER.next_serial(), self.time());
                    let ptr = self.seat.get_pointer().unwrap();
                    ptr.motion(self, None, &MotionEvent { location, serial, time });
                    ptr.frame(self);
                }
            }
            Event::SelectionNotify(e) if e.requestor == bridge.window => return bridge.read_answered(e.target, e.property),
            Event::PropertyNotify(e) if e.window == bridge.window && e.state == Property::NEW_VALUE => return bridge.read_piece(e.atom),
            Event::SelectionRequest(e) if e.owner == bridge.window => return self.x11_reads_drag(e),
            Event::ClientMessage(e) if e.format == 32 => return self.x11_drag_message(e.type_, e.data.as_data32()),
            Event::Error(e) => tracing::debug!("X11 drag and drop: {e:?}"),
            _ => {}
        }
        Ok(())
    }

    fn x11_drag_message(&mut self, kind: Atom, data: [u32; 5]) -> Done {
        let dh = self.dh.clone();
        let Some(bridge) = &mut self.xdnd else { return Ok(()) };
        let atoms = bridge.atoms;
        // An answer to a drag of ours.
        if kind == atoms.XdndStatus {
            return self.x11_answers(data[0], data[1] & 1 != 0, data[4]);
        } else if kind == atoms.XdndFinished {
            return self.x11_finished(data[0], data[1] & 1 != 0);
        }
        // What an app dragging tells our window.
        if kind == atoms.XdndEnter {
            let types = bridge.types(data[0], data)?;
            let Some(drag) = bridge.from.as_mut().filter(|d| !d.dropped) else { return Ok(()) };
            tracing::debug!("an X11 app drags {:?}", types.iter().map(|(name, _)| name).collect::<Vec<_>>());
            drag.entered = Some(Entered { from: data[0], types, time: x11rb::CURRENT_TIME, wants: DndAction::Copy });
            bridge.enter_target(&dh);
            return Ok(());
        }
        let Some(drag) = bridge.from.as_mut().filter(|d| !d.dropped) else { return Ok(()) };
        let Some(entered) = drag.entered.as_mut().filter(|e| e.from == data[0]) else { return Ok(()) };
        if kind == atoms.XdndPosition {
            entered.time = data[3];
            let wants = atoms.action(data[4]);
            if entered.wants != wants {
                entered.wants = wants;
                if let Some(target) = &mut drag.target {
                    for offer in target.offers.iter().filter(|o| o.version() >= wl_data_offer::EVT_SOURCE_ACTIONS_SINCE) {
                        offer.source_actions(DndAction::Copy | wants);
                    }
                    target.choose(DndAction::Copy | wants);
                }
            }
            let has_files = entered.types.iter().any(|(_, atom)| *atom == atoms.FILES);
            if std::mem::take(&mut drag.files_unread) && has_files {
                self.offer_x11_files(data[3])?;
            }
            return self.xdnd.as_ref().map_or(Ok(()), |b| b.tell_source());
        } else if kind == atoms.XdndLeave {
            drag.entered = None;
            if drag.released {
                return bridge.end_from(false);
            }
            bridge.enter_target(&dh);
        } else if kind == atoms.XdndDrop {
            entered.time = data[2];
            drag.dropped = true;
            let Some(target) = drag.target.as_ref().filter(|t| t.takes()) else { return bridge.end_from(false) };
            tracing::debug!("an X11 app's drag is dropped on a Wayland app");
            for device in &target.devices {
                device.drop();
                device.leave();
            }
            return bridge.cover(false);
        }
        Ok(())
    }

    // ------------------------------------------------------ from an X11 app

    /// Another X11 window has something to drag, or none has any more.
    fn x11_drag_owner(&mut self, owner: Window, time: Timestamp) -> Done {
        let Some(bridge) = &mut self.xdnd else { return Ok(()) };
        if owner != x11rb::NONE && bridge.from.as_ref().is_some_and(|d| d.owner == owner && !d.released) {
            return Ok(());
        }
        if let Some(old) = &bridge.from {
            let (released, finger, over) = (old.released, old.finger, old.over_for_page.clone());
            bridge.end_from(false)?;
            self.x11_drag_released(released, finger, &over);
        }
        if owner == x11rb::NONE {
            return Ok(());
        }
        // Apps drag with a button or finger held, so theirs is the window
        // that has it.
        let (surface, finger, start) = if self.pointer.buttons.is_empty() {
            let Some(start) = self.seat.get_touch().and_then(|t| t.grab_start_data()) else { return Ok(()) };
            (start.focus.map(|f| f.0), Some(start.slot), start.location)
        } else {
            (self.seat.get_pointer().unwrap().current_focus(), None, self.pointer.loc)
        };
        let Some(window) = self.windows.iter().find(|w| w.x11().is_some() && Some(&w.wl) == surface.as_ref()).map(|w| w.id) else { return Ok(()) };
        tracing::debug!("window {window}: X11 drag started");
        let Some(at) = self.corner(window).map(|c| c + start) else { return Ok(()) };
        let over_for_page = Arc::new(AtomicBool::new(false));
        let Some(bridge) = &mut self.xdnd else { return Ok(()) };
        // (What an app never answered of the last drag.)
        bridge.reads.clear();
        bridge.from = Some(FromX {
            window,
            owner,
            finger,
            at,
            over: None,
            entered: None,
            target: None,
            files_unread: false,
            released: false,
            dropped: false,
            over_for_page: over_for_page.clone(),
        });
        self.app_drag = Some(AppDrag::of_x11(over_for_page));
        self.viewer(self.who_points()).send(json!({"t": "dnd", "on": true}));
        if finger.is_some() {
            let ptr = self.seat.get_pointer().unwrap();
            let (serial, now) = (SERIAL_COUNTER.next_serial(), self.time());
            ptr.motion(self, surface.map(|s| (s, Point::default())), &MotionEvent { location: start, serial, time: now });
            ptr.button(self, &ButtonEvent { serial: SERIAL_COUNTER.next_serial(), time: now, button: BTN_LEFT, state: ButtonState::Pressed });
            ptr.frame(self);
        }
        self.offer_x11_files(time)
    }

    /// Tell the page of the files an X11 app drags, if it does.
    fn offer_x11_files(&mut self, time: Timestamp) -> Done {
        let Some(over) = self.xdnd.as_ref().and_then(|b| b.from.as_ref()).map(|d| d.over_for_page.clone()) else { return Ok(()) };
        let Some(to) = self.offer_dragged(over) else { return Ok(()) };
        let Some(bridge) = &mut self.xdnd else { return Ok(()) };
        bridge.read(bridge.atoms.FILES, time, to, true)
    }

    /// A window's corner on the desktop.
    fn corner(&self, id: u32) -> Option<Point<f64, Logical>> {
        let w = self.win(id)?;
        Some(w.x11().map_or(w.pos, |x| x.geometry().loc).to_f64())
    }

    /// The pointer or finger moved with an X11 app's drag on: to `at` in that
    /// window, on that surface of it (None: over no window). Returns where
    /// that is in the window of the app dragging, who needs to know.
    pub fn x11_drag_motion(&mut self, window: Option<u32>, on: Option<&(WlSurface, Point<f64, Logical>)>, at: Point<f64, Logical>) -> Option<Point<f64, Logical>> {
        let source = self.xdnd.as_ref()?.from.as_ref().filter(|d| !d.released)?.window;
        let source = self.corner(source)?;
        let over_x11 = window.and_then(|id| self.win(id)).is_some_and(|w| w.x11().is_some());
        let at_desktop = window.and_then(|id| self.corner(id)).map(|c| c + at);
        let (dh, time) = (self.dh.clone(), self.time());
        let bridge = self.xdnd.as_mut()?;
        let drag = bridge.from.as_mut()?;
        // (Over nothing, it has to move too, for the app to look again.)
        drag.at = at_desktop.unwrap_or(drag.at + Point::from((1.0, 0.0)));
        let to_source = drag.at - source;
        drag.over = on.filter(|_| !over_x11).map(|(surface, loc)| (surface.clone(), at - *loc));
        let moved = match (&drag.over, &drag.target) {
            (Some((surface, at)), Some(target)) if *surface == target.surface => {
                target.devices.iter().for_each(|d| d.motion(time, at.x, at.y));
                Ok(())
            }
            (None, None) => Ok(()),
            _ => {
                bridge.enter_target(&dh);
                bridge.tell_source()
            }
        };
        // Over X11 windows the apps see to it themselves.
        if let Err(e) = moved.and_then(|()| bridge.cover(!over_x11)) {
            tracing::warn!("X11 drag and drop: {e}");
        }
        Some(to_source)
    }

    /// The button or finger was released: an X11 app's drag is over for the
    /// user. The app now says what comes of it, and gets a while for that.
    pub fn x11_drag_let_go(&mut self) {
        let Some(drag) = self.xdnd.as_mut().and_then(|b| b.from.as_mut()).filter(|d| !d.released) else { return };
        drag.released = true;
        let (finger, over) = (drag.finger, drag.over_for_page.clone());
        self.x11_drag_released(false, finger, &over);
        let _ = self.loop_handle.insert_source(Timer::from_duration(ANSWER_TIME), move |_, _, state| {
            if let Some(bridge) = &mut state.xdnd
                && bridge.from.as_ref().is_some_and(|d| !d.dropped && Arc::ptr_eq(&d.over_for_page, &over)) {
                tracing::debug!("the X11 app never said what became of its drag");
                let _ = bridge.end_from(false);
            }
            TimeoutAction::Drop
        });
    }

    /// Tell the page, unless it was (`already`), and lift the finger's mouse.
    fn x11_drag_released(&mut self, already: bool, finger: Option<TouchSlot>, over: &AtomicBool) {
        if !already {
            if finger.is_some() {
                self.release_held(Held::Button(BTN_LEFT));
            }
            over.store(true, Ordering::Relaxed);
            self.app_drag = None;
            self.viewer(self.who_points()).send(json!({"t": "dnd", "on": false}));
        }
    }

    /// Whether that finger has a drag on, or none has.
    pub fn drags_with(&self, slot: TouchSlot) -> bool {
        let x11 = self.xdnd.as_ref().and_then(|b| b.from.as_ref()).filter(|d| !d.released).and_then(|d| d.finger);
        x11.or(self.app_drag.as_ref().and_then(|d| d.finger())).is_none_or(|s| s == slot)
    }

    // -------------------------------------------------------- to an X11 app

    /// The pointer or finger moved with a drag of a Wayland app or the
    /// browser on, to `at` in that window (None: over no window).
    pub fn drag_over_x11(&mut self, window: Option<u32>, at: Point<f64, Logical>) {
        if let Err(e) = self.try_drag_over_x11(window, at) {
            tracing::warn!("drag over an X11 window: {e}");
        }
    }

    fn try_drag_over_x11(&mut self, window: Option<u32>, at: Point<f64, Logical>) -> Done {
        let (types, actions) = match (&self.app_drag, &self.browser_drop) {
            (Some(AppDrag { source: Some(source), .. }), _) => with_source_metadata(source, |m| (m.mime_types.clone(), m.dnd_action)).unwrap_or((Vec::new(), DndAction::empty())),
            (None, Some(drop)) => (drop.types.clone(), DndAction::Copy),
            _ => return Ok(()),
        };
        let x11 = window.and_then(|id| Some((id, self.win(id)?.x11()?.window_id(), self.corner(id)?)));
        let scale = self.x11_scale;
        let Some(bridge) = &mut self.xdnd else { return Ok(()) };
        if bridge.to.as_ref().is_some_and(|t| t.dropped || t.held.is_some()) {
            return Ok(());
        }
        let was = bridge.to.as_ref().and_then(|t| t.over.as_ref()).map(|o| o.id);
        if was != x11.map(|x| x.0) {
            bridge.leave_x11()?;
        }
        let Some((id, xid, corner)) = x11 else { return Ok(()) };
        let at = ((corner + at).to_physical(scale)).to_i32_round::<i32>();
        let at = (at.x, at.y);
        if let Some(over) = bridge.to.as_mut().and_then(|t| t.over.as_mut()) {
            over.at = at;
            return bridge.tell_place();
        }
        bridge.enter_x11(id, xid, &types, actions, at)
    }

    /// The drag begins anew for the X11 window it's over: there's more to
    /// read now.
    pub fn drag_over_x11_again(&mut self) {
        if let Some(bridge) = &mut self.xdnd {
            let _ = bridge.leave_x11();
        }
        self.drag_over_x11(self.pointer.win, self.pointer.loc);
    }

    /// The X11 window under the drag takes a drop.
    pub fn x11_takes_drag(&self) -> bool {
        self.xdnd.as_ref().and_then(|b| b.to.as_ref()?.over.as_ref()).is_some_and(|o| o.accepted)
    }

    /// A drag from a Wayland app or the browser is on or over: forget the
    /// last one's X11 side. (A drop it has taken goes on.)
    pub fn drag_leaves_x11(&mut self, drop_too: bool) {
        let Some(bridge) = &mut self.xdnd else { return };
        if bridge.to.as_ref().is_some_and(|t| drop_too || !t.dropped) {
            if bridge.to.as_ref().is_some_and(|t| !t.dropped) {
                let _ = bridge.leave_x11();
            }
            bridge.to = None;
        }
    }

    /// Drop what the browser dragged on the X11 window under the pointer.
    pub fn drop_browsers_on_x11(&mut self, goods: Vec<(String, String)>) {
        let Some(bridge) = self.xdnd.as_mut().filter(|b| b.to.is_some()) else { return };
        if let Some(to) = &mut bridge.to {
            to.goods = Some(goods);
        }
        if let Err(e) = bridge.drop_on_x11() {
            tracing::warn!("drop on an X11 window: {e}");
        }
    }

    /// The button or finger is let go. If that drops a Wayland app's drag on
    /// an X11 window, smithay is told later (true: see the top).
    pub fn hold_drop_on_x11(&mut self, held: Held) -> bool {
        if self.app_drag.as_ref().is_none_or(|d| d.source.is_none()) {
            return false;
        }
        let Some(bridge) = &mut self.xdnd else { return false };
        let Some(to) = &mut bridge.to else { return false };
        let Some(over) = to.over.as_ref().filter(|o| o.version > 0) else { return false };
        let ready = !over.waiting && over.accepted;
        let ask_again = !over.waiting && !over.accepted;
        to.held = Some(held);
        // Chromium answers with what it thought of the last place.
        if ask_again && bridge.tell_place().is_err() {
            bridge.to = None;
            return false;
        }
        // The user is done with it, however long the app takes.
        self.viewer(self.who_points()).send(json!({"t": "dnd", "on": false}));
        if ready {
            self.drop_apps_on_x11();
        }
        let since = self.app_drag.as_ref().map(|d| d.over.clone());
        let _ = self.loop_handle.insert_source(Timer::from_duration(ANSWER_TIME), move |_, _, state| {
            if state.app_drag.as_ref().zip(since.as_ref()).is_some_and(|(d, s)| Arc::ptr_eq(&d.over, s)) {
                tracing::debug!("the X11 app never said whether it has what was dropped");
                state.let_go_on_x11();
            }
            TimeoutAction::Drop
        });
        true
    }

    fn drop_apps_on_x11(&mut self) {
        let Some(Err(e)) = self.xdnd.as_mut().map(|b| b.drop_on_x11()) else {
            tracing::debug!("a Wayland app's drag is dropped on an X11 app");
            if let Some(source) = self.app_drag.as_ref().and_then(|d| d.source.as_ref())
                && source.version() >= wl_data_source::EVT_DND_DROP_PERFORMED_SINCE {
                source.dnd_drop_performed();
            }
            return;
        };
        tracing::warn!("drop on an X11 window: {e}");
        self.let_go_on_x11();
    }

    /// Whether a drop is waiting for an X11 app: the pointer belongs to the
    /// drag until then.
    pub fn x11_holds_drop(&self) -> bool {
        self.xdnd.as_ref().and_then(|b| b.to.as_ref()).is_some_and(|t| t.held.is_some())
    }

    /// Let smithay know of the release now, which ends the drag.
    pub fn let_go_on_x11(&mut self) {
        if let Some(held) = self.xdnd.as_mut().and_then(|b| b.to.as_mut()).and_then(|t| t.held.take()) {
            self.release_held(held);
            // The pointer has moved on since, with only WebDE knowing. (A
            // click would go to no window, and be lost.)
            let focus = self.pointer.focus.clone().filter(|(surface, _)| surface.is_alive());
            let (serial, time) = (SERIAL_COUNTER.next_serial(), self.time());
            let ptr = self.seat.get_pointer().unwrap();
            ptr.motion(self, focus, &MotionEvent { location: self.pointer.loc, serial, time });
            ptr.frame(self);
        }
    }

    fn release_held(&mut self, held: Held) {
        let (serial, time) = (SERIAL_COUNTER.next_serial(), self.time());
        match held {
            Held::Button(button) => {
                let ptr = self.seat.get_pointer().unwrap();
                ptr.button(self, &ButtonEvent { serial, time, button, state: ButtonState::Released });
                ptr.frame(self);
            }
            Held::Finger(slot) => {
                if let Some(t) = self.seat.get_touch() {
                    t.up(self, &UpEvent { slot, serial, time });
                    t.frame(self);
                }
            }
        }
    }

    /// The X11 window says whether it would take the drop here.
    fn x11_answers(&mut self, window: Window, accepted: bool, action: Atom) -> Done {
        let Some(bridge) = &mut self.xdnd else { return Ok(()) };
        let action = if accepted { bridge.atoms.action(action) } else { DndAction::empty() };
        let Some(to) = bridge.to.as_mut().filter(|t| !t.dropped) else { return Ok(()) };
        let Some(over) = to.over.as_mut().filter(|o| o.window == window || o.to == window) else { return Ok(()) };
        let changed = over.accepted != accepted;
        over.accepted = accepted;
        over.waiting = false;
        let held = to.held.is_some();
        if over.moved {
            return bridge.tell_place();
        }
        if let Some(source) = self.app_drag.as_ref().and_then(|d| d.source.as_ref()).filter(|_| changed) {
            // (The app shows it with its cursor.)
            source.target(accepted.then(|| with_source_metadata(source, |m| m.mime_types.first().cloned()).ok().flatten()).flatten());
            if source.version() >= wl_data_source::EVT_ACTION_SINCE {
                source.action(action);
            }
        }
        match (held, accepted) {
            (true, true) => self.drop_apps_on_x11(),
            (true, false) => self.let_go_on_x11(),
            _ => {}
        }
        Ok(())
    }

    /// The X11 app has what was dropped on it, or won't take it after all.
    fn x11_finished(&mut self, window: Window, took: bool) -> Done {
        let Some(to) = self.xdnd.as_mut().and_then(|b| b.to.as_mut()).filter(|t| t.dropped) else { return Ok(()) };
        let Some(over) = to.over.as_ref().filter(|o| o.window == window || o.to == window) else { return Ok(()) };
        // (Before version 5 apps didn't say.)
        let took = took || over.version < 5;
        tracing::debug!("the X11 app is done with the drop (took it: {took})");
        if to.held.is_none() {
            self.drag_leaves_x11(true);
            return Ok(());
        }
        let source = self.app_drag.as_ref().and_then(|d| d.source.clone());
        let Some(source) = source.filter(|s| took && s.version() >= wl_data_source::EVT_DND_FINISHED_SINCE) else {
            self.let_go_on_x11();
            return Ok(());
        };
        source.dnd_finished();
        let end = Instant::now() + TIDY_TIME;
        let _ = self.loop_handle.insert_source(Timer::from_duration(TIDY_LOOK_EVERY), move |_, _, state| {
            if source.is_alive() && Instant::now() < end {
                return TimeoutAction::ToDuration(TIDY_LOOK_EVERY);
            }
            // (Not another drag's.)
            if state.app_drag.as_ref().is_some_and(|d| d.source.as_ref() == Some(&source)) {
                state.let_go_on_x11();
            }
            TimeoutAction::Drop
        });
        Ok(())
    }

    /// An X11 app wants what's dragged over it, or dropped on it.
    fn x11_reads_drag(&mut self, asked: SelectionRequestEvent) -> Done {
        let Some(bridge) = &self.xdnd else { return Ok(()) };
        let (conn, atoms) = (bridge.conn.clone(), bridge.atoms);
        let name = String::from_utf8_lossy(&conn.get_atom_name(asked.target)?.reply()?.name).into_owned();
        let app = self.app_drag.as_ref().and_then(|d| d.source.as_ref());
        let goods = bridge.to.as_ref().and_then(|t| t.goods.clone()).or_else(|| Some(self.browser_drop.as_ref()?.goods()));
        let types = match (app, &goods) {
            (Some(source), _) => with_source_metadata(source, |m| m.mime_types.clone()).unwrap_or_default(),
            (None, Some(goods)) => goods.iter().map(|(name, _)| name.clone()).collect(),
            (None, None) => Vec::new(),
        };
        if asked.target == atoms.TARGETS {
            let mut list = vec![atoms.TARGETS];
            for name in types {
                list.push(conn.intern_atom(false, name.as_bytes())?.reply()?.atom);
            }
            conn.change_property32(PropMode::REPLACE, asked.requestor, place_of(&asked), AtomEnum::ATOM, &list)?;
            return answer(&conn, &asked, true);
        }
        if !types.contains(&name) {
            return answer(&conn, &asked, false);
        }
        if let Some(source) = app {
            let Ok((reader, writer)) = std::io::pipe() else { return answer(&conn, &asked, false) };
            source.send(name, writer.as_fd());
            std::thread::spawn(move || {
                let data = read_all(reader);
                if let Err(e) = data.map_or_else(|| answer(&conn, &asked, false), |data| give(&conn, &asked, &data)) {
                    tracing::warn!("a drop on an X11 app: {e}");
                }
            });
            return Ok(());
        }
        let data = goods.and_then(|goods| goods.into_iter().find(|(n, _)| *n == name)).map(|(_, data)| data);
        give(&conn, &asked, data.unwrap_or_default().as_bytes())
    }
}

/// Where an app wants its answer. (Very old ones leave it to us.)
fn place_of(asked: &SelectionRequestEvent) -> Atom {
    if asked.property == x11rb::NONE { asked.target } else { asked.property }
}

/// Give an X11 app what it asked for. It has to fit in one message, of 16 MB:
/// files are dragged as their names, and other things are smaller.
fn give(conn: &RustConnection, asked: &SelectionRequestEvent, data: &[u8]) -> Done {
    /// Of the message, besides the data.
    const HEAD: usize = 64;
    let fits = data.len() + HEAD <= conn.maximum_request_bytes();
    if fits {
        conn.change_property8(PropMode::REPLACE, asked.requestor, place_of(asked), asked.target, data)?;
    } else {
        tracing::warn!("a drag's {} MB are too much for an X11 app", data.len() / 1_000_000);
    }
    answer(conn, asked, fits)
}

fn answer(conn: &RustConnection, asked: &SelectionRequestEvent, given: bool) -> Done {
    let event = SelectionNotifyEvent {
        response_type: SELECTION_NOTIFY_EVENT,
        sequence: 0,
        time: asked.time,
        requestor: asked.requestor,
        selection: asked.selection,
        target: asked.target,
        property: if given { place_of(asked) } else { x11rb::NONE },
    };
    conn.send_event(false, asked.requestor, EventMask::NO_EVENT, event)?;
    Ok(conn.flush()?)
}

/// What the Wayland app under an X11 app's drag says. (The offers of smithay's
/// own drags don't come here.)
impl Dispatch<WlDataOffer, ()> for State {
    fn request(state: &mut State, _: &Client, offer: &WlDataOffer, request: wl_data_offer::Request, _: &(), _: &DisplayHandle, _: &mut DataInit<'_, State>) {
        let Some(bridge) = &mut state.xdnd else { return };
        let Some(drag) = &mut bridge.from else { return };
        let Some(target) = drag.target.as_mut().filter(|t| t.offers.contains(offer)) else { return };
        let Some(entered) = &drag.entered else { return };
        let done = match request {
            wl_data_offer::Request::Accept { mime_type, .. } => {
                target.accepted = mime_type.is_some();
                bridge.tell_source()
            }
            wl_data_offer::Request::SetActions { dnd_actions, preferred_action } => {
                let (Ok(can), Ok(prefers)) = (dnd_actions.into_result(), preferred_action.into_result()) else { return };
                (target.can, target.prefers) = (can, prefers);
                target.choose(DndAction::Copy | entered.wants);
                bridge.tell_source()
            }
            wl_data_offer::Request::Receive { mime_type, fd } => {
                let Some(&(_, kind)) = entered.types.iter().find(|(name, _)| *name == mime_type) else { return };
                let time = entered.time;
                bridge.read(kind, time, fd, false)
            }
            wl_data_offer::Request::Finish if drag.dropped => bridge.end_from(true),
            wl_data_offer::Request::Destroy if drag.dropped => {
                target.offers.retain(|o| o != offer);
                if !target.offers.is_empty() {
                    return;
                }
                // Without having finished: it didn't want it after all, or
                // is from before apps said so.
                bridge.end_from(offer.version() < wl_data_offer::REQ_FINISH_SINCE)
            }
            _ => Ok(()),
        };
        if let Err(e) = done {
            tracing::warn!("X11 drag and drop: {e}");
        }
    }
}
