//! Media control: the session's media players (MPRIS, the D-Bus interface
//! of music and video players, browsers and most other apps that play
//! media) for the page.
//!
//! The page shows what's playing with play/pause/next buttons, and passes
//! it to the browser's Media Session, so the browser machine's own media
//! controls (hardware media keys, the lock screen, a phone's notification
//! shade) work the session's players.
//!
//! Players are watched on the session's private bus from a thread of their
//! own; the session loop gets JSON for the browser.

use std::collections::HashMap;
use std::sync::mpsc;
use std::time::Duration;

use serde_json::{Value as Json, json};
use smithay::reexports::calloop::channel::Sender as LoopSender;
use zbus::blocking::{Connection, connection};
use zbus::zvariant::{ObjectPath, OwnedValue, Value};

use crate::services::tray::{as_str, base64, unwrap, watch};

/// Players that don't answer a call within this are skipped.
const CALL_TIMEOUT: Duration = Duration::from_secs(2);
/// Players send bursts of changes: wait this long, then publish once.
const BURST: Duration = Duration::from_millis(30);

const PREFIX: &str = "org.mpris.MediaPlayer2.";
const PATH: &str = "/org/mpris/MediaPlayer2";
const ROOT: &str = "org.mpris.MediaPlayer2";
const PLAYER: &str = "org.mpris.MediaPlayer2.Player";
const PROPS: &str = "org.freedesktop.DBus.Properties";
/// Cover art bigger than this isn't sent.
const MAX_ART: u64 = 1 << 20;

pub enum Cmd {
    Appeared { name: String, owner: String },
    Gone(String),
    /// A player (by unique bus name) changed.
    Changed(String),
    /// The browser (re)connected: send everything.
    Refresh,
    /// play_pause, play, pause, next, previous, stop, or seek (to
    /// `position` seconds).
    Action { player: String, action: String, position: Option<f64> },
}

pub struct Media {
    tx: mpsc::Sender<Cmd>,
}

impl Media {
    pub fn start(address: &str, out: LoopSender<Json>) -> Option<Media> {
        let conn = connection::Builder::address(address)
            .map(|b| b.method_timeout(CALL_TIMEOUT))
            .and_then(|b| b.build());
        let conn = match conn {
            Ok(c) => c,
            Err(e) => {
                tracing::warn!("media control unavailable: {e}");
                return None;
            }
        };
        let (tx, rx) = mpsc::channel();
        watch(&conn, &format!("type='signal',sender='org.freedesktop.DBus',member='NameOwnerChanged',arg0namespace='{ROOT}'"), tx.clone(), |msg| {
            let (name, _old, new): (String, String, String) = msg.body().deserialize().ok()?;
            if !name.starts_with(PREFIX) {
                return None;
            }
            Some(if new.is_empty() { Cmd::Gone(name) } else { Cmd::Appeared { name, owner: new } })
        });
        watch(&conn, &format!("type='signal',interface='{PROPS}',member='PropertiesChanged',path='{PATH}'"), tx.clone(), |msg| {
            Some(Cmd::Changed(msg.header().sender()?.to_string()))
        });
        watch(&conn, &format!("type='signal',interface='{PLAYER}',member='Seeked',path='{PATH}'"), tx.clone(), |msg| {
            Some(Cmd::Changed(msg.header().sender()?.to_string()))
        });
        std::thread::Builder::new()
            .name("media".into())
            .spawn(move || Host { conn, out, players: Vec::new(), next: 0 }.run(rx))
            .ok()?;
        Some(Media { tx })
    }

    pub fn send(&self, cmd: Cmd) {
        let _ = self.tx.send(cmd);
    }
}

struct Player {
    /// Well-known name (org.mpris.MediaPlayer2.…).
    name: String,
    owner: String,
    identity: String,
    desktop: String,
    /// The player's state for the browser (without art).
    json: Json,
    art_url: String,
    art: Option<String>,
    /// When it last started playing (higher: more recent).
    recent: u64,
}

struct Host {
    conn: Connection,
    out: LoopSender<Json>,
    players: Vec<Player>,
    next: u64,
}

