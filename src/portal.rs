//! Desktop portals: WebDE's own backend, and the session's portal setup.
//!
//! Apps (all Flatpaks, and GTK/Qt apps for some things) ask
//! `xdg-desktop-portal` for desktop services; it hands each to a backend
//! picked by `$XDG_CURRENT_DESKTOP-portals.conf`. Sessions used to inherit
//! the host desktop's choice, which picks backends that need the host's
//! compositor (GNOME's hang without GNOME Shell: every GTK Flatpak waited
//! 25 s at start for the appearance settings). Each session now says it's
//! `WebDE` and brings its own configuration: this backend first, then GTK's
//! or KDE's for the rest.
//!
//! This backend (`org.freedesktop.impl.portal.desktop.webde`, served by the
//! session on its private bus):
//! - Settings: the shell's dark/light theme, accent colour, animations and
//!   cursor, so apps follow WebDE's appearance;
//! - FileChooser: a file dialog drawn by the page, which can also upload
//!   files from the device the page runs on;
//! - Inhibit: keeping the screen on (the browser's wake lock);
//! - Notification: notifications shown by the page.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use crate::logging::OrLog;

use serde_json::{Value as Json, json};
use smithay::reexports::calloop::channel::Sender as LoopSender;
use zbus::object_server::{ObjectServer, SignalEmitter};
use zbus::zvariant::{OwnedObjectPath, OwnedValue, Value};

use crate::polkit::{Slot, Wait};

const NAME: &str = "org.freedesktop.impl.portal.desktop.webde";

/// A file dialog's choice, as the FileChooser portal sends it: id, label,
/// options (id, label; none: a checkbox), the one chosen at first.
type Choice = (String, String, Vec<(String, String)>, String);
const PATH: &str = "/org/freedesktop/portal/desktop";
/// Page notification ids from here up are portal notifications (below:
/// org.freedesktop.Notifications, see tray.rs).
pub const NOTIFY_BASE: u32 = 1 << 30;

// ------------------------------------------------------------ setup

/// Write the session's portal configuration; returns the environment that
/// makes the session's portal frontend (and apps) use it.
pub fn setup(dir: &Path, id: &str) -> Vec<(String, String)> {
    let portals = dir.join(format!("{id}.portals"));
    let conf = dir.join(format!("{id}.xdg"));
    let _ = std::fs::remove_dir_all(&portals);
    std::fs::create_dir_all(&portals).or_warn("portals: creating the session's folder");
    std::fs::create_dir_all(conf.join("xdg-desktop-portal")).or_warn("portals: creating the config folder");
    // The system's backends, and ours.
    let mut sources: Vec<PathBuf> = ["NIX_XDG_DESKTOP_PORTAL_DIR", "XDG_DESKTOP_PORTAL_DIR"].iter().filter_map(std::env::var_os).map(PathBuf::from).collect();
    if let Some(dirs) = std::env::var_os("XDG_DATA_DIRS") {
        sources.extend(std::env::split_paths(&dirs).map(|d| d.join("xdg-desktop-portal/portals")));
    }
    sources.extend(["/run/current-system/sw/share/xdg-desktop-portal/portals", "/usr/local/share/xdg-desktop-portal/portals", "/usr/share/xdg-desktop-portal/portals"].map(PathBuf::from));
    let mut have: Vec<String> = Vec::new();
    for src in sources {
        let Ok(rd) = std::fs::read_dir(&src) else { continue };
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if !name.ends_with(".portal") || name == "webde.portal" || have.contains(&name) {
                continue;
            }
            let _ = std::os::unix::fs::symlink(e.path(), portals.join(&name));
            have.push(name);
        }
    }
    std::fs::write(
        portals.join("webde.portal"),
        format!("[portal]\nDBusName={NAME}\nInterfaces=org.freedesktop.impl.portal.Settings;org.freedesktop.impl.portal.FileChooser;org.freedesktop.impl.portal.Inhibit;org.freedesktop.impl.portal.Notification;\n"),
    )
    .or_warn("portals: writing webde.portal");
    // WebDE's, then a toolkit's for the rest (never GNOME's: it needs GNOME
    // Shell).
    let rest: Vec<&str> = ["gtk", "kde", "lxqt"].into_iter().filter(|b| have.contains(&format!("{b}.portal"))).collect();
    let secret: Vec<&str> = ["gnome-keyring", "kwallet"].into_iter().filter(|b| have.contains(&format!("{b}.portal"))).collect();
    let mut text = format!("# Written by WebDE for this session.\n[preferred]\ndefault=webde;{}\n", rest.iter().map(|b| format!("{b};")).collect::<String>());
    for iface in ["Settings", "FileChooser", "Inhibit", "Notification"] {
        text.push_str(&format!("org.freedesktop.impl.portal.{iface}=webde;\n"));
    }
    if !secret.is_empty() {
        text.push_str(&format!("org.freedesktop.impl.portal.Secret={};\n", secret.join(";")));
    }
    std::fs::write(conf.join("xdg-desktop-portal/webde-portals.conf"), &text).or_warn("portals: writing the config");
    // NixOS's xdg-desktop-portal reads the configuration from the portal
    // directory when NIX_XDG_DESKTOP_PORTAL_DIR points there.
    std::fs::write(portals.join("webde-portals.conf"), &text).or_warn("portals: writing the config");
    let config_dirs = match std::env::var("XDG_CONFIG_DIRS") {
        Ok(d) if !d.is_empty() => format!("{}:{d}", conf.display()),
        _ => format!("{}:/etc/xdg", conf.display()),
    };
    let p = portals.display().to_string();
    vec![
        ("XDG_CURRENT_DESKTOP".into(), "WebDE".into()),
        ("XDG_SESSION_DESKTOP".into(), "WebDE".into()),
        ("DESKTOP_SESSION".into(), "webde".into()),
        ("NIX_XDG_DESKTOP_PORTAL_DIR".into(), p.clone()),
        ("XDG_DESKTOP_PORTAL_DIR".into(), p),
        ("XDG_CONFIG_DIRS".into(), config_dirs),
    ]
}

