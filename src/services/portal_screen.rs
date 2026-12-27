//! The ScreenCast portal: an app shares the screen. The page asks the user,
//! and the browser lets them choose what: a screen, a window or a tab of the
//! device they're on. Part of the backend in portal.rs; the pictures:
//! src/session/screens.rs.

use std::collections::HashMap;
use std::sync::Arc;

use serde_json::{Value as Json, json};
use zbus::object_server::{ObjectServer, SignalEmitter};
use zbus::{OwnedObjectPath, OwnedVariant, Structure, Variant};

use crate::logging::OrLog;
use crate::server::polkit::{Slot, Wait};
use crate::services::portal::{Ctx, Event, ReqKind, Request};
use crate::services::portal_files::opt;

/// The portal's source types.
const MONITOR: u32 = 1;
const WINDOW: u32 = 2;
/// Its cursor modes: none, or drawn into the picture. (Browsers don't give
/// it apart.)
const CURSOR_HIDDEN: u32 = 1;
const CURSOR_DRAWN: u32 = 2;

/// Its answers.
const DONE: u32 = 0;
const CANCELLED: u32 = 1;
const FAILED: u32 = 2;

/// Its persist mode: until the app ends.
const WHILE_IT_RUNS: u32 = 1;
/// Whose restore data it is, and its form: the share's id.
const RESTORE_VENDOR: &str = "WebDE";
const RESTORE_VERSION: u32 = 1;

type Results = HashMap<String, OwnedVariant>;

/// An app's wish to share the screen.
#[derive(Default)]
pub(super) struct ScreenSession {
    hide_cursor: bool,
    /// It would like to come back to what the user chose, without another
    /// question.
    persist: bool,
    /// It did before, and that's this share.
    again: Option<u32>,
    /// What's shared, once it is (its id in src/session/screens.rs).
    share: Option<u32>,
}

pub(super) struct ScreenCast {
    pub(super) ctx: Ctx,
}

#[zbus::interface(name = "org.freedesktop.impl.portal.ScreenCast")]
impl ScreenCast {
    async fn create_session(
        &self,
        #[zbus(object_server)] server: &ObjectServer,
        _handle: OwnedObjectPath,
        session_handle: OwnedObjectPath,
        _app_id: String,
        _options: HashMap<String, OwnedVariant>,
    ) -> (u32, Results) {
        self.ctx.shared.lock().unwrap().screens.insert(session_handle.clone(), ScreenSession::default());
        let _ = server.at(&session_handle, CastSession { ctx: self.ctx.clone() }).await;
        (DONE, Results::new())
    }

    /// What the app would like. Only the cursor is ours to follow: the
    /// browser's own dialog offers what it offers.
    async fn select_sources(&self, _handle: OwnedObjectPath, session_handle: OwnedObjectPath, _app_id: String, options: HashMap<String, OwnedVariant>) -> (u32, Results) {
        let mut g = self.ctx.shared.lock().unwrap();
        let Some(s) = g.screens.get_mut(&session_handle) else { return (FAILED, Results::new()) };
        s.hide_cursor = opt::<u32>(&options, "cursor_mode") == Some(CURSOR_HIDDEN);
        s.persist = opt::<u32>(&options, "persist_mode").is_some_and(|m| m != 0);
        s.again = opt::<Structure>(&options, "restore_data").and_then(|d| restored(&d));
        (DONE, Results::new())
    }

    async fn start(
        &self,
        #[zbus(object_server)] server: &ObjectServer,
        handle: OwnedObjectPath,
        session_handle: OwnedObjectPath,
        app_id: String,
        _parent_window: String,
        _options: HashMap<String, OwnedVariant>,
    ) -> (u32, Results) {
        let again = self.ctx.shared.lock().unwrap().screens.get(&session_handle).and_then(|s| s.again);
        if let Some(id) = again {
            let slot = Arc::new(Slot::new());
            let _ = self.ctx.events.send(Event::ScreenAgain(id, slot.clone()));
            let reply = Wait(slot).await;
            if !reply.is_null() {
                return self.given(&session_handle, id, &reply);
            }
        }
        let slot = Arc::new(Slot::new());
        let (id, msg) = {
            let mut g = self.ctx.shared.lock().unwrap();
            let Some(hide_cursor) = g.screens.get(&session_handle).map(|s| s.hide_cursor) else { return (FAILED, Results::new()) };
            let id = g.next;
            g.next += 1;
            let msg = json!({"t": "screen_request", "id": id, "app": app_id, "cursor": !hide_cursor});
            g.dialogs.insert(id, (msg.clone(), slot.clone()));
            (id, msg)
        };
        let _ = server.at(&handle, Request { ctx: self.ctx.clone(), kind: ReqKind::Screen(id) }).await;
        let _ = self.ctx.to_page.send(msg);
        let reply = Wait(slot).await;
        let _ = server.remove::<Request, _>(&handle).await;
        self.given(&session_handle, id, &reply)
    }

