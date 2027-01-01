//! System tray: hosts StatusNotifierItem icons (the D-Bus tray protocol
//! used by KDE, libappindicator/Ayatana, Qt, Electron, Steam, …) on the
//! session's private bus, and shows them in the browser's bar.
//!
//! WebDE is the bus's `org.kde.StatusNotifierWatcher` (where apps register
//! their items) and its only host (what displays them). Item menus are
//! `com.canonical.dbusmenu` trees, sent to the browser and drawn as web
//! menus. Old XEmbed tray icons (an X11 window inside the tray) aren't
//! supported.
//!
//! It's also the session's notification server
//! (`org.freedesktop.Notifications`): notifications appear in the page.
//!
//! All D-Bus work happens on a thread of its own; the session loop gets
//! JSON for the browser.

use crate::services::dbus::{call, messages};
use crate::logging::OrLog;
use std::collections::HashMap;
use std::sync::mpsc;
use std::time::Duration;

use serde_json::{Value as Json, json};
use smithay::reexports::calloop::channel::Sender as LoopSender;
use zbus::{Connection, MessageStream, connection};
use zbus::message::Header;
use zbus::names::BusName;
use zbus::{OwnedVariant, Variant};

/// Apps that don't answer a call within this are skipped.
const CALL_TIMEOUT: Duration = Duration::from_secs(3);

const WATCHER: &str = "org.kde.StatusNotifierWatcher";
const WATCHER_PATH: &str = "/StatusNotifierWatcher";
const ITEM: &str = "org.kde.StatusNotifierItem";
const MENU: &str = "com.canonical.dbusmenu";
const NOTIFICATIONS: &str = "org.freedesktop.Notifications";
const NOTIFICATIONS_PATH: &str = "/org/freedesktop/Notifications";

/// Requests from the browser (and internal events).
pub enum Cmd {
    Register { service: String, sender: String },
    Changed { sender: String, path: String },
    OwnerGone(String),
    /// The browser (re)connected: send the whole tray.
    Refresh,
    /// `kind`: "primary", "secondary" or "context"; x/y: pointer position.
    /// `token`s are for the app to bring its window to the front with.
    Activate { id: String, kind: String, x: i32, y: i32, token: String },
    Scroll { id: String, delta: i32, horizontal: bool },
    Menu { id: String },
    MenuEvent { id: String, item: i32, token: String },
    /// A notification for the browser (from an app).
    Notify(Json),
    /// An app withdrew its notification.
    CloseNotification(u32),
    /// The user closed one (reason 2) or it expired (1).
    NotificationClosed { id: u32, reason: u32 },
    NotificationAction { id: u32, action: String, token: String },
}

pub struct Tray {
    tx: mpsc::Sender<Cmd>,
}

impl Tray {
    /// Serve the tray on the bus at `address`; `out` gets messages for the
    /// browser.
    pub fn start(address: &str, out: LoopSender<Json>) -> Option<Tray> {
        let (tx, rx) = mpsc::channel();
        let watcher = Watcher { tx: tx.clone(), items: Default::default() };
        let items = watcher.items.clone();
        let notifications = Notifications { tx: tx.clone(), next: std::sync::atomic::AtomicU32::new(1) };
        let conn = connection::Builder::address(address)
            .name(WATCHER)
            .serve_at(WATCHER_PATH, watcher)
            .name(NOTIFICATIONS)
            .serve_at(NOTIFICATIONS_PATH, notifications)
            .method_timeout(CALL_TIMEOUT)
            .build();
        let conn = match zbus::block_on(conn) {
            Ok(c) => c,
            Err(e) => {
                tracing::warn!("system tray unavailable: {e}");
                return None;
            }
        };
        // Item changes (icon, title, status…) and items whose app went away.
        watch(&conn, "type='signal',interface='org.kde.StatusNotifierItem'", tx.clone(), |msg| {
            let h = msg.header();
            Some(Cmd::Changed { sender: h.sender()?.to_string(), path: h.path()?.to_string() })
        });
        watch(&conn, "type='signal',sender='org.freedesktop.DBus',member='NameOwnerChanged'", tx.clone(), |msg| {
            let (name, _old, new): (String, String, String) = msg.body().deserialize().ok()?;
            new.is_empty().then_some(Cmd::OwnerGone(name))
        });
        std::thread::Builder::new()
            .name("tray".into())
            .spawn(move || Host { conn, out, items: Vec::new(), registered: items }.run(rx))
            .ok()?;
        Some(Tray { tx })
    }

