//! The GlobalShortcuts portal: apps' shortcuts, caught by the page. The user
//! picks the keys once per app; they're kept in app-shortcuts.json, next to
//! config.toml. Part of the backend in portal.rs.

use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::Arc;

use serde_json::{Value as Json, json};
use zbus::object_server::{ObjectServer, SignalEmitter};
use zbus::{ObjectPath, OwnedObjectPath, OwnedVariant, Variant};

use crate::logging::OrLog;
use crate::server::polkit::{Slot, Wait};
use crate::services::portal::{Ctx, PATH, ReqKind, Request, Shared, beside_config};
use crate::services::portal_files::opt;

/// An app's shortcut as kept: its id, its keys (as the page writes them,
/// "Ctrl+Alt+KeyT"; "" for none), how they read ("Ctrl+Alt+T"), and what
/// it does (the app's words).
#[derive(Clone, Debug, Default, PartialEq, serde::Serialize, serde::Deserialize)]
pub(super) struct Kept {
    pub(super) id: String,
    #[serde(default)]
    pub(super) keys: String,
    #[serde(default)]
    pub(super) label: String,
    #[serde(default)]
    pub(super) description: String,
}

/// App id → its shortcuts, in the order it gave them.
pub(super) type Store = BTreeMap<String, Vec<Kept>>;

fn kept<'a>(list: &'a [Kept], id: &str) -> Option<&'a Kept> {
    list.iter().find(|k| k.id == id)
}

/// At most this many shortcuts per app, and this long an id, keys or text.
const MAX_SHORTCUTS: usize = 64;
const MAX_TEXT: usize = 200;

pub(super) fn clip(s: &str) -> String {
    s.chars().take(MAX_TEXT).collect()
}

fn store_path() -> PathBuf {
    beside_config("app-shortcuts.json")
}

pub(super) fn load_store() -> Store {
    std::fs::read_to_string(store_path()).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

fn save_store(s: &Store) {
    let path = store_path();
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).or_warn("app shortcuts: creating the config folder");
    }
    let tmp = path.with_extension("json.tmp");
    let text = serde_json::to_string_pretty(s).unwrap_or_default();
    if std::fs::write(&tmp, text).or_warn("app shortcuts: saving").is_some() {
        std::fs::rename(&tmp, &path).or_warn("app shortcuts: saving");
    }
}

/// An app's shortcuts session: its app, and the shortcuts it bound.
pub(super) struct ShortcutSession {
    pub(super) app: String,
    pub(super) ids: Vec<String>,
}

