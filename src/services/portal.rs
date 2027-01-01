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
//! - Notification: notifications shown by the page;
//! - GlobalShortcuts: apps' shortcuts, caught by the page; the user picks
//!   the keys once per app (kept in app-shortcuts.json, next to config.toml);
//! - Access: whether an app may use the camera, and the like.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use crate::logging::OrLog;

use serde_json::{Value as Json, json};
use smithay::reexports::calloop::channel::Sender as LoopSender;
use zbus::object_server::{ObjectServer, SignalEmitter};
use zbus::{OwnedObjectPath, OwnedVariant, Variant};

use crate::server::polkit::Slot;
use crate::services::portal_access::{Access, camera_apps};
use crate::services::portal_files::FileChooser;
use crate::services::portal_screen::{self, ScreenCast, ScreenSession};
use crate::services::portal_shortcuts::{GlobalShortcuts, ShortcutSession, Store, change_shortcuts, clip, load_store, shortcut_signal};

const NAME: &str = "org.freedesktop.impl.portal.desktop.webde";

pub(super) const PATH: &str = "/org/freedesktop/portal/desktop";
/// Page notification ids from here up are portal notifications (below:
/// org.freedesktop.Notifications, see tray.rs).
pub const NOTIFY_BASE: u32 = 1 << 30;

static CONFIG_FILE: OnceLock<PathBuf> = OnceLock::new();

/// The config file in use (`--config`): the shell's settings and apps'
/// shortcuts are kept next to it.
pub fn set_config_file(path: PathBuf) {
    let _ = CONFIG_FILE.set(path);
}

pub(super) fn beside_config(name: &str) -> PathBuf {
    CONFIG_FILE.get().cloned().unwrap_or_else(crate::config::default_path).with_file_name(name)
}

// ------------------------------------------------------------ setup

/// Write the session's portal configuration; returns the environment that
/// makes the session's portal frontend (and apps) use it.
pub fn setup(dir: &Path, id: &str) -> Vec<(String, String)> {
    let portals = dir.join(format!("{id}.portals"));
    let conf = config_dir(dir, id);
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
        format!("[portal]\nDBusName={NAME}\nInterfaces=org.freedesktop.impl.portal.Settings;org.freedesktop.impl.portal.FileChooser;org.freedesktop.impl.portal.Inhibit;org.freedesktop.impl.portal.Notification;org.freedesktop.impl.portal.GlobalShortcuts;org.freedesktop.impl.portal.Access;org.freedesktop.impl.portal.ScreenCast;\n"),
    )
    .or_warn("portals: writing webde.portal");
    // WebDE's, then a toolkit's for the rest (never GNOME's: it needs GNOME
    // Shell).
    let rest: Vec<&str> = ["gtk", "kde", "lxqt"].into_iter().filter(|b| have.contains(&format!("{b}.portal"))).collect();
    let secret: Vec<&str> = ["gnome-keyring", "kwallet"].into_iter().filter(|b| have.contains(&format!("{b}.portal"))).collect();
    let mut text = format!("# Written by WebDE for this session.\n[preferred]\ndefault=webde;{}\n", rest.iter().map(|b| format!("{b};")).collect::<String>());
    for iface in ["Settings", "FileChooser", "Inhibit", "Notification", "GlobalShortcuts", "Access", "ScreenCast"] {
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
    // (Empty until there's something for this session's apps only: app_colors.rs.)
    let data = data_dir(dir, id);
    std::fs::create_dir_all(&data).or_warn("creating the session's data folder");
    let data_dirs = std::env::var("XDG_DATA_DIRS").ok().filter(|d| !d.is_empty()).unwrap_or_else(|| "/usr/local/share:/usr/share".into());
    let p = portals.display().to_string();
    vec![
        ("XDG_CURRENT_DESKTOP".into(), "WebDE".into()),
        ("XDG_SESSION_DESKTOP".into(), "WebDE".into()),
        ("DESKTOP_SESSION".into(), "webde".into()),
        ("NIX_XDG_DESKTOP_PORTAL_DIR".into(), p.clone()),
        ("XDG_DESKTOP_PORTAL_DIR".into(), p),
        ("XDG_CONFIG_DIRS".into(), config_dirs),
        ("XDG_DATA_DIRS".into(), format!("{}:{data_dirs}", data.display())),
    ]
}