    pub fn send(&self, cmd: Cmd) {
        let _ = self.tx.send(cmd);
    }
}

pub(crate) fn watch<C: Send + 'static>(conn: &Connection, rule: &str, tx: mpsc::Sender<C>, f: impl Fn(&zbus::Message) -> Option<C> + Send + 'static) {
    let Ok(rule) = zbus::MatchRule::try_from(rule) else { return };
    let it = match zbus::block_on(MessageStream::for_match_rule(rule, conn, std::num::NonZeroUsize::new(256))) {
        Ok(stream) => messages(stream),
        Err(e) => {
            tracing::warn!("tray: can't watch D-Bus signals: {e}");
            return;
        }
    };
    std::thread::spawn(move || {
        for msg in it {
            if let Some(cmd) = f(&msg)
                && tx.send(cmd).is_err() {
                break;
            }
        }
    });
}

type Shared = std::sync::Arc<std::sync::Mutex<Vec<String>>>;

struct Watcher {
    tx: mpsc::Sender<Cmd>,
    items: Shared,
}

#[zbus::interface(name = "org.kde.StatusNotifierWatcher")]
impl Watcher {
    fn register_status_notifier_item(&self, #[zbus(header)] hdr: Header<'_>, service: &str) {
        let sender = hdr.sender().map(|s| s.to_string()).unwrap_or_default();
        let _ = self.tx.send(Cmd::Register { service: service.into(), sender });
    }

    fn register_status_notifier_host(&self, _service: &str) {}

    #[zbus(property)]
    fn registered_status_notifier_items(&self) -> Vec<String> {
        self.items.lock().unwrap().clone()
    }

    #[zbus(property)]
    fn is_status_notifier_host_registered(&self) -> bool {
        true
    }

    #[zbus(property)]
    fn protocol_version(&self) -> i32 {
        0
    }
}

struct Notifications {
    tx: mpsc::Sender<Cmd>,
    next: std::sync::atomic::AtomicU32,
}

#[zbus::interface(name = "org.freedesktop.Notifications")]
impl Notifications {
    #[allow(clippy::too_many_arguments)]
    fn notify(
        &self,
        app_name: String,
        replaces_id: u32,
        app_icon: String,
        summary: String,
        body: String,
        actions: Vec<String>,
        hints: HashMap<String, OwnedVariant>,
        expire_timeout: i32,
    ) -> u32 {
        let id = if replaces_id != 0 { replaces_id } else { self.next.fetch_add(1, std::sync::atomic::Ordering::Relaxed) };
        let hint = |k: &str| hints.get(k).map(|v| unwrap(v));
        // Image: inline pixels, then a path or icon name, then the app's icon.
        let image = hint("image-data")
            .or(hint("image_data"))
            .or(hint("icon_data"))
            .and_then(image_data_png)
            .or_else(|| hint("image-path").or(hint("image_path")).and_then(as_str).and_then(|p| icon_any(&p)))
            .or_else(|| icon_any(&app_icon))
            .or_else(|| hint("desktop-entry").and_then(as_str).and_then(|d| crate::icons::for_app(&d)).map(|i| (i.mime, i.data)))
            .map(|(mime, data)| format!("data:{mime};base64,{}", base64(&data)));
        let urgency = match hint("urgency") {
            Some(Variant::U8(u)) => *u,
            _ => 1,
        };
        let resident = matches!(hint("resident"), Some(Variant::Bool(true)));
        // Actions come as [key, label, key, label…].
        let acts: Vec<Json> = actions.as_chunks::<2>().0.iter().map(|a| json!({"key": a[0], "label": a[1]})).collect();
        let _ = self.tx.send(Cmd::Notify(json!({
            "t": "notify", "id": id, "app": app_name, "summary": summary, "body": strip_markup(&body),
            "image": image, "actions": acts, "urgency": urgency, "timeout": expire_timeout, "resident": resident,
        })));
        id
    }