/// The session's files for this (removed with the session).
pub fn files(dir: &Path, id: &str) -> [PathBuf; 2] {
    [dir.join(format!("{id}.portals")), dir.join(format!("{id}.xdg"))]
}

// ------------------------------------------------------------ backend

/// Appearance, as the page says (and the shell's saved settings at start).
#[derive(Clone, Debug, PartialEq)]
pub struct Appearance {
    pub dark: bool,
    /// 0..1 RGB.
    pub accent: (f64, f64, f64),
    pub animations: bool,
    pub cursor_theme: String,
    pub cursor_size: i32,
}

impl Default for Appearance {
    fn default() -> Self {
        Appearance { dark: true, accent: (0.55, 0.63, 1.0), animations: true, cursor_theme: String::new(), cursor_size: 24 }
    }
}

impl Appearance {
    /// The shell's saved appearance (shell.json next to config.toml).
    pub fn saved() -> Appearance {
        let mut a = Appearance::default();
        let path = crate::config::default_path().with_file_name("shell.json");
        let Some(v) = std::fs::read_to_string(path).ok().and_then(|s| serde_json::from_str::<Json>(&s).ok()) else { return a };
        let t = &v["theme"];
        a.dark = t["mode"].as_str() != Some("light");
        if let Some(c) = t["accent"].as_str().and_then(parse_hex) {
            a.accent = c;
        }
        a.animations = t["animations"].as_bool() != Some(false);
        if let Some(c) = t["cursorTheme"].as_str() {
            a.cursor_theme = c.into();
        }
        if let Some(n) = t["cursorSize"].as_i64() {
            a.cursor_size = n as i32;
        }
        a
    }

    pub fn from_page(v: &Json) -> Appearance {
        let d = Appearance::default();
        Appearance {
            dark: v["dark"].as_bool().unwrap_or(d.dark),
            accent: v["accent"].as_str().and_then(parse_hex).unwrap_or(d.accent),
            animations: v["animations"].as_bool().unwrap_or(d.animations),
            cursor_theme: v["cursor_theme"].as_str().unwrap_or("").into(),
            cursor_size: v["cursor_size"].as_i64().map_or(d.cursor_size, |n| n as i32),
        }
    }

    /// Settings by namespace and key.
    fn settings(&self) -> Vec<(&'static str, &'static str, Value<'static>)> {
        let mut v: Vec<(&'static str, &'static str, Value<'static>)> = vec![
            ("org.freedesktop.appearance", "color-scheme", Value::U32(if self.dark { 1 } else { 2 })),
            ("org.freedesktop.appearance", "accent-color", Value::from(self.accent)),
            ("org.freedesktop.appearance", "contrast", Value::U32(0)),
            ("org.freedesktop.appearance", "reduced-motion", Value::U32(if self.animations { 0 } else { 1 })),
            ("org.gnome.desktop.interface", "color-scheme", Value::from(if self.dark { "prefer-dark" } else { "default" })),
            ("org.gnome.desktop.interface", "enable-animations", Value::Bool(self.animations)),
            ("org.gnome.desktop.interface", "cursor-size", Value::I32(self.cursor_size)),
        ];
        if !self.cursor_theme.is_empty() {
            v.push(("org.gnome.desktop.interface", "cursor-theme", Value::from(self.cursor_theme.clone())));
        }
        v
    }
}

fn parse_hex(s: &str) -> Option<(f64, f64, f64)> {
    let s = s.strip_prefix('#')?;
    if s.len() != 6 {
        return None;
    }
    let c = |i: usize| u8::from_str_radix(&s[i..i + 2], 16).ok().map(|v| v as f64 / 255.0);
    Some((c(0)?, c(2)?, c(4)?))
}

/// Requests from the session loop.
pub enum Cmd {
    /// The page (re)connected: resend open dialogs.
    Refresh,
    Appearance(Appearance),
    /// A file dialog's answer (`null`: cancelled).
    FileChooserDone { id: u32, reply: Json },
    NotificationAction { id: u32, action: String },
    NotificationClosed { id: u32 },
}