/// Why apps can't ask for global shortcuts in this session, if they can't:
/// `dbus_off` (`session.dbus`), `no_bus` (dbus-daemon didn't start),
/// `no_backend` (ours didn't), `no_portal` (xdg-desktop-portal isn't
/// installed). For the page to say so.
pub fn shortcuts_problem(dbus: bool, bus: bool, backend: bool) -> Option<&'static str> {
    if !dbus {
        Some("dbus_off")
    } else if !bus {
        Some("no_bus")
    } else if !backend {
        Some("no_backend")
    } else if !frontend_installed() {
        Some("no_portal")
    } else {
        None
    }
}

/// Whether xdg-desktop-portal can be started on a session bus: its D-Bus
/// service file, where dbus-daemon looks.
fn frontend_installed() -> bool {
    static FOUND: OnceLock<bool> = OnceLock::new();
    *FOUND.get_or_init(|| {
        let mut dirs: Vec<PathBuf> = std::env::var_os("XDG_DATA_HOME").map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/share")))
            .into_iter().collect();
        if let Some(d) = std::env::var_os("XDG_DATA_DIRS") {
            dirs.extend(std::env::split_paths(&d));
        }
        dirs.extend(["/run/current-system/sw/share", "/usr/local/share", "/usr/share"].map(PathBuf::from));
        dirs.iter().any(|d| d.join("dbus-1/services/org.freedesktop.portal.Desktop.service").is_file())
    })
}

/// The first of the system's config folders for its apps.
pub fn config_dir(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{id}.xdg"))
}

/// The first of the data folders its apps look in.
pub fn data_dir(dir: &Path, id: &str) -> PathBuf {
    config_dir(dir, id).join("share")
}

/// The session's files for this (removed with the session).
pub fn files(dir: &Path, id: &str) -> [PathBuf; 2] {
    [dir.join(format!("{id}.portals")), config_dir(dir, id)]
}

// ------------------------------------------------------------ backend

/// The size of apps' text, in points, unless the settings say
/// (web/packages/shell/src/shell/config.ts).
const APP_FONT_SIZE: f64 = 11.0;

/// Appearance, as the page says (and the shell's saved settings at start).
#[derive(Clone, Debug, PartialEq)]
pub struct Appearance {
    pub dark: bool,
    /// 0..1 RGB.
    pub accent: (f64, f64, f64),
    pub animations: bool,
    pub cursor_theme: String,
    pub cursor_size: i32,
    /// Empty: apps' own.
    pub icon_theme: String,
    /// As Pango and GTK write one, "Noto Sans 11". Empty: apps' own.
    pub font: String,
    /// The colour scheme's sixteen, `#rrggbb` (web/packages/shell/src/shell/schemes.ts);
    /// none: the page hasn't said.
    pub colors: Vec<String>,
    /// Terminals get them.
    pub terminals: bool,
    /// GTK and KDE apps do; none: nobody has said.
    pub apps: Option<bool>,
}

impl Default for Appearance {
    fn default() -> Self {
        Appearance { dark: true, accent: (0.55, 0.63, 1.0), animations: true, cursor_theme: String::new(), cursor_size: 24, icon_theme: String::new(), font: String::new(), colors: Vec::new(), terminals: false, apps: None }
    }
}