    fn close_notification(&self, id: u32) {
        let _ = self.tx.send(Cmd::CloseNotification(id));
    }

    fn get_capabilities(&self) -> Vec<String> {
        ["actions", "body", "icon-static", "persistence"].map(String::from).to_vec()
    }

    fn get_server_information(&self) -> (String, String, String, String) {
        ("WebDE".into(), "WebDE".into(), env!("CARGO_PKG_VERSION").into(), "1.2".into())
    }
}

/// An icon given as a file path, `file://` URL or theme name.
fn icon_any(s: &str) -> Option<(&'static str, Vec<u8>)> {
    let s = s.strip_prefix("file://").unwrap_or(s);
    if s.is_empty() {
        return None;
    }
    crate::icons::by_name(s).map(|i| (i.mime, i.data))
}

/// Notification `image-data`: `(iiibiiay)` (width, height, rowstride,
/// has alpha, bits per sample, channels, pixels) as PNG.
fn image_data_png(v: &Variant) -> Option<(&'static str, Vec<u8>)> {
    let Variant::Structure(st) = v else { return None };
    let f = st.fields();
    let (Some(Variant::I32(w)), Some(Variant::I32(h)), Some(Variant::I32(stride)), Some(Variant::I32(ch)), Some(Variant::Array(px))) =
        (f.first(), f.get(1), f.get(2), f.get(5), f.get(6))
    else {
        return None;
    };
    let (w, h, stride, ch) = (*w as usize, *h as usize, *stride as usize, *ch as usize);
    let px: Vec<u8> = px.inner().iter().map(|v| if let Variant::U8(b) = v { *b } else { 0 }).collect();
    if w == 0 || h == 0 || !(3..=4).contains(&ch) || px.len() < stride * (h - 1) + w * ch {
        return None;
    }
    let mut rgba = Vec::with_capacity(w * h * 4);
    for y in 0..h {
        for x in 0..w {
            let p = &px[y * stride + x * ch..];
            rgba.extend_from_slice(&[p[0], p[1], p[2], if ch == 4 { p[3] } else { 255 }]);
        }
    }
    png_rgba(w as u32, h as u32, &rgba)
}

fn png_rgba(w: u32, h: u32, rgba: &[u8]) -> Option<(&'static str, Vec<u8>)> {
    let mut out = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut out, w, h);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        let mut wr = enc.write_header().ok()?;
        wr.write_image_data(rgba).ok()?;
    }
    Some(("image/png", out))
}

struct Item {
    /// `bus` + `path`; what the browser calls it.
    id: String,
    bus: String,
    /// Unique name owning `bus` (signals come from it).
    owner: String,
    path: String,
    menu: Option<String>,
    json: Json,
}

/// Give a tray item a token before a click on it, as KDE does. Qt's items take it; others answer
/// that they don't know the method.
fn provide_token(conn: &Connection, bus: &str, path: &str, token: &str) {
    let _ = call(conn, bus, path, ITEM, "ProvideXdgActivationToken", &(token,));
}

struct Host {
    conn: Connection,
    out: LoopSender<Json>,
    items: Vec<Item>,
    registered: Shared,
}

