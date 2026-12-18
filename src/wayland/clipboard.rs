//! Clipboard bridge between Wayland apps, X11 apps (via Xwayland) and the
//! browser.
//!
//! The Wayland seat's selection is the hub. Its owner is one of:
//! - a Wayland app (an ordinary client selection),
//! - the browser (a compositor-owned selection holding `ClipSource::Browser`),
//! - an X11 app (a compositor-owned selection marked `ClipSource::X11`; data
//!   is fetched from the X server on demand).
//!
//! Whenever the clipboard changes on the host side, its content is also
//! pushed to the browser; content from the browser arrives before pastes.
//! Text and PNG images are bridged to the browser. Primary selection
//! (middle-click) is shared between Wayland and X11 apps only.

use std::io::{Read, Write};
use std::os::fd::OwnedFd;
use std::sync::Arc;

use serde_json::json;
use smithay::input::Seat;
use smithay::wayland::selection::data_device::{
    clear_data_device_selection, current_data_device_selection_userdata, request_data_device_client_selection,
    set_data_device_selection,
};
use smithay::wayland::selection::ext_data_control::{DataControlHandler as ExtDataControlHandler, DataControlState as ExtDataControlState};
use smithay::wayland::selection::primary_selection::{
    clear_primary_selection, current_primary_selection_userdata, request_primary_client_selection,
    set_primary_selection,
};
use smithay::wayland::selection::wlr_data_control::{DataControlHandler as WlrDataControlHandler, DataControlState as WlrDataControlState};
use smithay::wayland::selection::{SelectionHandler, SelectionSource, SelectionTarget};
use smithay::{delegate_data_control, delegate_ext_data_control};
use tungstenite::Message;

use crate::session::state::State;
use crate::web;

/// Mime types apps use for plain text, most preferred first.
const TEXT_MIMES: [&str; 5] = ["text/plain;charset=utf-8", "text/plain", "UTF8_STRING", "STRING", "TEXT"];
const IMAGE_MIME: &str = "image/png";
/// Don't shovel arbitrarily large clipboards into the browser.
const MAX_BYTES: u64 = 32 << 20;

/// Clipboard content that came from the browser.
#[derive(Debug, Default)]
pub struct ClipData {
    pub items: Vec<(String, Vec<u8>)>,
}

/// Who owns a compositor-owned selection.
#[derive(Debug, Clone)]
pub enum ClipSource {
    Browser(Arc<ClipData>),
    X11,
}

fn write_bytes(data: Arc<ClipData>, mime: String, fd: OwnedFd) {
    std::thread::spawn(move || {
        if let Some((_, bytes)) = data.items.iter().find(|(m, _)| *m == mime) {
            let _ = std::fs::File::from(fd).write_all(bytes);
        }
    });
}

fn current_owner(seat: &Seat<State>, ty: SelectionTarget) -> Option<ClipSource> {
    match ty {
        SelectionTarget::Clipboard => current_data_device_selection_userdata(seat).map(|d| d.clone()),
        SelectionTarget::Primary => current_primary_selection_userdata(seat).map(|d| d.clone()),
    }
}

/// Which of the offered mime types to send to the browser, if any.
fn browser_mime(mimes: &[String]) -> Option<(String, bool)> {
    if let Some(m) = TEXT_MIMES.iter().find(|m| mimes.iter().any(|x| x == *m)) {
        return Some((m.to_string(), true));
    }
    mimes.iter().any(|m| m == IMAGE_MIME).then(|| (IMAGE_MIME.to_string(), false))
}

impl SelectionHandler for State {
    type SelectionUserData = ClipSource;