/// Events for the session loop.
pub enum Event {
    /// Keep the screen on (an app asked through the Inhibit portal).
    Inhibit(bool),
}

struct Notif {
    app_id: String,
    id: String,
    default: Option<(String, Option<OwnedValue>)>,
    buttons: Vec<(String, Option<OwnedValue>)>,
}

#[derive(Default)]
struct Shared {
    appearance: Appearance,
    next: u32,
    /// Open file dialogs: their message (resent on reconnect) and answer.
    dialogs: HashMap<u32, (Json, Arc<Slot<Json>>)>,
    inhibits: u32,
    notifs: HashMap<u32, Notif>,
}

pub struct Portal {
    tx: std::sync::mpsc::Sender<Cmd>,
}

impl Portal {
    pub fn start(address: &str, to_page: LoopSender<Json>, events: LoopSender<Event>) -> Option<Portal> {
        let shared = Arc::new(Mutex::new(Shared { appearance: Appearance::saved(), next: 1, ..Default::default() }));
        let ctx = Ctx { shared: shared.clone(), to_page: to_page.clone(), events };
        let conn = zbus::blocking::connection::Builder::address(address)
            .and_then(|b| b.name(NAME))
            .and_then(|b| b.serve_at(PATH, Settings { ctx: ctx.clone() }))
            .and_then(|b| b.serve_at(PATH, FileChooser { ctx: ctx.clone() }))
            .and_then(|b| b.serve_at(PATH, Inhibit { ctx: ctx.clone() }))
            .and_then(|b| b.serve_at(PATH, Notification { ctx: ctx.clone() }))
            .and_then(|b| b.build());
        let conn = match conn {
            Ok(c) => c,
            Err(e) => {
                tracing::warn!("WebDE's portal backend unavailable: {e}");
                return None;
            }
        };
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::Builder::new()
            .name("portal".into())
            .spawn(move || {
                for cmd in rx {
                    handle(&conn, &ctx, cmd);
                }
            })
            .ok()?;
        Some(Portal { tx })
    }

    pub fn send(&self, cmd: Cmd) {
        let _ = self.tx.send(cmd);
    }
}

#[derive(Clone)]
struct Ctx {
    shared: Arc<Mutex<Shared>>,
    to_page: LoopSender<Json>,
    events: LoopSender<Event>,
}

fn handle(conn: &zbus::blocking::Connection, ctx: &Ctx, cmd: Cmd) {
    match cmd {
        Cmd::Refresh => {
            let msgs: Vec<Json> = ctx.shared.lock().unwrap().dialogs.values().map(|(m, _)| m.clone()).collect();
            for m in msgs {
                let _ = ctx.to_page.send(m);
            }
        }
        Cmd::Appearance(a) => {
            let old = {
                let mut g = ctx.shared.lock().unwrap();
                if g.appearance == a {
                    return;
                }
                std::mem::replace(&mut g.appearance, a.clone())
            };
            let before: HashMap<(&str, &str), Value> = old.settings().into_iter().map(|(n, k, v)| ((n, k), v)).collect();
            let Ok(iface) = conn.object_server().interface::<_, Settings>(PATH) else { return };
            for (ns, key, value) in a.settings() {
                if before.get(&(ns, key)) != Some(&value) {
                    let _ = zbus::block_on(Settings::setting_changed(iface.signal_emitter(), ns, key, value));
                }
            }
        }
        Cmd::FileChooserDone { id, reply } => {
            if let Some((_, slot)) = ctx.shared.lock().unwrap().dialogs.remove(&id) {
                slot.put(reply);
            }
        }
        Cmd::NotificationAction { id, action } => {
            let Some(n) = ctx.shared.lock().unwrap().notifs.remove(&id) else { return };
            let picked = if action == "default" { n.default.clone() } else { action.strip_prefix('b').and_then(|i| i.parse::<usize>().ok()).and_then(|i| n.buttons.get(i).cloned()) };
            let Some((name, target)) = picked else { return };
            let Ok(iface) = conn.object_server().interface::<_, Notification>(PATH) else { return };
            let params: Vec<Value> = target.iter().map(|t| Value::from(t.try_clone().unwrap_or_else(|_| OwnedValue::from(0u8)))).collect();
            let _ = zbus::block_on(Notification::action_invoked(iface.signal_emitter(), &n.app_id, &n.id, &name, params));
        }
        Cmd::NotificationClosed { id } => {
            ctx.shared.lock().unwrap().notifs.remove(&id);
        }
    }
}

// ------------------------------------------------------------ Settings

struct Settings {
    ctx: Ctx,
}

/// `org.gnome.*` matches `org.gnome.desktop.interface`.
fn ns_matches(patterns: &[String], ns: &str) -> bool {
    patterns.is_empty()
        || patterns.iter().any(|p| p.is_empty() || p == ns || p.strip_suffix('*').is_some_and(|pre| ns.starts_with(pre)))
}