impl Host {
    fn run(mut self, rx: mpsc::Receiver<Cmd>) {
        while let Ok(cmd) = rx.recv() {
            match cmd {
                Cmd::Register { service, sender } => self.register(service, sender),
                Cmd::Changed { sender, path } => {
                    let ids: Vec<usize> = (0..self.items.len()).filter(|&i| self.items[i].owner == sender && self.items[i].path == path).collect();
                    for i in ids {
                        self.refetch(i);
                    }
                    self.publish();
                }
                Cmd::OwnerGone(name) => {
                    let before = self.items.len();
                    let gone: Vec<String> = self.items.iter().filter(|i| i.bus == name || i.owner == name).map(|i| i.id.clone()).collect();
                    self.items.retain(|i| i.bus != name && i.owner != name);
                    if self.items.len() != before {
                        for id in gone {
                            self.signal("StatusNotifierItemUnregistered", &id);
                        }
                        self.publish();
                    }
                }
                Cmd::Refresh => self.publish(),
                Cmd::Notify(n) => {
                    let _ = self.out.send(n);
                }
                Cmd::CloseNotification(id) => {
                    let _ = self.out.send(json!({"t": "notify_close", "id": id}));
                    self.notification_signal("NotificationClosed", &(id, 3u32));
                }
                Cmd::NotificationClosed { id, reason } => self.notification_signal("NotificationClosed", &(id, reason)),
                Cmd::NotificationAction { id, action, token } => {
                    // (In this order, says the specification.)
                    self.notification_signal("ActivationToken", &(id, token));
                    self.notification_signal("ActionInvoked", &(id, action.as_str()));
                }
                Cmd::Activate { id, kind, x, y, token } => {
                    let Some(it) = self.items.iter().find(|i| i.id == id) else { continue };
                    let method = match kind.as_str() {
                        "secondary" => "SecondaryActivate",
                        "context" => "ContextMenu",
                        _ => "Activate",
                    };
                    let (bus, path) = (it.bus.clone(), it.path.clone());
                    // Fire and forget: apps may take a while (or open a
                    // window before answering).
                    let conn = self.conn.clone();
                    std::thread::spawn(move || {
                        provide_token(&conn, &bus, &path, &token);
                        if let Err(e) = call(&conn, bus.as_str(), path.as_str(), ITEM, method, &(x, y)) {
                            tracing::debug!("tray {method}: {e}");
                        }
                    });
                }
                Cmd::Scroll { id, delta, horizontal } => {
                    let Some(it) = self.items.iter().find(|i| i.id == id) else { continue };
                    let o = if horizontal { "horizontal" } else { "vertical" };
                    call(&self.conn, it.bus.as_str(), it.path.as_str(), ITEM, "Scroll", &(delta, o)).or_debug("tray: scroll");
                }
                Cmd::Menu { id } => {
                    let Some(it) = self.items.iter().find(|i| i.id == id) else { continue };
                    let Some(menu) = it.menu.clone() else { continue };
                    let bus = it.bus.clone();
                    let items = match self.menu_layout(&bus, &menu) {
                        Ok(items) => items,
                        Err(e) => {
                            tracing::debug!("tray menu: {e}");
                            json!([])
                        }
                    };
                    let _ = self.out.send(json!({"t": "tray_menu", "id": id, "items": items}));
                }
                Cmd::MenuEvent { id, item, token } => {
                    let Some(it) = self.items.iter().find(|i| i.id == id) else { continue };
                    let Some(menu) = it.menu.clone() else { continue };
                    let (bus, path, conn) = (it.bus.clone(), it.path.clone(), self.conn.clone());
                    std::thread::spawn(move || {
                        provide_token(&conn, &bus, &path, &token);
                        let body = (item, "clicked", Variant::from(0i32), 0u32);
                        if let Err(e) = call(&conn, bus.as_str(), menu.as_str(), MENU, "Event", &body) {
                            tracing::debug!("tray menu event: {e}");
                        }
                    });
                }
            }
        }
    }

    fn register(&mut self, service: String, sender: String) {
        // Items register either a bus name (path is the standard one) or,
        // Ayatana-style, an object path on the sender's connection.
        let (bus, path) = if service.starts_with('/') { (sender.clone(), service) } else { (service, "/StatusNotifierItem".to_string()) };
        let id = format!("{bus}{path}");
        if self.items.iter().any(|i| i.id == id) {
            return;
        }
        let owner = if bus.starts_with(':') { bus.clone() } else { self.owner_of(&bus).unwrap_or(sender) };
        self.items.push(Item { id: id.clone(), bus, owner, path, menu: None, json: Json::Null });
        let i = self.items.len() - 1;
        self.refetch(i);
        tracing::info!("tray item {id}: {}", self.items[i].json["title"]);
        self.signal("StatusNotifierItemRegistered", &id);
        self.publish();
    }

