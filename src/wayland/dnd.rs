//! Drag and drop between Wayland apps.
//!
//! smithay runs the drag (data offers, enter/leave/motion/drop) from the
//! pointer events WebDE feeds it. The page's part: while a drag is on, it
//! stops keeping the pointer captured by the source window, so motion and
//! the final button release go to whichever window is under the pointer,
//! and it shows the drag icon next to the pointer.
//!
//! Drops from the browser's machine (files from its file manager, text or
//! links from other pages) are a compositor-started drag: when the browser
//! drags something over a window, the page starts it and feeds motion from
//! its dragover events; on drop it uploads the files, which are saved on
//! the host (see upload.rs), and the app gets their paths as text/uri-list, like a drop from a local file manager.
//!
//! Out of WebDE, browsers let nothing be dragged: when an app drags files,
//! the page is told of a download of them (see downloads.rs), and shows a
//! place to drop them for it. Dropped there, the drag ends as one dropped
//! on nothing.
//!
//! Smithay knows nothing of X11 apps' drags: xdnd.rs has those, and drops
//! on X11 apps.

use std::fs::File;
use std::io::Write;
use std::os::fd::{AsFd, OwnedFd};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde_json::json;
use smithay::backend::input::ButtonState;
use smithay::backend::input::TouchSlot;
use smithay::input::Seat;
use smithay::input::pointer::{ButtonEvent, GrabStartData, MotionEvent};
use smithay::reexports::calloop::timer::{TimeoutAction, Timer};
use smithay::reexports::wayland_server::backend::ClientId;
use smithay::reexports::wayland_server::protocol::wl_data_device::{self, WlDataDevice};
use smithay::reexports::wayland_server::protocol::wl_data_device_manager::{DndAction, WlDataDeviceManager};
use smithay::reexports::wayland_server::protocol::wl_data_source::WlDataSource;
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::reexports::wayland_server::protocol::wl_touch::WlTouch;
use smithay::reexports::wayland_server::{Client, DataInit, Dispatch, DisplayHandle, Resource, delegate_dispatch, delegate_global_dispatch};
use smithay::utils::{Logical, Point, SERIAL_COUNTER};
use smithay::wayland::compositor::{SurfaceAttributes, with_states};
use smithay::wayland::selection::data_device::{ClientDndGrabHandler, DataDeviceState, DataDeviceUserData, DataSourceUserData, ServerDndGrabHandler, SourceMetadata, start_dnd, with_source_metadata};

use crate::picture::{frame, pixels};
use crate::session::state::State;
use crate::wayland::clipboard::{FILES_MIME, read_all};
use crate::wayland::upload::{Upload, UploadFile};

/// A drop from the browser moves the pointer this often until the app
/// has picked an action (apps report it one motion late), then drops.
const DROP_TICK: Duration = Duration::from_millis(80);

/// The drag icon and its offset from the pointer.
pub type DndIcon = Option<(WlSurface, Point<i32, Logical>)>;

// All of delegate_data_device!, but for a look at drags as they start.
delegate_global_dispatch!(State: [WlDataDeviceManager: ()] => DataDeviceState);
delegate_dispatch!(State: [WlDataDeviceManager: ()] => DataDeviceState);
delegate_dispatch!(State: [WlDataSource: DataSourceUserData] => DataDeviceState);

impl Dispatch<WlDataDevice, DataDeviceUserData> for State {
    fn request(
        state: &mut State,
        client: &Client,
        device: &WlDataDevice,
        request: wl_data_device::Request,
        data: &DataDeviceUserData,
        dh: &DisplayHandle,
        init: &mut DataInit<'_, State>,
    ) {
        if let wl_data_device::Request::StartDrag { origin, serial, .. } = &request
            && origin.client().is_some_and(|c| c.id() == client.id()) {
            state.pen_drags((*serial).into());
        }
        <DataDeviceState as Dispatch<WlDataDevice, DataDeviceUserData, State>>::request(state, client, device, request, data, dh, init);
    }

    fn destroyed(state: &mut State, client: ClientId, device: &WlDataDevice, data: &DataDeviceUserData) {
        <DataDeviceState as Dispatch<WlDataDevice, DataDeviceUserData, State>>::destroyed(state, client, device, data);
    }
}