    #[zbus(property)]
    fn available_source_types(&self) -> u32 {
        MONITOR | WINDOW
    }

    #[zbus(property)]
    fn available_cursor_modes(&self) -> u32 {
        CURSOR_HIDDEN | CURSOR_DRAWN
    }

    /// 5: the streams' sizes and types, and restoring.
    #[zbus(property, name = "version")]
    fn version(&self) -> u32 {
        5
    }
}

impl ScreenCast {
    /// The answer to an app that gets share `id` (`reply`: ScreenDone's).
    fn given(&self, session: &OwnedObjectPath, id: u32, reply: &Json) -> (u32, Results) {
        let number = |k: &str| reply[k].as_u64().map(|n| n as u32);
        let (Some(node), Some(w), Some(h)) = (number("node"), number("w"), number("h")) else { return (CANCELLED, Results::new()) };
        let persist;
        {
            let mut g = self.ctx.shared.lock().unwrap();
            let Some(s) = g.screens.get_mut(session) else {
                // The app went while the browser asked.
                let _ = self.ctx.events.send(Event::ScreenEnded(id));
                return (FAILED, Results::new());
            };
            s.share = Some(id);
            persist = s.persist;
        }
        let kind = if reply["screen"].as_bool() == Some(true) { MONITOR } else { WINDOW };
        let props: HashMap<&str, Variant> = HashMap::from([("source_type", Variant::U32(kind)), ("size", Variant::from((w as i32, h as i32)))]);
        let mut results = Results::new();
        if let Ok(v) = OwnedVariant::try_from(Variant::from(vec![(node, props)])) {
            results.insert("streams".into(), v);
        }
        // For as long as the app runs at most: `ScreenAgain` says whether
        // there's anything left to come back to.
        if persist && let Ok(v) = OwnedVariant::try_from(Variant::from((RESTORE_VENDOR, RESTORE_VERSION, Variant::U32(id)))) {
            results.insert("restore_data".into(), v);
            results.insert("persist_mode".into(), WHILE_IT_RUNS.into());
        }
        (DONE, results)
    }
}

/// The share in restore data of ours.
fn restored(data: &Structure) -> Option<u32> {
    match data.fields() {
        [Variant::Str(vendor), Variant::U32(RESTORE_VERSION), Variant::Variant(id)] if vendor.as_str() == RESTORE_VENDOR => match **id {
            Variant::U32(id) => Some(id),
            _ => None,
        },
        _ => None,
    }
}

/// The user stopped sharing: tell the app.
pub(super) fn stopped(conn: &zbus::Connection, ctx: &Ctx, share: u32) {
    let handle = {
        let mut g = ctx.shared.lock().unwrap();
        let Some(h) = g.screens.iter().find(|(_, s)| s.share == Some(share)).map(|(h, _)| h.clone()) else { return };
        g.screens.remove(&h);
        h
    };
    if let Ok(iface) = zbus::block_on(conn.object_server().interface::<_, CastSession>(&handle)) {
        zbus::block_on(CastSession::closed(iface.signal_emitter())).or_warn("screen sharing: telling the app it ended");
    }
    let _ = zbus::block_on(conn.object_server().remove::<CastSession, _>(&handle));
}

/// An app's session; closing it (or the app going) ends the sharing.
struct CastSession {
    ctx: Ctx,
}

#[zbus::interface(name = "org.freedesktop.impl.portal.Session")]
impl CastSession {
    async fn close(&self, #[zbus(object_server)] server: &ObjectServer, #[zbus(header)] hdr: zbus::message::Header<'_>) {
        let Some(path) = hdr.path() else { return };
        let path = OwnedObjectPath::from(path.to_owned());
        let session = self.ctx.shared.lock().unwrap().screens.remove(&path);
        if let Some((id, persist)) = session.and_then(|s| Some((s.share?, s.persist))) {
            let _ = self.ctx.events.send(if persist { Event::ScreenLeft(id) } else { Event::ScreenEnded(id) });
        }
        let _ = server.remove::<CastSession, _>(&path).await;
    }

    #[zbus(signal)]
    async fn closed(emitter: &SignalEmitter<'_>) -> zbus::Result<()>;

    #[zbus(property)]
    fn version(&self) -> u32 {
        1
    }
}
