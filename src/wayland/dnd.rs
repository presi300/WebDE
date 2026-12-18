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
//! the host (`WEBDE_DROP_DIR`, default ~/Downloads/WebDE), and the app gets
//! their paths as text/uri-list, like a drop from a local file manager.
//!
//! smithay 0.7's Xwm doesn't bridge XDND, so drags between X11 and Wayland
//! apps, and browser drops onto X11 apps, don't work. Drags between X11
//! apps are handled by Xwayland itself.

use std::fs::File;
use std::io::Write;
use std::os::fd::OwnedFd;
use std::path::PathBuf;
use std::time::Duration;

use serde::Deserialize;
use serde_json::json;
use smithay::backend::input::ButtonState;
use smithay::input::Seat;
use smithay::input::pointer::{ButtonEvent, GrabStartData, MotionEvent};
use smithay::reexports::calloop::timer::{TimeoutAction, Timer};
use smithay::reexports::wayland_server::protocol::wl_data_device_manager::DndAction;
use smithay::reexports::wayland_server::protocol::wl_data_source::WlDataSource;
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::utils::{Logical, Point, SERIAL_COUNTER};
use smithay::wayland::compositor::{SurfaceAttributes, with_states};
use smithay::wayland::selection::data_device::{ClientDndGrabHandler, ServerDndGrabHandler, SourceMetadata, start_dnd};

use crate::picture::{frame, pixels};
use crate::session::state::State;

/// A drop from the browser moves the pointer this often until the app
/// has picked an action (apps report it one motion late), then drops.
const DROP_TICK: Duration = Duration::from_millis(80);

/// The drag icon and its offset from the pointer.
pub type DndIcon = Option<(WlSurface, Point<i32, Logical>)>;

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

impl ClientDndGrabHandler for State {
    fn started(&mut self, source: Option<WlDataSource>, icon: Option<WlSurface>, _seat: Seat<Self>) {
        tracing::debug!("drag started");
        self.dnd_icon = icon.map(|s| (s, Point::default()));
        self.viewer(self.who_points()).send(json!({"t": "dnd", "on": true}));
        self.send_dnd_icon();
        self.toplevel_drag_started(source.as_ref());
    }

    fn dropped(&mut self, _target: Option<WlSurface>, validated: bool, _seat: Seat<Self>) {
        tracing::debug!("drag ended (accepted: {validated})");
        self.dnd_icon = None;
        self.toplevel_drag_ended();
        self.viewer(self.who_points()).send(json!({"t": "dnd", "on": false}));
        self.send_dnd_icon();
    }
}

/// A drop from the browser in progress.
#[derive(Default)]
pub struct BrowserDrop {
    /// Saved (or being saved) files.
    files: Vec<PathBuf>,
    /// The file being written: (index, file).
    open: Option<(usize, File)>,
    /// Dragged text, or the link(s) of a dragged link.
    text: Option<String>,
    uris: Option<String>,
    /// The drop's data has arrived. Before that, apps asking for it get
    /// nothing (Chromium asks as soon as the drag enters it and waits for
    /// the answer, so it can't be held back); after the upload the target
    /// is entered again with a fresh offer.
    ready: bool,
    /// The action the target picked.
    action: Option<DndAction>,
}

impl BrowserDrop {
    fn payload(&self, mime_type: &str) -> String {
        if !self.files.is_empty() {
            if mime_type == "text/uri-list" {
                self.files.iter().map(|p| format!("{}\r\n", file_uri(p))).collect()
            } else {
                self.files.iter().map(|p| p.to_string_lossy().into_owned()).collect::<Vec<_>>().join("\n")
            }
        } else if mime_type == "text/uri-list" {
            self.uris.clone().unwrap_or_default()
        } else {
            self.text.clone().or_else(|| self.uris.clone()).unwrap_or_default()
        }
    }
}

/// Write to an app's pipe without blocking on it.
fn write_pipe(fd: OwnedFd, data: String) {
    std::thread::spawn(move || {
        let _ = File::from(fd).write_all(data.as_bytes());
    });
}

#[derive(Deserialize)]
pub struct DropFile {
    name: String,
}

const BTN_LEFT: u32 = 0x110;