    fn notification_signal<B: serde::Serialize + zbus::DynamicType>(&self, name: &str, body: &B) {
        zbus::block_on(self.conn.emit_signal(None::<BusName>, NOTIFICATIONS_PATH, NOTIFICATIONS, name, body)).or_debug("tray: signal");
    }

    fn owner_of(&self, name: &str) -> Option<String> {
        let r = call(&self.conn, "org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "GetNameOwner", &(name,)).ok()?;
        r.body().deserialize::<String>().ok()
    }

    fn signal(&self, name: &str, id: &str) {
        *self.registered.lock().unwrap() = self.items.iter().map(|i| i.id.clone()).collect();
        zbus::block_on(self.conn.emit_signal(None::<BusName>, WATCHER_PATH, WATCHER, name, &(id,))).or_debug("tray: signal");
    }

    fn refetch(&mut self, i: usize) {
        let it = &self.items[i];
        let props: HashMap<String, OwnedVariant> = match call(&self.conn, it.bus.as_str(), it.path.as_str(), "org.freedesktop.DBus.Properties", "GetAll", &(ITEM,))
            .and_then(|r| r.body().deserialize())
        {
            Ok(p) => p,
            Err(e) => {
                tracing::debug!("tray item {}: {e}", it.id);
                HashMap::new()
            }
        };
        let get = |k: &str| props.get(k).map(|v| unwrap(v));
        let s = |k: &str| get(k).and_then(as_str).unwrap_or_default();
        let status = s("Status");
        let icon_name = if status == "NeedsAttention" && !s("AttentionIconName").is_empty() { s("AttentionIconName") } else { s("IconName") };
        let pixmap = if status == "NeedsAttention" { get("AttentionIconPixmap").and_then(pixmap_png) } else { None };
        let icon = icon_by_name(&icon_name, &s("IconThemePath"))
            .or(pixmap)
            .or_else(|| get("IconPixmap").and_then(pixmap_png))
            .map(|(mime, data)| format!("data:{mime};base64,{}", base64(&data)));
        let (tip_title, tip_text) = match get("ToolTip") {
            Some(Variant::Structure(st)) => {
                let f = st.fields();
                (f.get(2).and_then(as_str).unwrap_or_default(), f.get(3).and_then(as_str).unwrap_or_default())
            }
            _ => (String::new(), String::new()),
        };
        let menu = get("Menu").and_then(as_str).filter(|m| !m.is_empty() && m != "/");
        let item_is_menu = matches!(get("ItemIsMenu"), Some(Variant::Bool(true)));
        let title = [s("Title"), tip_title.clone(), s("Id")].into_iter().find(|t| !t.is_empty()).unwrap_or_default();
        let it = &mut self.items[i];
        it.menu = menu;
        it.json = json!({
            "id": it.id, "title": title, "app": s("Id"), "status": status, "icon": icon,
            "tooltip": if tip_text.is_empty() { tip_title } else { format!("{tip_title}\n{}", strip_markup(&tip_text)) },
            "menu": it.menu.is_some(), "item_is_menu": item_is_menu,
        });
    }

    fn publish(&self) {
        let items: Vec<&Json> = self.items.iter().map(|i| &i.json).collect();
        let _ = self.out.send(json!({"t": "tray", "items": items}));
    }

    fn menu_layout(&self, bus: &str, path: &str) -> zbus::Result<Json> {
        // Let the app fill in the menu (some build it lazily).
        call(&self.conn, bus, path, MENU, "AboutToShow", &(0i32,)).or_debug("tray: AboutToShow");
        let reply = call(&self.conn, bus, path, MENU, "GetLayout", &(0i32, -1i32, Vec::<String>::new()))?;
        // (revision, (id, properties, children)) of the root item.
        type Layout = (u32, (i32, HashMap<String, OwnedVariant>, Vec<OwnedVariant>));
        let (_rev, (_id, _props, children)): Layout = reply.body().deserialize()?;
        Ok(Json::Array(children.iter().filter_map(|c| menu_node(unwrap(c))).collect()))
    }
}

/// Strip variant wrappers.
pub(crate) fn unwrap<'a>(v: &'a Variant<'a>) -> &'a Variant<'a> {
    match v {
        Variant::Variant(inner) => unwrap(inner),
        v => v,
    }
}