#[zbus::interface(name = "org.freedesktop.impl.portal.Settings")]
impl Settings {
    async fn read_all(&self, namespaces: Vec<String>) -> HashMap<String, HashMap<String, OwnedValue>> {
        let a = self.ctx.shared.lock().unwrap().appearance.clone();
        let mut out: HashMap<String, HashMap<String, OwnedValue>> = HashMap::new();
        for (ns, key, v) in a.settings() {
            if ns_matches(&namespaces, ns)
                && let Ok(v) = OwnedValue::try_from(v) {
                out.entry(ns.into()).or_default().insert(key.into(), v);
            }
        }
        out
    }

    async fn read(&self, namespace: String, key: String) -> zbus::fdo::Result<OwnedValue> {
        let a = self.ctx.shared.lock().unwrap().appearance.clone();
        a.settings()
            .into_iter()
            .find(|(n, k, _)| *n == namespace && *k == key)
            .and_then(|(_, _, v)| OwnedValue::try_from(v).ok())
            .ok_or_else(|| zbus::fdo::Error::Failed(format!("no setting {namespace} {key}")))
    }

    #[zbus(signal)]
    async fn setting_changed(emitter: &SignalEmitter<'_>, namespace: &str, key: &str, value: Value<'_>) -> zbus::Result<()>;

    #[zbus(property)]
    fn version(&self) -> u32 {
        2
    }
}

// ------------------------------------------------------------ Request

enum ReqKind {
    Dialog(u32),
    Inhibit,
}

/// A request object at the handle the frontend gave: closing it cancels a
/// dialog or ends an inhibition.
struct Request {
    ctx: Ctx,
    kind: ReqKind,
}

#[zbus::interface(name = "org.freedesktop.impl.portal.Request")]
impl Request {
    async fn close(&self, #[zbus(object_server)] server: &ObjectServer, #[zbus(header)] hdr: zbus::message::Header<'_>) {
        match self.kind {
            ReqKind::Dialog(id) => {
                let slot = self.ctx.shared.lock().unwrap().dialogs.remove(&id).map(|(_, s)| s);
                if let Some(s) = slot {
                    s.put(Json::Null);
                }
                let _ = self.ctx.to_page.send(json!({"t": "file_chooser_close", "id": id}));
            }
            ReqKind::Inhibit => {
                let on = {
                    let mut g = self.ctx.shared.lock().unwrap();
                    g.inhibits = g.inhibits.saturating_sub(1);
                    g.inhibits > 0
                };
                let _ = self.ctx.events.send(Event::Inhibit(on));
                if let Some(path) = hdr.path() {
                    let path = path.to_owned();
                    let _ = server.remove::<Request, _>(path).await;
                }
            }
        }
    }
}

// ------------------------------------------------------------ FileChooser

struct FileChooser {
    ctx: Ctx,
}

type Filter = (String, Vec<(u32, String)>);

fn opt<T: TryFrom<Value<'static>>>(o: &HashMap<String, OwnedValue>, k: &str) -> Option<T> {
    let v: Value<'static> = o.get(k)?.try_clone().ok()?.into();
    // Options may come wrapped in a variant.
    let v = match v {
        Value::Value(inner) => *inner,
        v => v,
    };
    T::try_from(v).ok()
}

/// A path given as bytes (NUL-terminated).
fn bytes_path(o: &HashMap<String, OwnedValue>, k: &str) -> Option<String> {
    let b: Vec<u8> = opt(o, k)?;
    let b: Vec<u8> = b.into_iter().take_while(|&c| c != 0).collect();
    (!b.is_empty()).then(|| String::from_utf8_lossy(&b).into_owned())
}

fn filters_json(filters: &[Filter]) -> Json {
    Json::Array(
        filters
            .iter()
            .map(|(name, rules)| {
                let globs: Vec<&str> = rules.iter().filter(|(k, _)| *k == 0).map(|(_, p)| p.as_str()).collect();
                let mimes: Vec<&str> = rules.iter().filter(|(k, _)| *k == 1).map(|(_, p)| p.as_str()).collect();
                json!({"name": name, "globs": globs, "mimes": mimes})
            })
            .collect(),
    )
}