impl Host {
    fn run(mut self, rx: mpsc::Receiver<Cmd>) {
        if let Ok(r) = self.conn.call_method(Some("org.freedesktop.DBus"), "/org/freedesktop/DBus", Some("org.freedesktop.DBus"), "ListNames", &()) {
            let names: Vec<String> = r.body().deserialize().unwrap_or_default();
            for name in names.into_iter().filter(|n| n.starts_with(PREFIX)) {
                if let Some(owner) = self.owner_of(&name) {
                    self.add(name, owner);
                }
            }
        }
        while let Ok(first) = rx.recv() {
            // Players send bursts of changes: take them all, then publish once.
            let mut cmds = vec![first];
            std::thread::sleep(BURST);
            cmds.extend(rx.try_iter());
            let mut dirty = false;
            let mut changed: Vec<String> = Vec::new();
            for cmd in cmds {
                match cmd {
                    Cmd::Appeared { name, owner } => {
                        self.players.retain(|p| p.name != name);
                        self.add(name, owner);
                        dirty = true;
                    }
                    Cmd::Gone(name) => {
                        let before = self.players.len();
                        self.players.retain(|p| p.name != name);
                        dirty |= self.players.len() != before;
                    }
                    Cmd::Changed(owner) => {
                        if !changed.contains(&owner) {
                            changed.push(owner);
                        }
                    }
                    Cmd::Refresh => dirty = true,
                    Cmd::Action { player, action, position } => self.action(&player, &action, position),
                }
            }
            for owner in changed {
                for i in 0..self.players.len() {
                    if self.players[i].owner == owner {
                        self.refetch(i);
                        dirty = true;
                    }
                }
            }
            if dirty {
                self.publish();
            }
        }
    }

    fn owner_of(&self, name: &str) -> Option<String> {
        let r = self.conn.call_method(Some("org.freedesktop.DBus"), "/org/freedesktop/DBus", Some("org.freedesktop.DBus"), "GetNameOwner", &(name,)).ok()?;
        r.body().deserialize::<String>().ok()
    }

    fn get_all(&self, bus: &str, iface: &str) -> HashMap<String, OwnedValue> {
        self.conn
            .call_method(Some(bus), PATH, Some(PROPS), "GetAll", &(iface,))
            .and_then(|r| r.body().deserialize())
            .unwrap_or_default()
    }

    fn add(&mut self, name: String, owner: String) {
        let root = self.get_all(&name, ROOT);
        let s = |k: &str| root.get(k).and_then(|v| as_str(v)).unwrap_or_default();
        let mut identity = s("Identity");
        if identity.is_empty() {
            // org.mpris.MediaPlayer2.vlc.instance123 → vlc
            identity = name[PREFIX.len()..].split('.').next().unwrap_or("").to_string();
        }
        tracing::info!("media player {name} ({identity})");
        self.players.push(Player { name, owner, identity, desktop: s("DesktopEntry"), json: Json::Null, art_url: String::new(), art: None, recent: 0 });
        let i = self.players.len() - 1;
        self.refetch(i);
    }