    /// A Wayland app set (or cleared) a selection.
    fn new_selection(&mut self, ty: SelectionTarget, source: Option<SelectionSource>, seat: Seat<Self>) {
        // `None` is either a clear or one of our own selections (browser/X11).
        if source.is_none() && current_owner(&seat, ty).is_some() {
            return;
        }
        // X11 apps should see Wayland apps' selections too.
        let mimes = source.as_ref().map(|s| s.mime_types());
        if let Some(xwm) = self.xwm.as_mut() {
            let _ = xwm.new_selection(ty, mimes.clone());
        }
        self.sync_xwm();
        if ty != SelectionTarget::Clipboard {
            return;
        }
        let Some(mimes) = mimes else {
            // Cleared (e.g. the owning app quit): the browser should stop
            // assuming apps already have its text.
            self.viewer(self.who_uses()).send(json!({"t": "clipboard_cleared"}));
            return;
        };
        // This runs before smithay has recorded the new selection on the
        // seat, so requesting its data right now fails; do it once the
        // current dispatch is done.
        self.loop_handle.insert_idle(move |state| {
            let Some((mime, is_text)) = browser_mime(&mimes) else { return };
            if state.viewer(state.who_uses()).web.is_none() {
                return;
            }
            let Ok((reader, writer)) = std::io::pipe() else { return };
            match request_data_device_client_selection(&state.seat, mime.clone(), OwnedFd::from(writer)) {
                Ok(()) => state.forward_to_browser(reader, mime, is_text),
                Err(e) => tracing::warn!("clipboard request: {e:?}"),
            }
        });
    }

    /// A Wayland app is pasting a compositor-owned selection.
    fn send_selection(
        &mut self,
        ty: SelectionTarget,
        mime_type: String,
        fd: OwnedFd,
        _seat: Seat<Self>,
        user_data: &ClipSource,
    ) {
        match user_data {
            ClipSource::Browser(data) => write_bytes(data.clone(), mime_type, fd),
            ClipSource::X11 => {
                if let Some(xwm) = self.xwm.as_mut()
                    && let Err(e) = xwm.send_selection(ty, mime_type, fd, self.loop_handle.clone()) {
                    tracing::warn!("X11 selection transfer: {e:?}");
                }
            }
        }
    }
}

impl State {
    /// Read clipboard data from `reader` (filled by an app) and send it to
    /// the browser. Reads on a thread so a slow app can't block us.
    fn forward_to_browser(&mut self, reader: std::io::PipeReader, mime: String, is_text: bool) {
        // (A browser only lets the tab in front have its clipboard.)
        let Some((_, tx)) = &self.viewer(self.who_uses()).web else { return };
        let tx = tx.clone();
        std::thread::spawn(move || {
            let mut data = Vec::new();
            if let Err(e) = reader.take(MAX_BYTES).read_to_end(&mut data) {
                return tracing::warn!("clipboard read: {e}");
            }
            tracing::debug!("app copied {} bytes of {mime}", data.len());
            let msg = if is_text {
                web::text(json!({"t": "clipboard", "text": String::from_utf8_lossy(&data)}).to_string())
            } else {
                // u8 kind=3 | PNG bytes
                let mut b = Vec::with_capacity(data.len() + 1);
                b.push(3u8);
                b.extend_from_slice(&data);
                Message::Binary(b.into())
            };
            let _ = tx.send(msg);
        });
        // Make sure the app sees the request now, not at the next event.
        let _ = self.dh.flush_clients();
    }

    /// Make browser clipboard content the clipboard selection for every app.
    pub fn set_clipboard_from_browser(&mut self, text: Option<String>, png: Option<Vec<u8>>) {
        let mut items = Vec::new();
        if let Some(text) = text {
            for m in TEXT_MIMES {
                items.push((m.to_string(), text.clone().into_bytes()));
            }
        }
        if let Some(png) = png {
            items.push((IMAGE_MIME.to_string(), png));
        }
        if items.is_empty() {
            return;
        }
        let mimes: Vec<String> = items.iter().map(|(m, _)| m.clone()).collect();
        set_data_device_selection(&self.dh, &self.seat, mimes.clone(), ClipSource::Browser(Arc::new(ClipData { items })));
        if let Some(xwm) = self.xwm.as_mut() {
            let _ = xwm.new_selection(SelectionTarget::Clipboard, Some(mimes));
        }
        self.sync_xwm();
    }