impl FileChooser {
    async fn dialog(&self, server: &ObjectServer, handle: OwnedObjectPath, mut msg: Json, filters: Vec<Filter>, choices_in: &[Choice]) -> (u32, HashMap<String, OwnedValue>) {
        let slot = Arc::new(Slot::new());
        let id = {
            let mut g = self.ctx.shared.lock().unwrap();
            let id = g.next;
            g.next += 1;
            msg["id"] = id.into();
            g.dialogs.insert(id, (msg.clone(), slot.clone()));
            id
        };
        let _ = server.at(&handle, Request { ctx: self.ctx.clone(), kind: ReqKind::Dialog(id) }).await;
        let _ = self.ctx.to_page.send(msg);
        let reply = Wait(slot).await;
        let _ = server.remove::<Request, _>(&handle).await;
        let Some(uris) = reply["uris"].as_array().filter(|u| !u.is_empty()) else {
            return (1, HashMap::new());
        };
        let uris: Vec<String> = uris.iter().filter_map(|u| u.as_str().map(String::from)).collect();
        let mut results: HashMap<String, OwnedValue> = HashMap::new();
        if let Ok(v) = OwnedValue::try_from(Value::from(uris)) {
            results.insert("uris".into(), v);
        }
        if let Some(f) = reply["filter"].as_u64().and_then(|i| filters.get(i as usize))
            && let Ok(v) = OwnedValue::try_from(Value::from(f.clone())) {
            results.insert("current_filter".into(), v);
        }
        let chosen: Vec<(String, String)> = choices_in
            .iter()
            .map(|(cid, _, _, default)| (cid.clone(), reply["choices"][cid.as_str()].as_str().map(String::from).unwrap_or_else(|| default.clone())))
            .collect();
        if !chosen.is_empty()
            && let Ok(v) = OwnedValue::try_from(Value::from(chosen)) {
            results.insert("choices".into(), v);
        }
        (0, results)
    }

    fn common(&self, mode: &str, app_id: &str, title: &str, options: &HashMap<String, OwnedValue>) -> (Json, Vec<Filter>, Vec<Choice>) {
        let filters: Vec<Filter> = opt(options, "filters").unwrap_or_default();
        let current: Option<Filter> = opt(options, "current_filter");
        let choices: Vec<Choice> = opt(options, "choices").unwrap_or_default();
        let current_index = current.and_then(|c| filters.iter().position(|f| *f == c));
        let msg = json!({
            "t": "file_chooser", "mode": mode, "app": app_id, "title": title,
            "accept": opt::<String>(options, "accept_label"),
            "multiple": opt::<bool>(options, "multiple").unwrap_or(false),
            "directory": opt::<bool>(options, "directory").unwrap_or(false),
            "filters": filters_json(&filters), "filter": current_index,
            "choices": choices.iter().map(|(id, label, opts, def)| json!({"id": id, "label": label, "options": opts, "default": def})).collect::<Vec<_>>(),
            "folder": bytes_path(options, "current_folder"),
            "name": opt::<String>(options, "current_name"),
            "file": bytes_path(options, "current_file"),
            "home": std::env::var("HOME").unwrap_or_default(),
        });
        (msg, filters, choices)
    }
}

#[zbus::interface(name = "org.freedesktop.impl.portal.FileChooser")]
impl FileChooser {
    async fn open_file(
        &self,
        #[zbus(object_server)] server: &ObjectServer,
        handle: OwnedObjectPath,
        app_id: String,
        _parent_window: String,
        title: String,
        options: HashMap<String, OwnedValue>,
    ) -> (u32, HashMap<String, OwnedValue>) {
        let (msg, filters, choices) = self.common("open", &app_id, &title, &options);
        self.dialog(server, handle, msg, filters, &choices).await
    }

    async fn save_file(
        &self,
        #[zbus(object_server)] server: &ObjectServer,
        handle: OwnedObjectPath,
        app_id: String,
        _parent_window: String,
        title: String,
        options: HashMap<String, OwnedValue>,
    ) -> (u32, HashMap<String, OwnedValue>) {
        let (mut msg, filters, choices) = self.common("save", &app_id, &title, &options);
        // Saving over a file: start where it is, with its name.
        if let Some(f) = msg["file"].as_str().map(PathBuf::from) {
            if msg["folder"].is_null() {
                msg["folder"] = f.parent().map(|p| p.display().to_string()).into();
            }
            if msg["name"].is_null() {
                msg["name"] = f.file_name().map(|n| n.to_string_lossy().into_owned()).into();
            }
        }
        self.dialog(server, handle, msg, filters, &choices).await
    }

    async fn save_files(
        &self,
        #[zbus(object_server)] server: &ObjectServer,
        handle: OwnedObjectPath,
        app_id: String,
        _parent_window: String,
        title: String,
        options: HashMap<String, OwnedValue>,
    ) -> (u32, HashMap<String, OwnedValue>) {
        let (mut msg, filters, choices) = self.common("save_files", &app_id, &title, &options);
        let files: Vec<Vec<u8>> = opt(&options, "files").unwrap_or_default();
        msg["files"] = files.iter().map(|b| String::from_utf8_lossy(&b.iter().copied().take_while(|&c| c != 0).collect::<Vec<u8>>()).into_owned()).collect::<Vec<_>>().into();
        msg["directory"] = true.into();
        self.dialog(server, handle, msg, filters, &choices).await
    }

    #[zbus(property)]
    fn version(&self) -> u32 {
        4
    }
}

// ------------------------------------------------------------ Inhibit

struct Inhibit {
    ctx: Ctx,
}