    fn refetch(&mut self, i: usize) {
        let props = self.get_all(&self.players[i].name.clone(), PLAYER);
        let get = |k: &str| props.get(k).map(|v| unwrap(v));
        let s = |k: &str| get(k).and_then(as_str).unwrap_or_default();
        let b = |k: &str| matches!(get(k), Some(Value::Bool(true)));
        let md: HashMap<String, OwnedValue> = props
            .get("Metadata")
            .and_then(|v| v.try_clone().ok())
            .and_then(|v| HashMap::<String, OwnedValue>::try_from(v).ok())
            .unwrap_or_default();
        let ms = |k: &str| md.get(k).and_then(|v| as_str(v)).unwrap_or_default();
        let strings = |k: &str| -> Vec<String> {
            match md.get(k).map(|v| unwrap(v)) {
                Some(Value::Array(a)) => a.iter().filter_map(as_str).collect(),
                Some(v) => as_str(v).into_iter().collect(),
                None => Vec::new(),
            }
        };
        let num = |v: Option<&Value>| -> Option<f64> {
            match v.map(unwrap)? {
                Value::I64(n) => Some(*n as f64),
                Value::U64(n) => Some(*n as f64),
                Value::I32(n) => Some(*n as f64),
                Value::U32(n) => Some(*n as f64),
                Value::F64(n) => Some(*n),
                _ => None,
            }
        };
        let status = s("PlaybackStatus");
        let length = num(md.get("mpris:length").map(|v| &**v)).filter(|l| *l > 0.0).map(|l| l / 1e6);
        let position = num(get("Position")).map(|p| p / 1e6);
        let art_url = ms("mpris:artUrl");
        let p = &mut self.players[i];
        if status == "Playing" && p.json["status"] != "Playing" {
            self.next += 1;
            p.recent = self.next;
        }
        if art_url != p.art_url {
            p.art = art(&art_url);
            p.art_url = art_url;
        }
        let mut title = ms("xesam:title");
        if title.is_empty() {
            // A file name, for players that don't say more.
            title = ms("xesam:url").rsplit('/').next().map(percent_decode).unwrap_or_default();
        }
        p.json = json!({
            "id": p.name, "app": p.identity, "desktop": p.desktop, "status": status,
            "title": title, "artist": strings("xesam:artist").join(", "), "album": ms("xesam:album"),
            "track": ms("mpris:trackid"), "length": length, "position": position, "rate": num(get("Rate")).unwrap_or(1.0),
            "can_play": b("CanPlay"), "can_pause": b("CanPause"), "can_next": b("CanGoNext"), "can_prev": b("CanGoPrevious"),
            "can_seek": b("CanSeek") && length.is_some(),
        });
    }

    fn publish(&self) {
        let mut list: Vec<&Player> = self.players.iter().collect();
        // Playing first, then the one that played last.
        list.sort_by_key(|p| (p.json["status"] != "Playing", std::cmp::Reverse(p.recent)));
        let players: Vec<Json> = list
            .into_iter()
            .map(|p| {
                let mut j = p.json.clone();
                j["art"] = p.art.clone().map_or(Json::Null, Json::String);
                j
            })
            .collect();
        let _ = self.out.send(json!({"t": "media", "players": players}));
    }

    fn action(&self, player: &str, action: &str, position: Option<f64>) {
        let Some(p) = self.players.iter().find(|p| p.name == player) else { return };
        let method = match action {
            "play_pause" => "PlayPause",
            "play" => "Play",
            "pause" => "Pause",
            "next" => "Next",
            "previous" => "Previous",
            "stop" => "Stop",
            "seek" => "SetPosition",
            _ => return,
        };
        let (bus, conn) = (p.name.clone(), self.conn.clone());
        let track = p.json["track"].as_str().unwrap_or("").to_string();
        // Off this thread: a busy player mustn't hold up the others.
        std::thread::spawn(move || {
            let r = if method == "SetPosition" {
                let Some(pos) = position else { return };
                let Ok(track) = ObjectPath::try_from(track.as_str()) else { return };
                conn.call_method(Some(bus.as_str()), PATH, Some(PLAYER), method, &(track, (pos * 1e6) as i64))
            } else {
                conn.call_method(Some(bus.as_str()), PATH, Some(PLAYER), method, &())
            };
            if let Err(e) = r {
                tracing::debug!("media {method} on {bus}: {e}");
            }
        });
    }
}

/// Cover art for the page: local files as data: URLs, web URLs as they are.
fn art(url: &str) -> Option<String> {
    if url.starts_with("https://") || url.starts_with("http://") || url.starts_with("data:") {
        return Some(url.to_string());
    }
    let path = percent_decode(url.strip_prefix("file://")?);
    let meta = std::fs::metadata(&path).ok()?;
    if !meta.is_file() || meta.len() > MAX_ART {
        return None;
    }
    let data = std::fs::read(&path).ok()?;
    let mime = match data.as_slice() {
        [0x89, b'P', b'N', b'G', ..] => "image/png",
        [0xff, 0xd8, ..] => "image/jpeg",
        [b'G', b'I', b'F', ..] => "image/gif",
        d if d.len() > 12 && &d[..4] == b"RIFF" && &d[8..12] == b"WEBP" => "image/webp",
        _ => return None,
    };
    Some(format!("data:{mime};base64,{}", base64(&data)))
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