    /// Wait until the X server has processed our requests so far.
    ///
    /// The browser pushes its clipboard right before forwarding the paste
    /// key. Taking over the X selection is asynchronous (and smithay doesn't
    /// even flush it), so an X app that owned the clipboard could still think
    /// it does when the key arrives, and paste its old content. After a
    /// round trip, the server has sent the old owner its SelectionClear,
    /// which that app then reads before any later key event.
    /// `get_client_pid` is the only public smithay call that round-trips.
    fn sync_xwm(&mut self) {
        if self.xwm.is_some()
            && let Some(x) = self.x11_windows.first() {
            let _ = x.get_client_pid();
        }
    }

    // ---- called from the X11 window manager (see xwayland.rs) ----

    /// An X11 app copied something.
    pub fn x11_new_selection(&mut self, ty: SelectionTarget, mimes: Vec<String>) {
        match ty {
            SelectionTarget::Clipboard => set_data_device_selection(&self.dh, &self.seat, mimes.clone(), ClipSource::X11),
            SelectionTarget::Primary => set_primary_selection(&self.dh, &self.seat, mimes.clone(), ClipSource::X11),
        }
        if ty != SelectionTarget::Clipboard || self.viewer(self.who_uses()).web.is_none() {
            return;
        }
        let Some((mime, is_text)) = browser_mime(&mimes) else { return };
        let Ok((reader, writer)) = std::io::pipe() else { return };
        let Some(xwm) = self.xwm.as_mut() else { return };
        match xwm.send_selection(ty, mime.clone(), OwnedFd::from(writer), self.loop_handle.clone()) {
            Ok(()) => self.forward_to_browser(reader, mime, is_text),
            Err(e) => tracing::warn!("X11 clipboard read: {e:?}"),
        }
    }

    /// An X11 app is pasting; the data lives on the Wayland side.
    pub fn x11_send_selection(&mut self, ty: SelectionTarget, mime: String, fd: OwnedFd) {
        tracing::debug!("X11 app pastes {ty:?} as {mime}");
        let result = match current_owner(&self.seat, ty) {
            Some(ClipSource::Browser(data)) => {
                write_bytes(data, mime, fd);
                Ok(())
            }
            Some(ClipSource::X11) => Ok(()), // X handles its own transfers
            None => match ty {
                SelectionTarget::Clipboard => {
                    request_data_device_client_selection(&self.seat, mime, fd).map_err(|e| format!("{e:?}"))
                }
                SelectionTarget::Primary => {
                    request_primary_client_selection(&self.seat, mime, fd).map_err(|e| format!("{e:?}"))
                }
            },
        };
        if let Err(e) = result {
            tracing::warn!("selection for X11 app: {e}");
        }
        let _ = self.dh.flush_clients();
    }

    /// The X11 app owning a selection gave it up.
    pub fn x11_cleared_selection(&mut self, ty: SelectionTarget) {
        if matches!(current_owner(&self.seat, ty), Some(ClipSource::X11)) {
            match ty {
                SelectionTarget::Clipboard => clear_data_device_selection(&self.dh, &self.seat),
                SelectionTarget::Primary => clear_primary_selection(&self.dh, &self.seat),
            }
        }
    }
}

// Data-control protocols let clipboard tools (wl-copy/wl-paste, clipboard
// managers) work without a focused window.

impl ExtDataControlHandler for State {
    fn data_control_state(&self) -> &ExtDataControlState {
        &self.ext_data_control_state
    }
}

impl WlrDataControlHandler for State {
    fn data_control_state(&self) -> &WlrDataControlState {
        &self.wlr_data_control_state
    }
}

delegate_ext_data_control!(State);
delegate_data_control!(State);