#[zbus::interface(name = "org.freedesktop.impl.portal.Inhibit")]
impl Inhibit {
    async fn inhibit(&self, #[zbus(object_server)] server: &ObjectServer, handle: OwnedObjectPath, app_id: String, _window: String, flags: u32, _options: HashMap<String, OwnedValue>) {
        // 4 suspend, 8 idle: both mean the screen stays on. (Logout and
        // user switching aren't WebDE's to stop.)
        if flags & (4 | 8) == 0 {
            return;
        }
        tracing::info!("{app_id} keeps the screen on");
        {
            self.ctx.shared.lock().unwrap().inhibits += 1;
        }
        let _ = self.ctx.events.send(Event::Inhibit(true));
        let _ = server.at(&handle, Request { ctx: self.ctx.clone(), kind: ReqKind::Inhibit }).await;
    }

    /// Session state monitoring (GTK asks at start): accepted; WebDE has
    /// no logout or screen lock to report.
    async fn create_monitor(&self, #[zbus(object_server)] server: &ObjectServer, _handle: OwnedObjectPath, session_handle: OwnedObjectPath, _app_id: String, _window: String) -> u32 {
        let _ = server.at(&session_handle, Session).await;
        0
    }

    async fn query_end_response(&self, _session_handle: OwnedObjectPath) {}

    #[zbus(property)]
    fn version(&self) -> u32 {
        3
    }
}

/// A portal session (here: an Inhibit monitor); closing it removes it.
struct Session;

#[zbus::interface(name = "org.freedesktop.impl.portal.Session")]
impl Session {
    async fn close(&self, #[zbus(object_server)] server: &ObjectServer, #[zbus(header)] hdr: zbus::message::Header<'_>) {
        if let Some(path) = hdr.path() {
            let path = path.to_owned();
            let _ = server.remove::<Session, _>(path).await;
        }
    }

    #[zbus(signal)]
    async fn closed(emitter: &SignalEmitter<'_>) -> zbus::Result<()>;

    #[zbus(property)]
    fn version(&self) -> u32 {
        1
    }
}

// ------------------------------------------------------------ Notification

struct Notification {
    ctx: Ctx,
}

/// A serialized GIcon (`(sv)`): a theme name, or image bytes.
fn icon_url(v: &OwnedValue) -> Option<String> {
    let Value::Structure(s) = crate::tray::unwrap(v) else { return None };
    let f = s.fields();
    let kind = crate::tray::as_str(f.first()?)?;
    let data = crate::tray::unwrap(f.get(1)?);
    match kind.as_str() {
        "themed" => {
            let names: Vec<String> = match data {
                Value::Array(a) => a.iter().filter_map(crate::tray::as_str).collect(),
                v => crate::tray::as_str(v).into_iter().collect(),
            };
            let icon = names.iter().find_map(|n| crate::icons::by_name(n))?;
            Some(format!("data:{};base64,{}", icon.mime, crate::tray::base64(&icon.data)))
        }
        "bytes" => {
            let bytes: Vec<u8> = Vec::try_from(data.try_clone().ok()?).ok()?;
            let mime = if bytes.starts_with(b"\x89PNG") { "image/png" } else if bytes.starts_with(b"<") || bytes.windows(4).any(|w| w == b"<svg") { "image/svg+xml" } else { "image/jpeg" };
            Some(format!("data:{mime};base64,{}", crate::tray::base64(&bytes)))
        }
        _ => None,
    }
}

#[zbus::interface(name = "org.freedesktop.impl.portal.Notification")]
impl Notification {
    async fn add_notification(&self, app_id: String, id: String, notification: HashMap<String, OwnedValue>) {
        let s = |k: &str| notification.get(k).and_then(|v| crate::tray::as_str(v)).unwrap_or_default();
        let target = |d: &HashMap<String, OwnedValue>| d.get("target").and_then(|t| t.try_clone().ok());
        let mut buttons: Vec<(String, Option<OwnedValue>)> = Vec::new();
        let mut labels: Vec<Json> = Vec::new();
        let list: Vec<HashMap<String, OwnedValue>> = notification.get("buttons").and_then(|v| v.try_clone().ok()).and_then(|v| Vec::try_from(v).ok()).unwrap_or_default();
        for (i, b) in list.iter().enumerate() {
            let get = |k: &str| b.get(k).and_then(|v| crate::tray::as_str(v)).unwrap_or_default();
            buttons.push((get("action"), target(b)));
            labels.push(json!({"key": format!("b{i}"), "label": get("label")}));
        }
        let default = Some(s("default-action")).filter(|a| !a.is_empty()).map(|a| (a, notification.get("default-action-target").and_then(|t| t.try_clone().ok())));
        if default.is_some() {
            labels.push(json!({"key": "default", "label": ""}));
        }
        let urgency = match s("priority").as_str() {
            "low" => 0,
            "urgent" => 2,
            _ => 1,
        };
        let image = notification.get("icon").and_then(icon_url).or_else(|| crate::icons::for_app(&app_id).map(|i| format!("data:{};base64,{}", i.mime, crate::tray::base64(&i.data))));
        let body = { let b = s("body"); if b.is_empty() { s("markup-body") } else { b } };
        let num = {
            let mut g = self.ctx.shared.lock().unwrap();
            // Replacing one with the same id keeps its number.
            let existing = g.notifs.iter().find(|(_, n)| n.app_id == app_id && n.id == id).map(|(k, _)| *k);
            let num = existing.unwrap_or_else(|| {
                let n = NOTIFY_BASE + g.next;
                g.next += 1;
                n
            });
            g.notifs.insert(num, Notif { app_id: app_id.clone(), id: id.clone(), default, buttons });
            num
        };
        let app = app_id.rsplit('.').next().unwrap_or(&app_id).to_string();
        let _ = self.ctx.to_page.send(json!({
            "t": "notify", "id": num, "app": app, "summary": s("title"), "body": body, "image": image,
            "actions": labels, "urgency": urgency, "timeout": -1, "resident": false,
        }));
    }