impl State {
    /// A commit on the drag icon? Returns true if it was.
    pub fn dnd_icon_commit(&mut self, surface: &WlSurface) -> bool {
        let Some((icon, offset)) = self.dnd_icon.as_mut() else { return false };
        if icon != surface {
            return false;
        }
        // wl_surface.offset (or attach's x/y) moves the icon relative to
        // the pointer.
        if let Some(d) = with_states(surface, |st| st.cached_state.get::<SurfaceAttributes>().current().buffer_delta.take()) {
            *offset += d;
        }
        self.send_dnd_icon();
        true
    }

    /// Binary kind 6: u32 w | u32 h | i32 x | i32 y (offset from the
    /// pointer) | RGBA (straight alpha). w = h = 0: no icon.
    fn send_dnd_icon(&mut self) {
        let mut out = vec![6u8];
        match self.dnd_icon.clone() {
            Some((s, offset)) => match frame::compose(&s, 1.0, self.gpu.as_mut()) {
                Some((img, _)) if img.w <= 512 && img.h <= 512 => {
                    out.extend_from_slice(&pixels::encode_cursor(&img, (-offset.x, -offset.y).into())[1..]);
                    self.send_frame_callbacks_tree(&s);
                }
                _ => out.extend_from_slice(&[0; 16]),
            },
            None => out.extend_from_slice(&[0; 16]),
        }
        self.viewer(self.who_points()).send_binary(out);
    }
}

/// An app's drag in progress.
pub struct AppDrag {
    /// It's over: files read for it aren't offered any more (another drag
    /// may be on by then).
    pub over: Arc<AtomicBool>,
    /// The finger dragging, if it's one, and the surface it went down on.
    finger: Option<(WlSurface, TouchSlot)>,
    /// A Wayland app's data.
    pub source: Option<WlDataSource>,
}

impl AppDrag {
    /// An X11 app's. (Its finger's events aren't kept from it.)
    pub fn of_x11(over: Arc<AtomicBool>) -> AppDrag {
        AppDrag { over, finger: None, source: None }
    }

    pub fn finger(&self) -> Option<TouchSlot> {
        self.finger.as_ref().map(|(_, slot)| *slot)
    }
}

impl State {
    /// Tell a surface's app so, past smithay (which numbers touch events in
    /// a way of its own, so one can't be added through it).
    fn finger_lifted(&self, surface: &WlSurface, slot: TouchSlot) {
        let Some(client) = surface.client() else { return };
        let mut objects = Vec::new();
        let _ = self.dh.backend_handle().with_all_objects_for(client.id(), |id| objects.push(id));
        for touch in objects.into_iter().filter_map(|id| WlTouch::from_id(&self.dh, id).ok()) {
            touch.up(SERIAL_COUNTER.next_serial().into(), self.time(), slot.into());
            touch.frame();
        }
    }

    /// Tell the page of the files an app drags, once their list is written
    /// to the pipe returned.
    pub fn offer_dragged(&self, over: Arc<AtomicBool>) -> Option<OwnedFd> {
        let (_, tx) = self.viewer(self.who_points()).web.as_ref()?;
        let (reader, writer) = std::io::pipe().ok()?;
        let (tx, offers) = (tx.clone(), self.offers.clone());
        std::thread::spawn(move || {
            let Some(mut files) = read_all(reader).and_then(|list| offers.offer(&list)) else { return };
            if !over.load(Ordering::Relaxed) {
                files["t"] = "dnd_files".into();
                let _ = tx.send(crate::web::text(files.to_string()));
            }
        });
        Some(writer.into())
    }
}

impl ClientDndGrabHandler for State {
    fn started(&mut self, source: Option<WlDataSource>, icon: Option<WlSurface>, _seat: Seat<Self>) {
        tracing::debug!("drag started");
        self.dnd_icon = icon.map(|s| (s, Point::default()));
        self.viewer(self.who_points()).send(json!({"t": "dnd", "on": true}));
        self.send_dnd_icon();
        let over = Arc::new(AtomicBool::new(false));
        let finger = self.seat.get_touch().and_then(|t| t.grab_start_data()).and_then(|d| Some((d.focus?.0, d.slot)));
        self.drag_leaves_x11(true);
        self.app_drag = Some(AppDrag { over: over.clone(), finger, source: source.clone() });
        if let Some(source) = &source
            && with_source_metadata(source, |m| m.mime_types.iter().any(|m| m == FILES_MIME)).unwrap_or(false)
            && let Some(to) = self.offer_dragged(over) {
            source.send(FILES_MIME.into(), to.as_fd());
        }
        self.toplevel_drag_started(source.as_ref());
    }

