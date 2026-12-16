//! Apps that remember their windows (xdg-session-management): an app gives
//! each window a name, and when it's started again and opens one by that
//! name, the window comes back the way it was: its place and size, snapped
//! or maximized. ("Session" is the protocol's word for an app's set of
//! windows; a WebDE session has many.)
//!
//! What's kept is what `layout.rs` keeps for a window: its size and the
//! page's placement. It's written to `app-windows/<id>.json` next to the
//! logs every SAVE_EVERY if it changed, and when the app or the session
//! ends; the app keeps the id. When the whole session is restored, the
//! names also say exactly which saved window each one is.
//!
//! smithay has nothing for this protocol, nor do the Rust bindings: they're
//! made here from its XML.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::time::SystemTime;

use serde::{Deserialize, Serialize};
use smithay::reexports::calloop::timer::{TimeoutAction, Timer};
use smithay::reexports::wayland_server::backend::ClientId;
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::reexports::wayland_server::{Client, DataInit, Dispatch, DisplayHandle, GlobalDispatch, New, Resource, WEnum};

use crate::session::layout::{self, SAVE_EVERY, Window};
use crate::session::state::{State, WinKind};

#[allow(dead_code, non_camel_case_types, non_upper_case_globals, non_snake_case, unused, clippy::all)]
mod protocol {
    use smithay::reexports::wayland_protocols::xdg::shell::server::*;
    use smithay::reexports::wayland_server;
    use wayland_server::protocol::*;

    pub mod __interfaces {
        use smithay::reexports::wayland_protocols::xdg::shell::server::__interfaces::*;
        use smithay::reexports::wayland_server::backend as wayland_backend;
        use smithay::reexports::wayland_server::protocol::__interfaces::*;
        wayland_scanner::generate_interfaces!("src/wayland/protocol/xdg-session-management-v1.xml");
    }
    use self::__interfaces::*;
    wayland_scanner::generate_server_code!("src/wayland/protocol/xdg-session-management-v1.xml");
}
use protocol::xdg_session_manager_v1::{self, Reason, XdgSessionManagerV1};
use protocol::xdg_session_v1::{self, XdgSessionV1};
use protocol::xdg_toplevel_session_v1::{self, XdgToplevelSessionV1};

/// Files kept (the longest unused go first), windows in one, and how long
/// a window's name may be.
const KEEP: usize = 200;
const MAX_WINDOWS: usize = 200;

/// An app's windows, by its names for them.
type Saved = BTreeMap<String, Window>;

/// One of an app's sessions, in use.
pub struct AppSession {
    object: XdgSessionV1,
    id: String,
    /// Only opened now, not brought back: its windows come where the user
    /// is, in front.
    launched: bool,
    windows: Vec<(String, WlSurface, XdgToplevelSessionV1)>,
    saved: Saved,
    changed: bool,
}

/// A window its app asked to have back as it was.
pub struct Returning {
    window: Window,
    object: XdgToplevelSessionV1,
}

#[derive(Serialize, Deserialize)]
struct File {
    windows: Saved,
}

fn dir() -> PathBuf {
    crate::logging::dir().join("app-windows")
}

/// The file of a session id (None if it isn't one of ours: it comes from
/// the app, and names a file).
fn path(id: &str) -> Option<PathBuf> {
    (id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit())).then(|| dir().join(format!("{id}.json")))
}

fn load(id: &str) -> Option<Saved> {
    serde_json::from_slice::<File>(&std::fs::read(path(id)?).ok()?).ok().map(|f| f.windows)
}

fn write(id: &str, windows: &Saved) {
    let Some(p) = path(id) else { return };
    let result = (|| -> std::io::Result<()> {
        std::fs::create_dir_all(dir())?;
        let tmp = p.with_extension("tmp");
        std::fs::write(&tmp, serde_json::to_vec(&File { windows: windows.clone() })?)?;
        std::fs::rename(tmp, p)
    })();
    if let Err(e) = result {
        tracing::warn!("can't save an app's windows: {e}");
    }
    let mut files: Vec<(SystemTime, PathBuf)> = std::fs::read_dir(dir())
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
        .collect();
    files.sort_by_key(|f| std::cmp::Reverse(f.0));
    for (_, old) in files.iter().skip(KEEP) {
        let _ = std::fs::remove_file(old);
    }
}

/// A window of an app that was opened anew: its place and size, but on the
/// desktop the user is on, in front, and not hidden or full screen.
fn for_launch(mut w: Window) -> Window {
    if let Some(wm) = w.wm.as_mut().and_then(|wm| wm.as_object_mut()) {
        let full = wm.remove("fs").is_some_and(|f| f == true);
        // Out of full screen, it goes where it was before.
        if let Some(r) = wm.remove("fsRestore").filter(|_| full) {
            for k in ["x", "y"] {
                wm.insert(k.into(), r[k].clone());
            }
            wm.insert("max".into(), (r["maximized"] == true).into());
            wm.insert("tile".into(), r["tiled"].clone());
            w.w = r["w"].as_i64().unwrap_or(0) as i32;
            w.h = r["h"].as_i64().unwrap_or(0) as i32;
        }
        for k in ["z", "desk", "min"] {
            wm.remove(k);
        }
    }
    w
}

