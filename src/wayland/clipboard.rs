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
//! Text (plain and formatted) and PNG images are bridged to the browser, and
//! files pasted there come over and are saved (see upload.rs). The other way,
//! where a page can't put files on the clipboard, it's told of a download
//! (see downloads.rs). Primary selection (middle-click) is shared between
//! Wayland and X11 apps only.

use std::io::{PipeReader, Read, Write};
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
use crate::wayland::upload::{Upload, UploadFile};
use crate::web;

/// Mime types apps use for plain text, most preferred first.
const TEXT_MIMES: [&str; 5] = ["text/plain;charset=utf-8", "text/plain", "UTF8_STRING", "STRING", "TEXT"];
const IMAGE_MIME: &str = "image/png";
const HTML_MIME: &str = "text/html";
pub const FILES_MIME: &str = "text/uri-list";
/// Apps would take HTML that doesn't say its encoding for something else than UTF-8.
const HTML_CHARSET: &str = "<meta http-equiv=\"content-type\" content=\"text/html; charset=utf-8\">";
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

/// HTML as an app gives it: UTF-8 mostly, but X11 apps of old have UTF-16.
fn html_text(data: &[u8]) -> String {
    let utf16 = |le: bool, data: &[u8]| {
        let units: Vec<u16> = data.as_chunks::<2>().0.iter().map(|b| if le { u16::from_le_bytes(*b) } else { u16::from_be_bytes(*b) }).collect();
        String::from_utf16_lossy(&units)
    };
    let text = match data {
        [0xff, 0xfe, rest @ ..] => utf16(true, rest),
        [0xfe, 0xff, rest @ ..] => utf16(false, rest),
        _ => String::from_utf8_lossy(data).into_owned(),
    };
    text.trim_end_matches('\0').to_string()
}

/// What an app writes into a pipe, up to MAX_BYTES.
pub fn read_all(reader: PipeReader) -> Option<Vec<u8>> {
    let mut data = Vec::new();
    match reader.take(MAX_BYTES).read_to_end(&mut data) {
        Ok(_) => Some(data),
        Err(e) => {
            tracing::warn!("clipboard read: {e}");
            None
        }
    }
}

fn current_owner(seat: &Seat<State>, ty: SelectionTarget) -> Option<ClipSource> {
    match ty {
        SelectionTarget::Clipboard => current_data_device_selection_userdata(seat).map(|d| d.clone()),
        SelectionTarget::Primary => current_primary_selection_userdata(seat).map(|d| d.clone()),
    }
}

/// What an app copied, being read for the browser.
#[derive(Default)]
struct Copied {
    text: Option<PipeReader>,
    /// The same text, formatted.
    html: Option<PipeReader>,
    /// Only asked for without text.
    image: Option<PipeReader>,
    /// Files, as `text/uri-list` (or links).
    files: Option<PipeReader>,
}