    async fn remove_notification(&self, app_id: String, id: String) {
        let num = {
            let mut g = self.ctx.shared.lock().unwrap();
            let k = g.notifs.iter().find(|(_, n)| n.app_id == app_id && n.id == id).map(|(k, _)| *k);
            if let Some(k) = k {
                g.notifs.remove(&k);
            }
            k
        };
        if let Some(n) = num {
            let _ = self.ctx.to_page.send(json!({"t": "notify_close", "id": n}));
        }
    }

    #[zbus(signal)]
    async fn action_invoked(emitter: &SignalEmitter<'_>, app_id: &str, id: &str, action: &str, parameter: Vec<Value<'_>>) -> zbus::Result<()>;

    #[zbus(property)]
    fn version(&self) -> u32 {
        1
    }

    #[zbus(property)]
    fn supported_options(&self) -> HashMap<String, OwnedValue> {
        HashMap::new()
    }
}

// ------------------------------------------------------------ files for the page

/// A directory's entries for the page's file dialog.
pub fn list_dir(path: &str, hidden: bool) -> Json {
    let p = Path::new(path);
    let rd = match std::fs::read_dir(p) {
        Ok(r) => r,
        Err(e) => return json!({"path": path, "error": e.to_string(), "entries": []}),
    };
    let mut entries: Vec<Json> = Vec::new();
    for e in rd.flatten().take(5000) {
        let name = e.file_name().to_string_lossy().into_owned();
        if !hidden && name.starts_with('.') {
            continue;
        }
        // Links count as what they point at.
        let md = std::fs::metadata(e.path()).or_else(|_| e.metadata());
        let Ok(md) = md else { continue };
        let mtime = md.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_secs());
        entries.push(json!({"name": name, "dir": md.is_dir(), "size": md.len(), "mtime": mtime}));
    }
    json!({"path": path, "parent": p.parent().map(|q| q.display().to_string()), "entries": entries})
}

/// How deep below the folder shown the file dialog's search looks.
const FIND_DEPTH: usize = 6;
/// It stops after this many matches (the page says there are more)...
const FIND_MAX: usize = 200;
/// ...or after reading this many folders, or after this long: a search
/// from / or a huge tree answers quickly with what it found.
const FIND_DIRS: usize = 20_000;
const FIND_TIME: std::time::Duration = std::time::Duration::from_millis(1500);
/// Folders not worth searching (a project's thousands of dependencies).
const FIND_SKIP: &[&str] = &["node_modules"];

/// Files and folders under `root` whose names contain every word of
/// `query` (any case), nearest first. Links are listed but not followed.
pub fn find(root: &str, query: &str, hidden: bool) -> Json {
    let words: Vec<String> = query.to_lowercase().split_whitespace().map(String::from).collect();
    let started = std::time::Instant::now();
    let mut found: Vec<Json> = Vec::new();
    let mut queue = std::collections::VecDeque::from([(PathBuf::from(root), 0usize)]);
    let (mut dirs, mut complete) = (0, true);
    while let Some((dir, depth)) = queue.pop_front() {
        if found.len() >= FIND_MAX || dirs >= FIND_DIRS || started.elapsed() > FIND_TIME {
            complete = false;
            break;
        }
        dirs += 1;
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if !hidden && name.starts_with('.') {
                continue;
            }
            let Ok(kind) = e.file_type() else { continue };
            if kind.is_dir() && depth + 1 < FIND_DEPTH && !FIND_SKIP.contains(&name.as_str()) {
                queue.push_back((e.path(), depth + 1));
            }
            let lower = name.to_lowercase();
            if words.is_empty() || !words.iter().all(|w| lower.contains(w.as_str())) {
                continue;
            }
            let md = std::fs::metadata(e.path()).or_else(|_| e.metadata());
            let Ok(md) = md else { continue };
            let mtime = md.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_secs());
            let rel = e.path().strip_prefix(root).map(|r| r.display().to_string()).unwrap_or(name.clone());
            found.push(json!({"path": rel, "name": name, "dir": md.is_dir(), "size": md.len(), "mtime": mtime}));
            if found.len() >= FIND_MAX {
                break;
            }
        }
    }
    json!({"path": root, "query": query, "entries": found, "complete": complete && queue.is_empty()})
}