type ShortcutList = Vec<(String, HashMap<String, Variant<'static>>)>;

/// A session's shortcuts as the portal gives them: id, description, and
/// how the keys read.
fn session_list(store: &Store, ss: &ShortcutSession) -> ShortcutList {
    let app = store.get(&ss.app);
    ss.ids
        .iter()
        .map(|id| {
            let k = app.and_then(|a| kept(a, id)).cloned().unwrap_or_default();
            let mut m: HashMap<String, Variant<'static>> = HashMap::new();
            m.insert("description".into(), Variant::from(k.description));
            m.insert("trigger_description".into(), Variant::from(k.label));
            (id.clone(), m)
        })
        .collect()
}

/// Every app's shortcuts for the page; `active`: a running app has bound
/// it (only those are caught).
fn page_list(g: &Shared) -> Json {
    let apps: Vec<Json> = g
        .shortcuts
        .iter()
        .map(|(app, list)| {
            let active = |id: &String| g.shortcut_sessions.values().any(|ss| &ss.app == app && ss.ids.contains(id));
            let items: Vec<Json> = list
                .iter()
                .map(|k| json!({"id": k.id, "keys": k.keys, "label": k.label, "description": k.description, "active": active(&k.id)}))
                .collect();
            json!({"app": app, "shortcuts": items})
        })
        .collect();
    json!({"t": "app_shortcuts", "apps": apps})
}

fn send_list(ctx: &Ctx) {
    let msg = page_list(&ctx.shared.lock().unwrap());
    let _ = ctx.to_page.send(msg);
}

/// Change the kept shortcuts (and save them, with `save`); tell the apps
/// whose keys changed, and the page.
pub(super) fn change_shortcuts(conn: &zbus::Connection, ctx: &Ctx, f: impl FnOnce(&mut Store), save: bool) {
    let changed: Vec<(OwnedObjectPath, ShortcutList)> = {
        let mut g = ctx.shared.lock().unwrap();
        let before: HashMap<OwnedObjectPath, ShortcutList> = g.shortcut_sessions.iter().map(|(h, ss)| (h.clone(), session_list(&g.shortcuts, ss))).collect();
        f(&mut g.shortcuts);
        if save {
            save_store(&g.shortcuts);
        }
        g.shortcut_sessions
            .iter()
            .map(|(h, ss)| (h.clone(), session_list(&g.shortcuts, ss)))
            .filter(|(h, list)| before.get(h) != Some(list))
            .collect()
    };
    if !changed.is_empty()
        && let Ok(iface) = zbus::block_on(conn.object_server().interface::<_, GlobalShortcuts>(PATH)) {
        for (handle, list) in changed {
            let _ = zbus::block_on(GlobalShortcuts::shortcuts_changed(iface.signal_emitter(), handle.as_ref(), list));
        }
    }
    send_list(ctx);
}

/// Tell the app's sessions that bound it that a shortcut went down or up.
pub(super) fn shortcut_signal(conn: &zbus::Connection, ctx: &Ctx, app: &str, id: &str, pressed: bool) {
    let handles: Vec<OwnedObjectPath> = {
        let g = ctx.shared.lock().unwrap();
        let bound = g.shortcuts.get(app).and_then(|a| kept(a, id)).is_some_and(|k| !k.keys.is_empty());
        if !bound && pressed {
            return;
        }
        g.shortcut_sessions.iter().filter(|(_, ss)| ss.app == app && ss.ids.iter().any(|i| i == id)).map(|(h, _)| h.clone()).collect()
    };
    let Ok(iface) = zbus::block_on(conn.object_server().interface::<_, GlobalShortcuts>(PATH)) else { return };
    let ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
    for h in handles {
        let options: HashMap<&str, Variant> = HashMap::new();
        let r = if pressed {
            zbus::block_on(GlobalShortcuts::activated(iface.signal_emitter(), h.as_ref(), id, ms, options))
        } else {
            zbus::block_on(GlobalShortcuts::deactivated(iface.signal_emitter(), h.as_ref(), id, ms, options))
        };
        r.or_warn("app shortcuts: signalling");
    }
}

pub(super) struct GlobalShortcuts {
    pub(super) ctx: Ctx,
}

#[zbus::interface(name = "org.freedesktop.impl.portal.GlobalShortcuts")]
impl GlobalShortcuts {
    async fn create_session(
        &self,
        #[zbus(object_server)] server: &ObjectServer,
        _handle: OwnedObjectPath,
        session_handle: OwnedObjectPath,
        app_id: String,
        _options: HashMap<String, OwnedVariant>,
    ) -> (u32, HashMap<String, OwnedVariant>) {
        {
            self.ctx.shared.lock().unwrap().shortcut_sessions.insert(session_handle.clone(), ShortcutSession { app: app_id, ids: Vec::new() });
        }
        let _ = server.at(&session_handle, ShortcutsSession { ctx: self.ctx.clone() }).await;
        (0, HashMap::new())
    }

    /// Shortcuts this app has keys for (or was told none) are bound at
    /// once; otherwise the page asks the user which keys to use.
    async fn bind_shortcuts(
        &self,
        #[zbus(object_server)] server: &ObjectServer,
        handle: OwnedObjectPath,
        session_handle: OwnedObjectPath,
        shortcuts: Vec<(String, HashMap<String, OwnedVariant>)>,
        _parent_window: String,
        _options: HashMap<String, OwnedVariant>,
    ) -> (u32, HashMap<String, OwnedVariant>) {
        let asked: Vec<(String, String, String)> = shortcuts
            .iter()
            .take(MAX_SHORTCUTS)
            .filter(|(id, _)| !id.is_empty() && id.len() <= MAX_TEXT)
            .map(|(id, o)| (id.clone(), clip(&opt::<String>(o, "description").unwrap_or_default()), clip(&opt::<String>(o, "preferred_trigger").unwrap_or_default())))
            .collect();
        let (app, before) = {
            let mut g = self.ctx.shared.lock().unwrap();
            // Another session may have changed them.
            g.shortcuts = load_store();
            let Some(app) = g.shortcut_sessions.get(&session_handle).map(|ss| ss.app.clone()) else { return (2, HashMap::new()) };
            let before = g.shortcuts.get(&app).cloned().unwrap_or_default();
            (app, before)
        };
        let mut answer: BTreeMap<String, (String, String)> = BTreeMap::new();
        if asked.iter().all(|(id, _, _)| kept(&before, id).is_some()) {
            for (id, _, _) in &asked {
                if let Some(k) = kept(&before, id) {
                    answer.insert(id.clone(), (k.keys.clone(), k.label.clone()));
                }
            }
        } else {
            let slot = Arc::new(Slot::new());
            let list: Vec<Json> = asked
                .iter()
                .map(|(id, d, p)| json!({"id": id, "description": d, "preferred": p, "keys": kept(&before, id).map(|k| k.keys.clone())}))
                .collect();
            let id = {
                let mut g = self.ctx.shared.lock().unwrap();
                let id = g.next;
                g.next += 1;
                let msg = json!({"t": "app_shortcuts_request", "id": id, "app": app, "shortcuts": list});
                g.dialogs.insert(id, (msg, slot.clone()));
                id
            };
            let _ = server.at(&handle, Request { ctx: self.ctx.clone(), kind: ReqKind::Shortcuts(id) }).await;
            let msg = self.ctx.shared.lock().unwrap().dialogs.get(&id).map(|(m, _)| m.clone());
            if let Some(m) = msg {
                let _ = self.ctx.to_page.send(m);
            }
            let reply = Wait(slot).await;
            let _ = server.remove::<Request, _>(&handle).await;
            let Some(given) = reply.as_array() else { return (1, HashMap::new()) };
            for (sid, _, _) in &asked {
                let g = given.iter().find(|x| x["id"].as_str() == Some(sid.as_str()));
                let keys = clip(g.and_then(|x| x["keys"].as_str()).unwrap_or(""));
                let label = if keys.is_empty() { String::new() } else { clip(g.and_then(|x| x["label"].as_str()).unwrap_or("")) };
                answer.insert(sid.clone(), (keys, label));
            }
        }
        let list = {
            let mut g = self.ctx.shared.lock().unwrap();
            if !g.shortcut_sessions.contains_key(&session_handle) {
                return (2, HashMap::new());
            }
            let was = g.shortcuts.clone();
            let entry = g.shortcuts.entry(app.clone()).or_default();
            for (id, description, _) in &asked {
                let (keys, label) = answer.remove(id).unwrap_or_default();
                let k = Kept { id: id.clone(), keys, label, description: description.clone() };
                match entry.iter_mut().find(|x| x.id == *id) {
                    Some(x) => *x = k,
                    None => entry.push(k),
                }
            }
            if g.shortcuts != was {
                save_store(&g.shortcuts);
            }
            let ss = g.shortcut_sessions.get_mut(&session_handle).expect("checked above");
            ss.ids = asked.iter().map(|(id, _, _)| id.clone()).collect();
            let ss = &g.shortcut_sessions[&session_handle];
            session_list(&g.shortcuts, ss)
        };
        send_list(&self.ctx);
        let mut results: HashMap<String, OwnedVariant> = HashMap::new();
        if let Ok(v) = OwnedVariant::try_from(Variant::from(list)) {
            results.insert("shortcuts".into(), v);
        }
        (0, results)
    }

    async fn list_shortcuts(&self, _handle: OwnedObjectPath, session_handle: OwnedObjectPath) -> (u32, HashMap<String, OwnedVariant>) {
        let list = {
            let g = self.ctx.shared.lock().unwrap();
            let Some(ss) = g.shortcut_sessions.get(&session_handle) else { return (2, HashMap::new()) };
            session_list(&g.shortcuts, ss)
        };
        let mut results: HashMap<String, OwnedVariant> = HashMap::new();
        if let Ok(v) = OwnedVariant::try_from(Variant::from(list)) {
            results.insert("shortcuts".into(), v);
        }
        (0, results)
    }

    #[zbus(signal)]
    async fn activated(emitter: &SignalEmitter<'_>, session_handle: ObjectPath<'_>, shortcut_id: &str, timestamp: u64, options: HashMap<&str, Variant<'_>>) -> zbus::Result<()>;

    #[zbus(signal)]
    async fn deactivated(emitter: &SignalEmitter<'_>, session_handle: ObjectPath<'_>, shortcut_id: &str, timestamp: u64, options: HashMap<&str, Variant<'_>>) -> zbus::Result<()>;

    #[zbus(signal)]
    async fn shortcuts_changed(emitter: &SignalEmitter<'_>, session_handle: ObjectPath<'_>, shortcuts: ShortcutList) -> zbus::Result<()>;

    #[zbus(property)]
    fn version(&self) -> u32 {
        1
    }
}

/// An app's shortcuts session; closing it (or the app going) ends it.
struct ShortcutsSession {
    ctx: Ctx,
}

#[zbus::interface(name = "org.freedesktop.impl.portal.Session")]
impl ShortcutsSession {
    async fn close(&self, #[zbus(object_server)] server: &ObjectServer, #[zbus(header)] hdr: zbus::message::Header<'_>) {
        let Some(path) = hdr.path() else { return };
        let path = OwnedObjectPath::from(path.to_owned());
        {
            let mut g = self.ctx.shared.lock().unwrap();
            // Keys it held count as let go once none of its app's sessions
            // is left (nobody to tell).
            if let Some(ss) = g.shortcut_sessions.remove(&path)
                && !g.shortcut_sessions.values().any(|o| o.app == ss.app) {
                g.held.retain(|(a, _)| *a != ss.app);
            }
        }
        let _ = server.remove::<ShortcutsSession, _>(&path).await;
        send_list(&self.ctx);
    }

    #[zbus(signal)]
    async fn closed(emitter: &SignalEmitter<'_>) -> zbus::Result<()>;

    #[zbus(property)]
    fn version(&self) -> u32 {
        1
    }
}