impl Copied {
    /// Of the types offered, `ask` for those the browser gets.
    fn ask(mimes: &[String], mut ask: impl FnMut(&str) -> Option<PipeReader>) -> Copied {
        let mut get = |mime: &str| mimes.iter().any(|m| m == mime).then(|| ask(mime)).flatten();
        let text = TEXT_MIMES.iter().find(|t| mimes.iter().any(|m| m == *t)).and_then(|m| get(m));
        let (html, image) = if text.is_some() { (get(HTML_MIME), None) } else { (None, get(IMAGE_MIME)) };
        Copied { text, html, image, files: get(FILES_MIME) }
    }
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
            // Cleared: the browser should stop assuming apps already have
            // its text. (Not when a Wayland app that had it quits: Smithay
            // doesn't say.)
            self.viewer(self.who_uses()).send(json!({"t": "clipboard_cleared"}));
            return;
        };
        // This runs before smithay has recorded the new selection on the
        // seat, so requesting its data right now fails; do it once the
        // current dispatch is done.
        self.loop_handle.insert_idle(move |state| {
            if state.viewer(state.who_uses()).web.is_none() {
                return;
            }
            let copied = Copied::ask(&mimes, |mime| {
                let (reader, writer) = std::io::pipe().ok()?;
                match request_data_device_client_selection(&state.seat, mime.into(), OwnedFd::from(writer)) {
                    Ok(()) => Some(reader),
                    Err(e) => {
                        tracing::warn!("clipboard request: {e:?}");
                        None
                    }
                }
            });
            state.forward_to_browser(copied);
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
    /// Read what an app copied and send it to the browser. Reads on threads,
    /// so a slow app can't block us.
    fn forward_to_browser(&mut self, copied: Copied) {
        // (A browser only lets the tab in front have its clipboard.)
        let Some((_, tx)) = &self.viewer(self.who_uses()).web else { return };
        let (tx, offers) = (tx.clone(), self.offers.clone());
        std::thread::spawn(move || {
            // (Together: an app may write them all at once.)
            let read = |r: Option<PipeReader>| r.map(|r| std::thread::spawn(move || read_all(r)));
            let got = [copied.text, copied.html, copied.image, copied.files].map(read);
            let [text, html, image, files] = got.map(|t| t.and_then(|t| t.join().ok().flatten()));
            let html = html.map(|d| html_text(&d)).filter(|h| !h.is_empty());
            let files = files.and_then(|list| offers.offer(&list));
            if text.is_some() || files.is_some() {
                let mut m = json!({"t": "clipboard"});
                if let Some(text) = text {
                    tracing::debug!("app copied {} bytes of text", text.len());
                    m["text"] = String::from_utf8_lossy(&text).into();
                }
                if let Some(html) = html {
                    m["html"] = html.into();
                }
                if let Some(files) = files {
                    tracing::debug!("app copied {} file(s)", files["count"]);
                    m["files"] = files;
                }
                let _ = tx.send(web::text(m.to_string()));
            } else if let Some(png) = image {
                tracing::debug!("app copied a picture of {} bytes", png.len());
                // u8 kind=3 | PNG bytes
                let mut b = Vec::with_capacity(png.len() + 1);
                b.push(3u8);
                b.extend_from_slice(&png);
                let _ = tx.send(Message::Binary(b.into()));
            }
        });
        // Make sure the app sees the request now, not at the next event.
        let _ = self.dh.flush_clients();
    }

    /// Text on the browser's clipboard; `html` is the same, formatted.
    pub fn set_clipboard_text(&mut self, text: String, html: Option<String>) {
        let mut items: Vec<(String, Vec<u8>)> = TEXT_MIMES.iter().map(|m| (m.to_string(), text.clone().into_bytes())).collect();
        if let Some(html) = html {
            items.push((HTML_MIME.into(), format!("{HTML_CHARSET}{html}").into_bytes()));
        }
        self.set_clipboard(items);
    }

    /// The text on the clipboard, whoever put it there, to be read from the
    /// pipe (on another thread: its app writes it when it gets to it). None:
    /// there's no text.
    pub fn clipboard_text(&mut self) -> Option<PipeReader> {
        let owner = current_owner(&self.seat, SelectionTarget::Clipboard);
        TEXT_MIMES.iter().find_map(|mime| {
            let (reader, writer) = std::io::pipe().ok()?;
            let writer = OwnedFd::from(writer);
            match &owner {
                Some(ClipSource::Browser(data)) => {
                    data.items.iter().find(|(m, _)| m == mime)?;
                    write_bytes(data.clone(), mime.to_string(), writer);
                }
                Some(ClipSource::X11) => {
                    self.xwm.as_mut()?.send_selection(SelectionTarget::Clipboard, mime.to_string(), writer, self.loop_handle.clone()).ok()?;
                }
                None => request_data_device_client_selection(&self.seat, mime.to_string(), writer).ok()?,
            }
            let _ = self.dh.flush_clients();
            Some(reader)
        })
    }

    /// A picture (PNG) on the browser's clipboard.
    pub fn set_clipboard_image(&mut self, png: Vec<u8>) {
        self.set_clipboard(vec![(IMAGE_MIME.into(), png)]);
    }

    /// Files are pasted in the browser: their contents follow (binary kind
    /// 4), then `paste_end`.
    pub fn paste_begin(&mut self, files: Vec<UploadFile>) {
        self.pasted = Some(Upload::begin(&self.config.session.drop_dir, &files));
    }

    pub fn paste_data(&mut self, data: &[u8]) {
        if let Some(up) = self.pasted.as_mut() {
            up.data(data);
        }
    }

    /// They're all here: on the clipboard as a file manager puts them.
    pub fn paste_end(&mut self) {
        let Some(mut up) = self.pasted.take() else { return };
        if let Some(failed) = up.end() {
            self.error_to_page(failed);
        }
        if up.saved().next().is_none() {
            return;
        }
        let uris = up.uri_list();
        let mut items: Vec<(String, Vec<u8>)> = vec![
            ("text/uri-list".into(), uris.clone().into_bytes()),
            // GNOME's and most other file managers; KDE's goes by the first.
            ("x-special/gnome-copied-files".into(), format!("copy\n{}", uris.trim_end().replace("\r\n", "\n")).into_bytes()),
        ];
        // A single picture can be pasted as one, too.
        if let (Some(path), 1) = (up.saved().next(), up.saved().count())
            && path.extension().is_some_and(|e| e.eq_ignore_ascii_case("png"))
            && std::fs::metadata(path).is_ok_and(|m| m.len() <= MAX_BYTES)
            && let Ok(png) = std::fs::read(path) {
            items.push((IMAGE_MIME.into(), png));
        }
        items.extend(TEXT_MIMES.iter().map(|m| (m.to_string(), up.paths().into_bytes())));
        self.set_clipboard(items);
    }

    /// Make what came from the browser the clipboard selection for every app.
    fn set_clipboard(&mut self, items: Vec<(String, Vec<u8>)>) {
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
        let copied = Copied::ask(&mimes, |mime| {
            let (reader, writer) = std::io::pipe().ok()?;
            match self.xwm.as_mut()?.send_selection(ty, mime.into(), OwnedFd::from(writer), self.loop_handle.clone()) {
                Ok(()) => Some(reader),
                Err(e) => {
                    tracing::warn!("X11 clipboard read: {e:?}");
                    None
                }
            }
        });
        self.forward_to_browser(copied);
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
                SelectionTarget::Clipboard => {
                    clear_data_device_selection(&self.dh, &self.seat);
                    // As for a Wayland app's (see `new_selection`, which
                    // isn't called for this).
                    self.viewer(self.who_uses()).send(json!({"t": "clipboard_cleared"}));
                }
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

#[cfg(test)]
mod tests {
    use super::html_text;

    #[test]
    fn html_in_either_encoding() {
        assert_eq!(html_text("<b>é</b>".as_bytes()), "<b>é</b>");
        assert_eq!(html_text(&[0xff, 0xfe, b'<', 0, 0xe9, 0, 0, 0]), "<é");
        assert_eq!(html_text(&[0xfe, 0xff, 0, b'<', 0, 0xe9]), "<é");
        assert_eq!(html_text(b""), "");
    }
}