impl Appearance {
    /// The shell's, as it's saved (`settings::shell_settings`).
    pub fn saved(shell: &Json) -> Appearance {
        let mut a = Appearance::default();
        let t = &shell["theme"];
        a.colors = scheme(&t["scheme"]["colors"]);
        a.dark = match (a.colors.first().and_then(|c| parse_hex(c)), a.colors.get(5).and_then(|c| parse_hex(c))) {
            // By its background and its text.
            (Some(b), Some(t)) => b.0 + b.1 + b.2 < t.0 + t.1 + t.2,
            _ => t["mode"].as_str() != Some("light"),
        };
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
        a.icon_theme = t["iconTheme"].as_str().unwrap_or("").into();
        a.font = match t["appFont"].as_str() {
            Some(family) if !family.is_empty() => format!("{family} {}", t["appFontSize"].as_f64().unwrap_or(APP_FONT_SIZE)),
            _ => String::new(),
        };
        a.terminals = t["terminals"].as_bool() == Some(true);
        a.apps = t["apps"].as_bool();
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
            icon_theme: v["icon_theme"].as_str().unwrap_or("").into(),
            font: v["font"].as_str().unwrap_or("").into(),
            colors: scheme(&v["colors"]),
            terminals: v["terminals"].as_bool().unwrap_or(d.terminals),
            apps: v["apps"].as_bool(),
        }
    }

    /// Settings by namespace and key.
    fn settings(&self) -> Vec<(&'static str, &'static str, Variant<'static>)> {
        let mut v: Vec<(&'static str, &'static str, Variant<'static>)> = vec![
            ("org.freedesktop.appearance", "color-scheme", Variant::U32(if self.dark { 1 } else { 2 })),
            ("org.freedesktop.appearance", "accent-color", Variant::from(self.accent)),
            ("org.freedesktop.appearance", "contrast", Variant::U32(0)),
            ("org.freedesktop.appearance", "reduced-motion", Variant::U32(if self.animations { 0 } else { 1 })),
            ("org.gnome.desktop.interface", "color-scheme", Variant::from(if self.dark { "prefer-dark" } else { "default" })),
            ("org.gnome.desktop.interface", "enable-animations", Variant::Bool(self.animations)),
            ("org.gnome.desktop.interface", "cursor-size", Variant::I32(self.cursor_size)),
        ];
        if !self.cursor_theme.is_empty() {
            v.push(("org.gnome.desktop.interface", "cursor-theme", Variant::from(self.cursor_theme.clone())));
        }
        if !self.icon_theme.is_empty() {
            v.push(("org.gnome.desktop.interface", "icon-theme", Variant::from(self.icon_theme.clone())));
        }
        if !self.font.is_empty() {
            v.push(("org.gnome.desktop.interface", "font-name", Variant::from(self.font.clone())));
        }
        v
    }
}

/// A scheme's sixteen colours, all of them good, or none.
fn scheme(v: &Json) -> Vec<String> {
    let colors: Vec<String> = v.as_array().into_iter().flatten().filter_map(Json::as_str).filter(|c| parse_hex(c).is_some()).map(String::from).collect();
    if colors.len() == 16 { colors } else { Vec::new() }
}

fn parse_hex(s: &str) -> Option<(f64, f64, f64)> {
    let s = s.strip_prefix('#')?;
    if s.len() != 6 || !s.is_ascii() {
        return None;
    }
    let c = |i: usize| u8::from_str_radix(&s[i..i + 2], 16).ok().map(|v| v as f64 / 255.0);
    Some((c(0)?, c(2)?, c(4)?))
}

/// Requests from the session loop.
pub enum Cmd {
    /// The page (re)connected: resend open dialogs.
    Refresh,
    /// The page is gone: apps' shortcuts held there aren't any more.
    LetGo,
    Appearance(Appearance),
    /// A file dialog's answer (`null`: cancelled).
    FileChooserDone { id: u32, reply: Json },
    NotificationAction { id: u32, action: String },
    NotificationClosed { id: u32 },
    /// The answer to an app asking for shortcuts: `[{id, keys, label}]`
    /// (`null`: not now).
    ShortcutsDone { id: u32, reply: Json },
    /// An app's shortcut pressed or let go.
    Shortcut { app: String, id: String, pressed: bool },
    /// New keys for an app's shortcut (Settings); `keys` "": none.
    ShortcutSet { app: String, id: String, keys: String, label: String },
    /// Forget an app's shortcuts: it asks again next time.
    ShortcutsForget { app: String },
    /// The answer to a question of the Access portal: `{allow, choices}`
    /// (`null`: closed without one).
    AccessDone { id: u32, reply: Json },
    /// Which apps may use the camera, for Settings; `forget` one first.
    CameraApps { forget: Option<String> },
    /// The answer to an app that wants the screen: `{node, w, h, screen}`,
    /// its PipeWire node (`null`: no).
    ScreenDone { id: u32, reply: Json },
    /// The user stopped sharing this one.
    ScreenStopped { id: u32 },
}