impl AppSession {
    /// Note a window as it is now.
    fn note(&mut self, name: &str, now: Window) {
        if self.saved.get(name) != Some(&now) && (self.saved.contains_key(name) || self.saved.len() < MAX_WINDOWS) {
            self.saved.insert(name.into(), now);
            self.changed = true;
        }
    }

    fn save(&mut self) {
        if std::mem::take(&mut self.changed) {
            write(&self.id, &self.saved);
        }
    }
}

pub fn init(dh: &DisplayHandle, state: &smithay::reexports::calloop::LoopHandle<'static, State>) {
    dh.create_global::<State, XdgSessionManagerV1, _>(1, ());
    let _ = state.insert_source(Timer::from_duration(SAVE_EVERY), |_, _, state| {
        state.save_app_sessions();
        TimeoutAction::ToDuration(SAVE_EVERY)
    });
}

impl State {
    /// Which of its app's windows this is (an id for `layout.rs`).
    pub fn app_window_key(&self, surface: &WlSurface) -> Option<String> {
        self.app_sessions.iter().find_map(|s| s.windows.iter().find(|w| w.1 == *surface).map(|w| format!("{}/{}", s.id, w.0)))
    }

    /// Keep how a window is now, for when it comes back.
    pub fn note_app_window(&mut self, surface: &WlSurface) {
        let Some(now) = self.win_for_surface(surface).and_then(|id| self.win(id)).filter(|w| w.mapped).and_then(|w| layout::window(self, w)) else { return };
        for s in &mut self.app_sessions {
            if let Some(name) = s.windows.iter().find(|w| w.1 == *surface).map(|w| w.0.clone()) {
                s.note(&name, now.clone());
            }
        }
    }

    pub fn save_app_sessions(&mut self) {
        let live: Vec<WlSurface> = self.app_sessions.iter().flat_map(|s| s.windows.iter().map(|w| w.1.clone())).collect();
        for surface in live {
            self.note_app_window(&surface);
        }
        for s in &mut self.app_sessions {
            s.save();
        }
    }

    /// A window is gone: the last its app sessions know of it is kept.
    pub fn app_window_closed(&mut self, surface: &WlSurface) {
        for s in &mut self.app_sessions {
            s.windows.retain(|w| w.1 != *surface);
        }
    }

    /// A window's first configure is next: it says if the window comes back
    /// as it was, and at what size.
    pub fn app_window_configure(&mut self, id: u32) {
        let Some(w) = self.win(id) else { return };
        if let (Some(r), WinKind::Toplevel(t)) = (&w.returning, &w.kind) {
            r.object.restored();
            layout::size(t, &r.window);
        }
    }

    /// A window is about to be shown: its placement, if it comes back.
    pub fn app_window_shown(&mut self, id: u32) {
        if let Some(w) = self.win_mut(id)
            && let Some(r) = w.returning.take() {
            w.wm = r.window.wm;
        }
    }

    fn end_app_session(&mut self, object: &XdgSessionV1) -> Option<AppSession> {
        let i = self.app_sessions.iter().position(|s| s.object == *object)?;
        let live: Vec<WlSurface> = self.app_sessions[i].windows.iter().map(|w| w.1.clone()).collect();
        for surface in live {
            self.note_app_window(&surface);
        }
        Some(self.app_sessions.remove(i))
    }
}

impl GlobalDispatch<XdgSessionManagerV1, ()> for State {
    fn bind(_: &mut State, _: &DisplayHandle, _: &Client, new: New<XdgSessionManagerV1>, _: &(), init: &mut DataInit<'_, State>) {
        init.init(new, ());
    }
}

impl Dispatch<XdgSessionManagerV1, ()> for State {
    fn request(state: &mut State, _: &Client, manager: &XdgSessionManagerV1, request: xdg_session_manager_v1::Request, _: &(), _: &DisplayHandle, init: &mut DataInit<'_, State>) {
        let xdg_session_manager_v1::Request::GetSession { id, reason, session_id } = request else { return };
        let object = init.init(id, ());
        let WEnum::Value(reason) = reason else {
            manager.post_error(xdg_session_manager_v1::Error::InvalidReason, "unknown reason");
            return;
        };
        // In use already: it's this one's from now on, unless the same app
        // asks twice.
        if let Some(old) = state.app_sessions.iter().find(|s| Some(&s.id) == session_id.as_ref()).map(|s| s.object.clone()) {
            if old.id().same_client_as(&object.id()) {
                manager.post_error(xdg_session_manager_v1::Error::InUse, "the session is in use");
                return;
            }
            if let Some(mut s) = state.end_app_session(&old) {
                s.save();
            }
            old.replaced();
        }
        let (id, saved) = match session_id.and_then(|id| load(&id).map(|w| (id, w))) {
            Some((id, saved)) => {
                object.restored();
                (id, saved)
            }
            None => {
                let id = crate::login::access::random_hex(16);
                object.created(id.clone());
                (id, Saved::new())
            }
        };
        tracing::debug!("app session {id} ({reason:?}): {} windows kept", saved.len());
        // (Written even if empty: the app may ask for the id next time.)
        state.app_sessions.push(AppSession { object, id, launched: reason == Reason::Launch, windows: Vec::new(), saved, changed: true });
    }
}