    fn dropped(&mut self, _target: Option<WlSurface>, validated: bool, _seat: Seat<Self>) {
        tracing::debug!("drag ended (accepted: {validated})");
        self.dnd_icon = None;
        self.drag_leaves_x11(true);
        if let Some(drag) = self.app_drag.take() {
            drag.over.store(true, Ordering::Relaxed);
            // smithay's drag keeps the finger's events to itself, its lifting
            // too. The app would wait for that, and take the next touch for
            // a second finger.
            if let Some((surface, slot)) = drag.finger {
                self.finger_lifted(&surface, slot);
            }
        }
        self.toplevel_drag_ended();
        self.viewer(self.who_points()).send(json!({"t": "dnd", "on": false}));
        self.send_dnd_icon();
    }
}

/// A drop from the browser in progress.
#[derive(Default)]
pub struct BrowserDrop {
    upload: Upload,
    /// Dragged text, or the link(s) of a dragged link.
    text: Option<String>,
    uris: Option<String>,
    /// The drop's data has arrived. Before that, apps asking for it get
    /// nothing (Chromium asks as soon as the drag enters it and waits for
    /// the answer, so it can't be held back); after the upload the target
    /// is entered again with a fresh offer.
    ready: bool,
    /// What apps are told there is.
    pub types: Vec<String>,
    /// The action the target picked.
    action: Option<DndAction>,
}

impl BrowserDrop {
    fn payload(&self, mime_type: &str) -> String {
        if self.upload.any() {
            if mime_type == "text/uri-list" { self.upload.uri_list() } else { self.upload.paths() }
        } else if mime_type == "text/uri-list" {
            self.uris.clone().unwrap_or_default()
        } else {
            self.text.clone().or_else(|| self.uris.clone()).unwrap_or_default()
        }
    }

    /// All of it by type; nothing before it's there.
    pub fn goods(&self) -> Vec<(String, String)> {
        let types = self.types.iter().filter(|_| self.ready);
        types.map(|t| (t.clone(), self.payload(t))).collect()
    }
}

/// Write to an app's pipe without blocking on it.
pub fn write_pipe(fd: OwnedFd, data: Vec<u8>) {
    std::thread::spawn(move || {
        let _ = File::from(fd).write_all(&data);
    });
}

pub const BTN_LEFT: u32 = 0x110;

impl State {
    /// The browser is dragging something over a window (the page sends
    /// motion right after). `files`: it carries files; `text`/`uri`: text
    /// or a link.
    pub fn browser_drag_start(&mut self, files: bool, text: bool, uri: bool) {
        let ptr = self.seat.get_pointer().unwrap();
        if ptr.is_grabbed() {
            return;
        }
        let mut mime_types = Vec::new();
        if files || uri {
            mime_types.push("text/uri-list".to_string());
        }
        if files || text || uri {
            mime_types.extend(["text/plain;charset=utf-8", "text/plain", "UTF8_STRING"].map(String::from));
        }
        self.drag_leaves_x11(true);
        self.browser_drop = Some(BrowserDrop { types: mime_types.clone(), ..Default::default() });
        let location = ptr.current_location();
        let start = GrabStartData { focus: None, button: BTN_LEFT, location };
        let metadata = SourceMetadata { mime_types, dnd_action: DndAction::Copy | DndAction::Move };
        tracing::debug!("browser drag started");
        let (dh, seat) = (self.dh.clone(), self.seat.clone());
        start_dnd(&dh, &seat, self, SERIAL_COUNTER.next_serial(), Some(start), None, metadata);
    }

    /// The drag left the windows, the page, or was dropped somewhere that
    /// isn't a window: end it with nothing under the pointer (a cancel).
    pub fn browser_drag_cancel(&mut self) {
        if self.browser_drop.is_none() {
            return;
        }
        let ptr = self.seat.get_pointer().unwrap();
        let (serial, time) = (SERIAL_COUNTER.next_serial(), self.time());
        ptr.motion(self, None, &MotionEvent { location: ptr.current_location(), serial, time });
        self.browser_drag_release();
    }