/// Events for the session loop.
pub enum Event {
    /// Keep the screen on (an app asked through the Inhibit portal).
    Inhibit(bool),
    /// An app stopped using the screen it got.
    ScreenEnded(u32),
    /// The same, of one that may come back to it.
    ScreenLeft(u32),
    /// It's back: the answer is ScreenDone's, `null` if the user has to be
    /// asked again.
    ScreenAgain(u32, Arc<Slot<Json>>),
}

struct Notif {
    app_id: String,
    id: String,
    default: Option<(String, Option<OwnedVariant>)>,
    buttons: Vec<(String, Option<OwnedVariant>)>,
}

#[derive(Default)]
pub(super) struct Shared {
    appearance: Appearance,
    pub(super) next: u32,
    /// Open file dialogs: their message (resent on reconnect) and answer.
    pub(super) dialogs: HashMap<u32, (Json, Arc<Slot<Json>>)>,
    inhibits: u32,
    notifs: HashMap<u32, Notif>,
    /// Apps' shortcut sessions, by their handle.
    pub(super) shortcut_sessions: HashMap<OwnedObjectPath, ShortcutSession>,
    /// Apps that share the screen, or are about to, by their handle.
    pub(super) screens: HashMap<OwnedObjectPath, ScreenSession>,
    /// Every app's keys, as kept on disk.
    pub(super) shortcuts: Store,
    /// Shortcuts held down (app, id): let go when the page goes.
    pub(super) held: HashSet<(String, String)>,
}

pub struct Portal {
    tx: std::sync::mpsc::Sender<Cmd>,
}