/// A file name from the browser, made safe, not clobbering existing files.
fn target_path(dir: &std::path::Path, name: &str) -> PathBuf {
    let clean: String = name.chars().map(|c| if c == '/' || c == '\0' || c.is_control() { '_' } else { c }).collect();
    let clean = match clean.trim() {
        "" | "." | ".." => "file".to_string(),
        c => c.to_string(),
    };
    let (stem, ext) = match clean.rfind('.') {
        Some(i) if i > 0 => (&clean[..i], &clean[i..]),
        _ => (clean.as_str(), ""),
    };
    let mut path = dir.join(&clean);
    let mut n = 1;
    while path.exists() {
        path = dir.join(format!("{stem} ({n}){ext}"));
        n += 1;
    }
    path
}

fn file_uri(p: &std::path::Path) -> String {
    let mut s = String::from("file://");
    for b in p.to_string_lossy().bytes() {
        if b.is_ascii_alphanumeric() || b"/-._~".contains(&b) {
            s.push(b as char);
        } else {
            s.push_str(&format!("%{b:02X}"));
        }
    }
    s
}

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
        self.browser_drop = Some(BrowserDrop::default());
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
    pub fn browser_drop_begin(&mut self, files: Vec<DropFile>, text: Option<String>, uris: Option<String>) {
        let Some(d) = self.browser_drop.as_mut() else { return };
        d.text = text;
        d.uris = uris;
        if files.is_empty() {
            return;
        }
        let dir = self.config.session.drop_dir.clone();
        if let Err(e) = std::fs::create_dir_all(&dir) {
            tracing::warn!("drop: can't create {}: {e}", dir.display());
            return;
        }
        d.files = files.iter().map(|f| target_path(&dir, &f.name)).collect();
        // Reserve the names now, so files in one drop can't collide.
        for p in &d.files {
            crate::logging::OrLog::or_warn(File::create(p), "drop: reserving a file name");
        }
    }

    /// u32 file index | bytes, in order.
    pub fn browser_drop_data(&mut self, data: &[u8]) {
        let Some(d) = self.browser_drop.as_mut() else { return };
        let Some(idx) = data.get(..4).map(|b| u32::from_le_bytes(b.try_into().unwrap()) as usize) else { return };
        if d.open.as_ref().is_none_or(|(i, _)| *i != idx) {
            d.open = d.files.get(idx).and_then(|p| File::options().append(true).open(p).ok()).map(|f| (idx, f));
        }
        if let Some((_, f)) = d.open.as_mut()
            && let Err(e) = f.write_all(&data[4..]) {
            tracing::warn!("drop: write failed: {e}");
            d.open = None;
        }
    }

    /// Everything's uploaded: drop.
    pub fn browser_drop_end(&mut self) {
        let Some(d) = self.browser_drop.as_mut() else { return };
        d.open = None;
        d.ready = true;
        if !d.files.is_empty() {
            tracing::info!("drop: saved {} file(s) in {}", d.files.len(), self.config.session.drop_dir.display());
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
        // Apps report the action their content picked one motion late
        // (Chromium), so keep moving until one is picked, then drop.
        let mut ticks = 0;
        let _ = self.loop_handle.insert_source(Timer::from_duration(DROP_TICK), move |_, _, state| {
            let Some(d) = state.browser_drop.as_ref() else { return TimeoutAction::Drop };
            ticks += 1;
            if (ticks >= 2 && d.action.is_some_and(|a| !a.is_empty())) || ticks >= 8 {
                state.browser_drag_release();
                return TimeoutAction::Drop;
            }
            let ptr = state.seat.get_pointer().unwrap();
            let (focus, loc) = (state.pointer.focus.clone(), state.pointer.loc);
            let (serial, time) = (SERIAL_COUNTER.next_serial(), state.time());
            ptr.motion(state, focus, &MotionEvent { location: loc, serial, time });
            ptr.frame(state);
            TimeoutAction::ToDuration(DROP_TICK)
        });
    }
}

impl ServerDndGrabHandler for State {
    fn send(&mut self, mime_type: String, fd: OwnedFd, _seat: Seat<Self>) {
        let Some(d) = self.browser_drop.as_ref() else { return };
        // Not uploaded yet: closing the pipe answers "nothing".
        if d.ready {
            write_pipe(fd, d.payload(&mime_type));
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
        self.browser_drop = None;
    }
}