/// The places shown beside the file list: home, the XDG user folders and
/// GTK bookmarks.
pub fn places() -> Json {
    let home = std::env::var("HOME").unwrap_or_else(|_| "/".into());
    let mut out = vec![json!({"name": "Home", "path": home, "icon": "user-home"})];
    let dirs = std::fs::read_to_string(crate::config::default_path().parent().and_then(Path::parent).map(|c| c.join("user-dirs.dirs")).unwrap_or_default()).unwrap_or_default();
    let icon = |k: &str| match k {
        "DESKTOP" => "user-desktop",
        "DOCUMENTS" => "folder-documents",
        "DOWNLOAD" => "folder-download",
        "MUSIC" => "folder-music",
        "PICTURES" => "folder-pictures",
        "VIDEOS" => "folder-videos",
        _ => "folder",
    };
    for line in dirs.lines() {
        let Some((k, v)) = line.split_once('=') else { continue };
        let Some(key) = k.strip_prefix("XDG_").and_then(|k| k.strip_suffix("_DIR")) else { continue };
        if matches!(key, "TEMPLATES" | "PUBLICSHARE") {
            continue;
        }
        let path = v.trim_matches('"').replace("$HOME", &home);
        if path == home || !Path::new(&path).is_dir() {
            continue;
        }
        let name = Path::new(&path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        out.push(json!({"name": name, "path": path, "icon": icon(key)}));
    }
    if out.len() == 1 {
        for (name, icon) in [("Desktop", "user-desktop"), ("Documents", "folder-documents"), ("Downloads", "folder-download"), ("Music", "folder-music"), ("Pictures", "folder-pictures"), ("Videos", "folder-videos")] {
            let p = Path::new(&home).join(name);
            if p.is_dir() {
                out.push(json!({"name": name, "path": p.display().to_string(), "icon": icon}));
            }
        }
    }
    let marks = std::fs::read_to_string(Path::new(&home).join(".config/gtk-3.0/bookmarks")).unwrap_or_default();
    for line in marks.lines() {
        let (uri, label) = line.split_once(' ').map_or((line, None), |(u, l)| (u, Some(l)));
        let Some(path) = uri.strip_prefix("file://").map(percent_decode) else { continue };
        if out.iter().any(|p| p["path"] == path) || !Path::new(&path).is_dir() {
            continue;
        }
        let name = label.map(String::from).unwrap_or_else(|| Path::new(&path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default());
        out.push(json!({"name": name, "path": path, "icon": "folder", "bookmark": true}));
    }
    out.push(json!({"name": "Computer", "path": "/", "icon": "drive-harddisk"}));
    Json::Array(out)
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let hex = |c: u8| (c as char).to_digit(16).map(|d| d as u8);
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len()
            && let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) {
            out.push(h << 4 | l);
            i += 3;
            continue;
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// A file URI for a path (bytes outside the unreserved set escaped).
pub fn file_uri(path: &str) -> String {
    let mut s = String::from("file://");
    for b in path.bytes() {
        if b.is_ascii_alphanumeric() || b"/-_.~".contains(&b) {
            s.push(b as char);
        } else {
            s.push_str(&format!("%{b:02X}"));
        }
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folder_options_are_paths() {
        // Apps send folders as NUL-terminated byte arrays (`ay`), sometimes in a variant.
        let bytes = b"/tmp/some folder\0".to_vec();
        for v in [Value::from(bytes.clone()), Value::Value(Box::new(Value::from(bytes.clone())))] {
            let o = HashMap::from([("current_folder".to_string(), OwnedValue::try_from(v).unwrap())]);
            assert_eq!(bytes_path(&o, "current_folder").as_deref(), Some("/tmp/some folder"));
        }
    }

    #[test]
    fn find_looks_below_nearest_first() {
        let root = std::env::temp_dir().join(format!("webde-find-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        for d in ["a/Photos 2024", "b/c/photos-old", ".hidden/photos", "node_modules/photos"] {
            std::fs::create_dir_all(root.join(d)).unwrap();
        }
        std::fs::write(root.join("photos.txt"), "").unwrap();
        let r = find(&root.display().to_string(), "PHOTOS", false);
        let paths: Vec<&str> = r["entries"].as_array().unwrap().iter().map(|e| e["path"].as_str().unwrap()).collect();
        assert_eq!(paths, ["photos.txt", "a/Photos 2024", "b/c/photos-old"]);
        assert_eq!(r["complete"], true);
        // Every word, hidden folders when asked.
        let r = find(&root.display().to_string(), "photos 2024", true);
        assert_eq!(r["entries"].as_array().unwrap().len(), 1);
        let r = find(&root.display().to_string(), "photos", true);
        assert_eq!(r["entries"].as_array().unwrap().len(), 4);
        std::fs::remove_dir_all(&root).unwrap();
    }
}