impl Portal {
    pub fn start(address: &str, appearance: Appearance, to_page: LoopSender<Json>, events: LoopSender<Event>) -> Option<Portal> {
        let shared = Arc::new(Mutex::new(Shared { appearance, next: 1, shortcuts: load_store(), ..Default::default() }));
        let ctx = Ctx { shared: shared.clone(), to_page: to_page.clone(), events };
        let conn = zbus::connection::Builder::address(address)
            .name(NAME)
            .serve_at(PATH, Settings { ctx: ctx.clone() })
            .serve_at(PATH, FileChooser { ctx: ctx.clone() })
            .serve_at(PATH, Inhibit { ctx: ctx.clone() })
            .serve_at(PATH, Notification { ctx: ctx.clone() })
            .serve_at(PATH, GlobalShortcuts { ctx: ctx.clone() })
            .serve_at(PATH, Access { ctx: ctx.clone() })
            .serve_at(PATH, ScreenCast { ctx: ctx.clone() })
            .build();
        let conn = match zbus::block_on(conn) {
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
pub(super) struct Ctx {
    pub(super) shared: Arc<Mutex<Shared>>,
    pub(super) to_page: LoopSender<Json>,
    pub(super) events: LoopSender<Event>,
}

/// The page that held shortcuts is gone: they aren't held any more.
fn let_go(conn: &zbus::Connection, ctx: &Ctx) {
    let held: Vec<(String, String)> = ctx.shared.lock().unwrap().held.drain().collect();
    for (app, id) in held {
        shortcut_signal(conn, ctx, &app, &id, false);
    }
}

fn handle(conn: &zbus::Connection, ctx: &Ctx, cmd: Cmd) {
    match cmd {
        Cmd::Refresh => {
            let msgs: Vec<Json> = ctx.shared.lock().unwrap().dialogs.values().map(|(m, _)| m.clone()).collect();
            for m in msgs {
                let _ = ctx.to_page.send(m);
            }
            let_go(conn, ctx);
            // Another session may have changed the keys meanwhile.
            let fresh = load_store();
            change_shortcuts(conn, ctx, |s| *s = fresh, false);
        }
        Cmd::LetGo => let_go(conn, ctx),
        Cmd::Appearance(a) => {
            let old = {
                let mut g = ctx.shared.lock().unwrap();
                if g.appearance == a {
                    return;
                }
                std::mem::replace(&mut g.appearance, a.clone())
            };
            let before: HashMap<(&str, &str), Variant> = old.settings().into_iter().map(|(n, k, v)| ((n, k), v)).collect();
            let Ok(iface) = zbus::block_on(conn.object_server().interface::<_, Settings>(PATH)) else { return };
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
            let Ok(iface) = zbus::block_on(conn.object_server().interface::<_, Notification>(PATH)) else { return };
            let params: Vec<Variant> = target.iter().map(|t| Variant::from(t.try_clone().unwrap_or_else(|_| OwnedVariant::from(0u8)))).collect();
            let _ = zbus::block_on(Notification::action_invoked(iface.signal_emitter(), &n.app_id, &n.id, &name, params));
        }
        Cmd::NotificationClosed { id } => {
            ctx.shared.lock().unwrap().notifs.remove(&id);
        }
        Cmd::CameraApps { forget } => camera_apps(conn, ctx, forget),
        Cmd::ScreenStopped { id } => portal_screen::stopped(conn, ctx, id),
        Cmd::ShortcutsDone { id, reply } | Cmd::AccessDone { id, reply } | Cmd::ScreenDone { id, reply } => {
            if let Some((_, slot)) = ctx.shared.lock().unwrap().dialogs.remove(&id) {
                slot.put(reply);
            }
        }
        Cmd::Shortcut { app, id, pressed } => {
            let fresh = {
                let mut g = ctx.shared.lock().unwrap();
                let key = (app.clone(), id.clone());
                if pressed { g.held.insert(key) } else { g.held.remove(&key) }
            };
            if fresh {
                shortcut_signal(conn, ctx, &app, &id, pressed);
            }
        }
        Cmd::ShortcutSet { app, id, keys, label } => {
            let fresh = load_store();
            change_shortcuts(conn, ctx, |s| {
                *s = fresh;
                if let Some(b) = s.get_mut(&app).and_then(|a| a.iter_mut().find(|k| k.id == id)) {
                    b.keys = clip(&keys);
                    b.label = if b.keys.is_empty() { String::new() } else { clip(&label) };
                }
            }, true);
        }
        Cmd::ShortcutsForget { app } => {
            let fresh = load_store();
            change_shortcuts(conn, ctx, |s| {
                *s = fresh;
                s.remove(&app);
            }, true);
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
    async fn read_all(&self, namespaces: Vec<String>) -> HashMap<String, HashMap<String, OwnedVariant>> {
        let a = self.ctx.shared.lock().unwrap().appearance.clone();
        let mut out: HashMap<String, HashMap<String, OwnedVariant>> = HashMap::new();
        for (ns, key, v) in a.settings() {
            if ns_matches(&namespaces, ns)
                && let Ok(v) = OwnedVariant::try_from(v) {
                out.entry(ns.into()).or_default().insert(key.into(), v);
            }
        }
        out
    }

    async fn read(&self, namespace: String, key: String) -> zbus::fdo::Result<OwnedVariant> {
        let a = self.ctx.shared.lock().unwrap().appearance.clone();
        a.settings()
            .into_iter()
            .find(|(n, k, _)| *n == namespace && *k == key)
            .and_then(|(_, _, v)| OwnedVariant::try_from(v).ok())
            .ok_or_else(|| zbus::fdo::Error::Failed(format!("no setting {namespace} {key}")))
    }

    #[zbus(signal)]
    async fn setting_changed(emitter: &SignalEmitter<'_>, namespace: &str, key: &str, value: Variant<'_>) -> zbus::Result<()>;

    #[zbus(property)]
    fn version(&self) -> u32 {
        2
    }
}

// ------------------------------------------------------------ Request

pub(super) enum ReqKind {
    Dialog(u32),
    Inhibit,
    /// An app asking for shortcuts.
    Shortcuts(u32),
    /// A question of the Access portal.
    Access(u32),
    /// An app that wants the screen.
    Screen(u32),
}

/// A request object at the handle the frontend gave: closing it cancels a
/// dialog or ends an inhibition.
pub(super) struct Request {
    pub(super) ctx: Ctx,
    pub(super) kind: ReqKind,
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
            ReqKind::Shortcuts(id) => {
                let slot = self.ctx.shared.lock().unwrap().dialogs.remove(&id).map(|(_, s)| s);
                if let Some(s) = slot {
                    s.put(Json::Null);
                }
                let _ = self.ctx.to_page.send(json!({"t": "app_shortcuts_request_close", "id": id}));
            }
            ReqKind::Access(id) => {
                let slot = self.ctx.shared.lock().unwrap().dialogs.remove(&id).map(|(_, s)| s);
                if let Some(s) = slot {
                    s.put(Json::Null);
                }
                let _ = self.ctx.to_page.send(json!({"t": "access_close", "id": id}));
            }
            ReqKind::Screen(id) => {
                let slot = self.ctx.shared.lock().unwrap().dialogs.remove(&id).map(|(_, s)| s);
                if let Some(s) = slot {
                    s.put(Json::Null);
                }
                let _ = self.ctx.to_page.send(json!({"t": "screen_request_close", "id": id}));
                // (The browser may have said yes just now.)
                let _ = self.ctx.events.send(Event::ScreenEnded(id));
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

struct Inhibit {
    ctx: Ctx,
}

#[zbus::interface(name = "org.freedesktop.impl.portal.Inhibit")]
impl Inhibit {
    async fn inhibit(&self, #[zbus(object_server)] server: &ObjectServer, handle: OwnedObjectPath, app_id: String, _window: String, flags: u32, _options: HashMap<String, OwnedVariant>) {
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
fn icon_url(v: &OwnedVariant) -> Option<String> {
    let Variant::Structure(s) = crate::services::tray::unwrap(v) else { return None };
    let f = s.fields();
    let kind = crate::services::tray::as_str(f.first()?)?;
    let data = crate::services::tray::unwrap(f.get(1)?);
    match kind.as_str() {
        "themed" => {
            let names: Vec<String> = match data {
                Variant::Array(a) => a.iter().filter_map(crate::services::tray::as_str).collect(),
                v => crate::services::tray::as_str(v).into_iter().collect(),
            };
            let icon = names.iter().find_map(|n| crate::icons::by_name(n))?;
            Some(format!("data:{};base64,{}", icon.mime, crate::services::tray::base64(&icon.data)))
        }
        "bytes" => {
            let bytes: Vec<u8> = Vec::try_from(data.try_clone().ok()?).ok()?;
            let mime = if bytes.starts_with(b"\x89PNG") { "image/png" } else if bytes.starts_with(b"<") || bytes.windows(4).any(|w| w == b"<svg") { "image/svg+xml" } else { "image/jpeg" };
            Some(format!("data:{mime};base64,{}", crate::services::tray::base64(&bytes)))
        }
        _ => None,
    }
}

#[zbus::interface(name = "org.freedesktop.impl.portal.Notification")]
impl Notification {
    async fn add_notification(&self, app_id: String, id: String, notification: HashMap<String, OwnedVariant>) {
        let s = |k: &str| notification.get(k).and_then(|v| crate::services::tray::as_str(v)).unwrap_or_default();
        let target = |d: &HashMap<String, OwnedVariant>| d.get("target").and_then(|t| t.try_clone().ok());
        let mut buttons: Vec<(String, Option<OwnedVariant>)> = Vec::new();
        let mut labels: Vec<Json> = Vec::new();
        let list: Vec<HashMap<String, OwnedVariant>> = notification.get("buttons").and_then(|v| v.try_clone().ok()).and_then(|v| Vec::try_from(v).ok()).unwrap_or_default();
        for (i, b) in list.iter().enumerate() {
            let get = |k: &str| b.get(k).and_then(|v| crate::services::tray::as_str(v)).unwrap_or_default();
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
        let image = notification.get("icon").and_then(icon_url).or_else(|| crate::icons::for_app(&app_id).map(|i| format!("data:{};base64,{}", i.mime, crate::services::tray::base64(&i.data))));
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
    async fn action_invoked(emitter: &SignalEmitter<'_>, app_id: &str, id: &str, action: &str, parameter: Vec<Variant<'_>>) -> zbus::Result<()>;

    #[zbus(property)]
    fn version(&self) -> u32 {
        1
    }

    #[zbus(property)]
    fn supported_options(&self) -> HashMap<String, OwnedVariant> {
        HashMap::new()
    }
}