pub(crate) fn as_str(v: &Variant) -> Option<String> {
    match unwrap(v) {
        Variant::Str(s) => Some(s.to_string()),
        Variant::ObjectPath(p) => Some(p.to_string()),
        _ => None,
    }
}

/// A dbusmenu node `(ia{sv}av)` as JSON for the browser.
fn menu_node(v: &Variant) -> Option<Json> {
    let Variant::Structure(st) = v else { return None };
    let f = st.fields();
    let Variant::I32(id) = *f.first()? else { return None };
    let mut props: HashMap<String, &Variant> = HashMap::new();
    if let Some(Variant::Dict(d)) = f.get(1) {
        for (k, v) in d.iter() {
            if let Some(k) = as_str(k) {
                props.insert(k, unwrap(v));
            }
        }
    }
    let flag = |k: &str, default: bool| match props.get(k) {
        Some(Variant::Bool(b)) => *b,
        _ => default,
    };
    if !flag("visible", true) {
        return None;
    }
    let s = |k: &str| props.get(k).and_then(|v| as_str(v)).unwrap_or_default();
    let children: Vec<Json> = match f.get(2) {
        Some(Variant::Array(a)) => a.inner().iter().filter_map(|c| menu_node(unwrap(c))).collect(),
        _ => Vec::new(),
    };
    let toggle = s("toggle-type");
    let checked = matches!(props.get("toggle-state"), Some(Variant::I32(1)));
    Some(json!({
        "id": id,
        "label": mnemonic(&s("label")),
        "separator": s("type") == "separator",
        "enabled": flag("enabled", true),
        "toggle": toggle,
        "checked": checked,
        "children": children,
    }))
}