    fn browser_drag_release(&mut self) {
        let ptr = self.seat.get_pointer().unwrap();
        let (serial, time) = (SERIAL_COUNTER.next_serial(), self.time());
        ptr.button(self, &ButtonEvent { serial, time, button: BTN_LEFT, state: ButtonState::Released });
        ptr.frame(self);
    }

    /// Dropped on a window: the files' contents follow (binary kind 3),
    /// then `drop_end`.
    pub fn browser_drop_begin(&mut self, files: Vec<UploadFile>, text: Option<String>, uris: Option<String>) {
        let Some(d) = self.browser_drop.as_mut() else { return };
        d.text = text;
        d.uris = uris;
        d.upload = Upload::begin(&self.config.session.drop_dir, &files);
    }

    /// u32 file index | bytes, in order.
    pub fn browser_drop_data(&mut self, data: &[u8]) {
        if let Some(d) = self.browser_drop.as_mut() {
            d.upload.data(data);
        }
    }

    /// Everything's uploaded: drop.
    pub fn browser_drop_end(&mut self) {
        let Some(d) = self.browser_drop.as_mut() else { return };
        let failed = d.upload.end();
        let nothing = d.upload.any() && d.upload.saved().next().is_none();
        d.ready = true;
        if let Some(failed) = failed {
            self.error_to_page(failed);
        }
        if nothing {
            return self.browser_drag_cancel();
        }
        // Leave and re-enter the target so it gets an offer with the data,
        // give it a moment to pick an action, then drop.
        let ptr = self.seat.get_pointer().unwrap();
        let (focus, loc) = (self.pointer.focus.clone(), self.pointer.loc);
        let (serial, time) = (SERIAL_COUNTER.next_serial(), self.time());
        ptr.motion(self, None, &MotionEvent { location: loc, serial, time });
        ptr.motion(self, focus, &MotionEvent { location: loc, serial: SERIAL_COUNTER.next_serial(), time });
        ptr.frame(self);
        if let Some(d) = self.browser_drop.as_mut() {
            d.action = None;
        }
        self.drag_over_x11_again();
        // Apps report the action their content picked one motion late
        // (Chromium), so keep moving until one is picked, then drop.
        let mut ticks = 0;
        let _ = self.loop_handle.insert_source(Timer::from_duration(DROP_TICK), move |_, _, state| {
            let Some(d) = state.browser_drop.as_ref() else { return TimeoutAction::Drop };
            ticks += 1;
            if ticks >= 2 && state.x11_takes_drag() {
                let goods = d.goods();
                state.drop_browsers_on_x11(goods);
                state.browser_drag_release();
                return TimeoutAction::Drop;
            }
            if (ticks >= 2 && d.action.is_some_and(|a| !a.is_empty())) || ticks >= 8 {
                state.browser_drag_release();
                return TimeoutAction::Drop;
            }
            let ptr = state.seat.get_pointer().unwrap();
            let (focus, loc) = (state.pointer.focus.clone(), state.pointer.loc);
            let (serial, time) = (SERIAL_COUNTER.next_serial(), state.time());
            ptr.motion(state, focus, &MotionEvent { location: loc, serial, time });
            ptr.frame(state);
            state.drag_over_x11(state.pointer.win, loc);
            TimeoutAction::ToDuration(DROP_TICK)
        });
    }
}

impl ServerDndGrabHandler for State {
    fn send(&mut self, mime_type: String, fd: OwnedFd, _seat: Seat<Self>) {
        let Some(d) = self.browser_drop.as_ref() else { return };
        // Not uploaded yet: closing the pipe answers "nothing".
        if d.ready {
            write_pipe(fd, d.payload(&mime_type).into());
        }
    }

    fn action(&mut self, action: DndAction, _seat: Seat<Self>) {
        if let Some(d) = self.browser_drop.as_mut() {
            d.action = Some(action);
        }
    }

    fn dropped(&mut self, _seat: Seat<Self>) {
        // Followed by `cancelled` if the app didn't take it. The data stays
        // available for the app to read.
        tracing::debug!("browser drop done");
    }

    fn cancelled(&mut self, _seat: Seat<Self>) {
        tracing::debug!("browser drag cancelled");
        self.drag_leaves_x11(false);
        self.browser_drop = None;
    }
}