impl Dispatch<XdgSessionV1, ()> for State {
    fn request(state: &mut State, _: &Client, object: &XdgSessionV1, request: xdg_session_v1::Request, _: &(), _: &DisplayHandle, init: &mut DataInit<'_, State>) {
        use xdg_session_v1::{Error, Request};
        let i = state.app_sessions.iter().position(|s| s.object == *object);
        let (id, toplevel, name, restore) = match request {
            Request::AddToplevel { id, toplevel, name } => (id, toplevel, name, false),
            Request::RestoreToplevel { id, toplevel, name } => (id, toplevel, name, true),
            Request::RemoveToplevel { name } => {
                if let Some(s) = i.map(|i| &mut state.app_sessions[i]) {
                    s.windows.retain(|w| w.0 != name);
                    s.changed |= s.saved.remove(&name).is_some();
                }
                return;
            }
            Request::Remove => {
                if let Some(s) = state.end_app_session(object)
                    && let Some(p) = path(&s.id) {
                    let _ = std::fs::remove_file(p);
                }
                return;
            }
            _ => return,
        };
        let window = init.init(id, object.clone());
        // Replaced by another app's: it does nothing any more.
        let Some(i) = i else { return };
        let Some(surface) = state.xdg_shell_state.get_toplevel(&toplevel).map(|t| t.wl_surface().clone()) else { return };
        if state.app_sessions[i].windows.iter().any(|w| w.0 == name) {
            object.post_error(Error::NameInUse, "another window has this name");
            return;
        }
        if state.app_window_key(&surface).is_some() {
            object.post_error(Error::AlreadyAdded, "the window is in a session already");
            return;
        }
        let Some(id) = state.win_for_surface(&surface) else { return };
        let s = &mut state.app_sessions[i];
        s.windows.push((name.clone(), surface, window.clone()));
        if !restore {
            // A new window, even by a name used before.
            s.changed |= s.saved.remove(&name).is_some();
            return;
        }
        let kept = s.saved.get(&name).cloned().map(|w| if s.launched { for_launch(w) } else { w });
        let w = state.win_mut(id).unwrap();
        if matches!(&w.kind, WinKind::Toplevel(t) if t.is_initial_configure_sent()) {
            object.post_error(Error::AlreadyMapped, "the window was committed before it was restored");
            return;
        }
        w.returning = kept.map(|kept| Returning { window: kept, object: window });
    }

    fn destroyed(state: &mut State, _: ClientId, object: &XdgSessionV1, _: &()) {
        if let Some(mut s) = state.end_app_session(object) {
            s.save();
        }
    }
}

impl Dispatch<XdgToplevelSessionV1, XdgSessionV1> for State {
    fn request(state: &mut State, _: &Client, object: &XdgToplevelSessionV1, request: xdg_toplevel_session_v1::Request, session: &XdgSessionV1, _: &DisplayHandle, _: &mut DataInit<'_, State>) {
        let xdg_toplevel_session_v1::Request::Rename { name } = request else { return };
        let Some(s) = state.app_sessions.iter_mut().find(|s| s.object == *session) else { return };
        let Some(i) = s.windows.iter().position(|w| w.2 == *object) else { return };
        if s.windows.iter().any(|w| w.0 == name) {
            session.post_error(xdg_session_v1::Error::NameInUse, "another window has this name");
            return;
        }
        let old = std::mem::replace(&mut s.windows[i].0, name.clone());
        if let Some(w) = s.saved.remove(&old) {
            s.saved.insert(name, w);
        }
        s.changed = true;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn kept(wm: serde_json::Value) -> Window {
        Window { app_id: "a".into(), title: "t".into(), x11: false, key: None, w: 1280, h: 800, wm: Some(wm) }
    }

    #[test]
    fn opened_anew_a_window_comes_to_the_user() {
        let w = for_launch(kept(json!({"x": 10, "y": 20, "z": 7, "desk": 3, "min": true, "max": false, "tile": "left"})));
        assert_eq!(w.wm, Some(json!({"x": 10, "y": 20, "max": false, "tile": "left"})));
        assert_eq!((w.w, w.h), (1280, 800));
        let w = for_launch(kept(json!({"x": 0, "y": 0, "fs": true, "max": false, "fsRestore": {"x": 50, "y": 60, "w": 400, "h": 300, "maximized": false}})));
        assert_eq!(w.wm, Some(json!({"x": 50, "y": 60, "max": false, "tile": null})));
        assert_eq!((w.w, w.h), (400, 300));
    }

    #[test]
    fn ids_name_only_our_files() {
        assert!(path("../../../../etc/passwd").is_none());
        assert!(path(&"../".repeat(16)[..32]).is_none());
        assert!(path(&crate::login::access::random_hex(16)).is_some());
    }
}