/// "_Open" → "Open", "Save __as" → "Save _as".
fn mnemonic(label: &str) -> String {
    let mut out = String::with_capacity(label.len());
    let mut chars = label.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '_' {
            if chars.peek() == Some(&'_') {
                out.push('_');
                chars.next();
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// The tags that are taken for markup: those notifications may have (bold,
/// italic, underlined, links, pictures), and others apps send, there and in
/// tooltips, from Pango's markup and Qt's rich text.
const TAGS: [&str; 30] = [
    "b", "i", "u", "a", "img", "br", "p", //
    "span", "s", "tt", "big", "small", "sub", "sup", //
    "html", "head", "body", "meta", "qt", "font", "strong", "em", "div", "center", "code", "pre", "ul", "ol", "li", "hr",
];

/// The text without its markup. What isn't markup stays: apps that don't
/// know about it send a plain "1 < 2".
fn strip_markup(s: &str) -> String {
    let mut out = String::new();
    let mut rest = s;
    while let Some(i) = rest.find(['<', '&']) {
        out.push_str(&rest[..i]);
        rest = &rest[i..];
        let (text, len) = tag(rest).or_else(|| entity(rest)).unwrap_or_else(|| (rest[..1].to_string(), 1));
        out.push_str(&text);
        rest = &rest[len..];
    }
    out + rest
}

/// What the tag `s` starts with stands for as text, and its length.
fn tag(s: &str) -> Option<(String, usize)> {
    let end = s.strip_prefix('<')?.find(['<', '>']).map(|i| i + 1).filter(|i| s.as_bytes()[*i] == b'>')?;
    let inner = s[1..end].trim_start_matches('/').trim_end_matches('/');
    let name = inner.split(char::is_whitespace).next()?.to_ascii_lowercase();
    TAGS.contains(&name.as_str()).then(|| (if name == "br" { "\n" } else { "" }.to_string(), end + 1))
}

/// The character the entity `s` starts with stands for, and its length.
fn entity(s: &str) -> Option<(String, usize)> {
    let end = s.bytes().take(10).position(|b| b == b';')?;
    let name = &s[1..end];
    let c = match name {
        "amp" => '&',
        "lt" => '<',
        "gt" => '>',
        "quot" => '"',
        "apos" => '\'',
        "nbsp" => ' ',
        _ => {
            let n = name.strip_prefix('#')?;
            let code = n.strip_prefix(['x', 'X']).map_or_else(|| n.parse().ok(), |h| u32::from_str_radix(h, 16).ok())?;
            char::from_u32(code).filter(|c| !c.is_control() || *c == '\n')?
        }
    };
    Some((c.to_string(), end + 1))
}

fn icon_by_name(name: &str, theme_path: &str) -> Option<(&'static str, Vec<u8>)> {
    if name.is_empty() {
        return None;
    }
    // Apps may ship their icons in a directory of their own.
    if !theme_path.is_empty() {
        let base = std::path::Path::new(theme_path);
        let mut candidates = vec![base.join(format!("{name}.png")), base.join(format!("{name}.svg"))];
        for size in ["scalable", "256x256", "128x128", "64x64", "48x48", "32x32", "24x24", "22x22", "16x16"] {
            for cat in ["apps", "status", "panel"] {
                for ext in ["svg", "png"] {
                    candidates.push(base.join(format!("hicolor/{size}/{cat}/{name}.{ext}")));
                }
            }
        }
        if let Some(icon) = candidates.iter().filter(|p| p.is_file()).find_map(|p| crate::icons::read_icon_file(p)) {
            return Some((icon.mime, icon.data));
        }
    }
    crate::icons::by_name(name).map(|i| (i.mime, i.data))
}

/// The biggest image of an SNI pixmap list `a(iiay)` (ARGB32, big-endian)
/// as PNG.
fn pixmap_png(v: &Variant) -> Option<(&'static str, Vec<u8>)> {
    let Variant::Array(list) = unwrap(v) else { return None };
    let mut best: Option<(u32, u32, &[Variant])> = None;
    for img in list.inner() {
        let Variant::Structure(st) = unwrap(img) else { continue };
        let f = st.fields();
        let (Some(Variant::I32(w)), Some(Variant::I32(h)), Some(Variant::Array(px))) = (f.first(), f.get(1), f.get(2)) else { continue };
        let (w, h) = (*w as u32, *h as u32);
        if w == 0 || h == 0 || px.inner().len() != (w * h * 4) as usize {
            continue;
        }
        if best.is_none_or(|b| w > b.0) {
            best = Some((w, h, px.inner()));
        }
    }
    let (w, h, px) = best?;
    let mut rgba = Vec::with_capacity(px.len());
    for p in px.as_chunks::<4>().0 {
        let b = |v: &Variant| if let Variant::U8(b) = v { *b } else { 0 };
        rgba.extend_from_slice(&[b(&p[1]), b(&p[2]), b(&p[3]), b(&p[0])]);
    }
    png_rgba(w, h, &rgba)
}

pub(crate) fn base64(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for c in data.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if c.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if c.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn markup_goes_and_everything_else_stays() {
        for (given, text) in [
            ("<b>Bold</b> and <i>italic</i>, <u>under</u>", "Bold and italic, under"),
            ("<a href=\"https://example.org/?a=1&amp;b=2\">a link</a>", "a link"),
            ("one<br/>two<BR>three", "one\ntwo\nthree"),
            ("<span foreground=\"red\">Pango</span>, <tt>x</tt>", "Pango, x"),
            ("<html><head/><body><font color=\"red\">Qt</font>, <strong>too</strong></body></html>", "Qt, too"),
            ("if a < b then c", "if a < b then c"),
            ("I <3 you", "I <3 you"),
            ("Vec<u8> and a <- b", "Vec<u8> and a <- b"),
            ("1 &lt; 2 &amp;&amp; x &#39;y&#x27; &quot;z&quot;", "1 < 2 && x 'y' \"z\""),
            ("&amp;lt; stays as written", "&lt; stays as written"),
            ("Tom & Jerry; AT&T", "Tom & Jerry; AT&T"),
            ("é <b>ü</b> & ö", "é ü & ö"),
            ("ends with <", "ends with <"),
            ("ends with <b", "ends with <b"),
            ("ends with &", "ends with &"),
        ] {
            assert_eq!(strip_markup(given), text);
        }
    }
}
