//! Who may use WebDE. Every browser logs in once and then carries a cookie
//! (a random secret; only its hash is kept, in `devices.json` next to
//! config.toml, mode 0600).
//!
//! A browser logs in with a one-time link: `/login?t=<token>`. Links are
//! made by `webde --login-link` on the machine, by the kiosk's start script
//! (`webde --kiosk-token`), or on a logged-in device (Settings → Devices & sign-in →
//! Add a device). A link works once, for 10 minutes. A link for another
//! device has a pairing code as its secret, short enough to type on the
//! login page (`K7QM-4XPA-9TZC`) when opening the link there is harder
//! than reading the code. The link itself is a
//! file in the runtime directory (only its hash in the name), so the
//! command needs no connection to the server, and other users of the
//! machine, who can't read that directory, can't make one.
//!
//! Local logins (the terminal's link, the kiosk) only count on local
//! requests: from loopback, to a loopback name, with no proxy headers. A
//! cookie or link copied elsewhere, or anything that came through a proxy
//! or tunnel, needs a device login instead.
//!
//! A paired device locks (see password.rs): unused for its lock time (the
//! kiosk: without input), the kiosk at each start, or when the password
//! changed since it last unlocked. A locked device stays paired; the
//! password unlocks it. Logins through a login service don't lock (it
//! renews them itself).

use std::collections::HashMap;
use std::io::Write;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::server::parse::cookie;

/// How long a login link works.
pub const LINK_TTL: Duration = Duration::from_secs(600);
/// How long a browser stays logged in without being used.
const COOKIE_DAYS: u64 = 365;
/// Failed logins allowed per `FAILURE_WINDOW` (all together; a link can't
/// be guessed, this only keeps the log quiet).
const MAX_FAILURES: u32 = 30;
const FAILURE_WINDOW: Duration = Duration::from_secs(60);
/// Wrong passwords before a device is unpaired (not the kiosk: it waits).
pub const MAX_UNLOCK_FAILURES: u32 = 5;
/// The shortest and longest lock time a device can have (seconds).
pub const MIN_LOCK: u64 = 300;
pub const MAX_LOCK: u64 = 90 * 86400;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    #[default]
    /// A browser on this machine (a link from the terminal).
    Local,
    /// The kiosk (this machine's own screen). One at a time.
    Kiosk,
    /// Another device.
    Device,
    /// Logged in through a paired login service (WebDE-auth): a ticket.
    Ticket,
}

impl Kind {
    /// Valid only on local requests.
    fn local_only(self) -> bool {
        matches!(self, Kind::Local | Kind::Kiosk)
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Device {
    pub id: String,
    pub name: String,
    pub kind: Kind,
    /// SHA-256 of the cookie, hex.
    hash: String,
    pub created: u64,
    pub last_seen: u64,
    /// The browser it logged in with (User-Agent, shortened).
    #[serde(default)]
    pub browser: String,
    /// When the login ends by itself (0: when unused for a year). Logins
    /// through a login service are renewed there.
    #[serde(default)]
    pub expires: u64,
    /// Ticket logins: the login service (its key id), its id for the
    /// device, the person and how they logged in.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub service: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub ext: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub user: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub method: String,
    /// Its own lock time (seconds; 0: the default for its kind).
    #[serde(default)]
    pub lock_after: u64,
    /// When it was last used (the kiosk: last input).
    #[serde(default)]
    pub active: u64,
    /// The password's epoch when it last unlocked (see password.rs).
    #[serde(default)]
    pub epoch: u64,
    /// Locked until the password is entered (the kiosk at start).
    #[serde(default)]
    pub locked: bool,
    /// Wrong passwords in a row, and when the last one was.
    #[serde(default)]
    pub failures: u32,
    #[serde(default)]
    pub failed_at: u64,
    /// The address it logged in at (`https://host:port`), for the hand-off.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub origin: String,
}

/// What the password allows now (from the config and password.rs).
#[derive(Clone, Copy, Debug)]
pub struct Lock {
    pub epoch: u64,
    pub has_password: bool,
    /// Default lock times (seconds).
    pub device_secs: u64,
    pub kiosk_secs: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Ok,
    /// Needs the password.
    Locked,
    /// No password yet: it has to be set first.
    Setup,
}

impl Device {
    /// Its lock time (seconds).
    pub fn lock_secs(&self, lock: &Lock) -> u64 {
        match (self.lock_after, self.kind) {
            (0, Kind::Kiosk) => lock.kiosk_secs,
            (0, _) => lock.device_secs,
            (s, _) => s,
        }
    }

    pub fn state(&self, lock: &Lock, now: u64) -> State {
        if self.kind == Kind::Ticket {
            return State::Ok;
        }
        if !lock.has_password {
            return State::Setup;
        }
        let active = self.active.max(self.created);
        if self.locked || self.epoch != lock.epoch || now > active + self.lock_secs(lock) {
            return State::Locked;
        }
        State::Ok
    }

    /// When the kiosk may try another password (it isn't unpaired after
    /// wrong ones; it waits longer and longer).
    pub fn retry_at(&self) -> u64 {
        if self.kind != Kind::Kiosk || self.failures < 3 {
            return 0;
        }
        self.failed_at + (1u64 << (self.failures - 3).min(8)).min(300)
    }
}

#[derive(Serialize, Deserialize)]
struct Link {
    name: String,
    kind: Kind,
    expires: u64,
    #[serde(default)]
    lock_after: u64,
}

pub struct Access {
    path: PathBuf,
    links: PathBuf,
    devices: Mutex<Vec<Device>>,
    /// Last saved `last_seen` per device (saved at most every few minutes).
    saved_seen: Mutex<HashMap<String, u64>>,
    failures: Mutex<(Instant, u32)>,
    /// The cookie's name (the port in it: cookies don't tell ports apart,
    /// and two WebDEs on one machine are separate logins). Over HTTPS it
    /// has the `__Host-` prefix (see `cookie_name`).
    pub cookie: String,
}

pub fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

pub fn random_hex(bytes: usize) -> String {
    use ring::rand::SecureRandom;
    let mut b = vec![0u8; bytes];
    ring::rand::SystemRandom::new().fill(&mut b).expect("no system randomness");
    hex(&b)
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

pub fn sha256(s: &str) -> String {
    hex(ring::digest::digest(&ring::digest::SHA256, s.as_bytes()).as_ref())
}

/// A secret is 64 hex digits; anything else is refused before hashing
/// (and can't name a file outside the links folder).
fn well_formed(token: &str) -> bool {
    token.len() == 64 && token.bytes().all(|b| b.is_ascii_hexdigit())
}

/// A pairing code's characters: no 0/O, 1/I/L, which are read for one
/// another.
const CODE_ALPHABET: &[u8] = b"23456789ABCDEFGHJKMNPQRSTUVWXYZ";
/// Its length: 31^12, about 2^59 codes. Guessing is held to
/// `MAX_FAILURES` a minute, about 300 tries in a code's 10 minutes.
const CODE_LEN: usize = 12;

fn new_code() -> String {
    use ring::rand::SecureRandom;
    let rng = ring::rand::SystemRandom::new();
    let mut code = String::new();
    while code.len() < CODE_LEN {
        let mut b = [0u8; 1];
        rng.fill(&mut b).expect("no system randomness");
        // Only bytes that map evenly onto the alphabet.
        let n = CODE_ALPHABET.len();
        if (b[0] as usize) < 256 / n * n {
            code.push(CODE_ALPHABET[b[0] as usize % n] as char);
        }
    }
    code
}

/// A pairing code as it's shown: `K7QM-4XPA-9TZC`.
pub fn show_code(code: &str) -> String {
    code.as_bytes().chunks(4).map(|c| String::from_utf8_lossy(c).into_owned()).collect::<Vec<_>>().join("-")
}

/// A link's secret as given (a pairing code typed in any case, with
/// dashes or spaces), as it's kept; `None` if it can't be one.
fn normalize(token: &str) -> Option<String> {
    if well_formed(token) {
        return Some(token.to_string());
    }
    let code: String = token.chars().filter(|c| !matches!(c, '-' | ' ')).map(|c| c.to_ascii_uppercase()).collect();
    (code.len() == CODE_LEN && code.bytes().all(|b| CODE_ALPHABET.contains(&b))).then_some(code)
}

/// Write `data` to `path` readable by us only, atomically.
pub fn write_private(path: &Path, data: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("tmp");
    let mut f = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&tmp)?;
    f.write_all(data)?;
    f.sync_all()?;
    std::fs::rename(&tmp, path)
}

pub fn links_dir(runtime_dir: &Path) -> PathBuf {
    runtime_dir.join("links")
}

/// Make a one-time login link's secret (see the module docs).
pub fn new_link(runtime_dir: &Path, name: &str, kind: Kind) -> std::io::Result<String> {
    new_link_with(runtime_dir, name, kind, 0)
}

/// The same, for a device that gets its own lock time.
pub fn new_link_with(runtime_dir: &Path, name: &str, kind: Kind, lock_after: u64) -> std::io::Result<String> {
    let dir = links_dir(runtime_dir);
    std::fs::create_dir_all(&dir)?;
    std::fs::set_permissions(&dir, std::os::unix::fs::PermissionsExt::from_mode(0o700))?;
    // Expired links nobody used.
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for e in entries.flatten() {
            let old = std::fs::read(e.path()).ok().and_then(|b| serde_json::from_slice::<Link>(&b).ok());
            if old.is_none_or(|l| l.expires < now()) {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }
    // Another device's: a code that can be typed. The machine's own: long.
    let token = if kind == Kind::Device { new_code() } else { random_hex(32) };
    let link = Link { name: clean_name(name), kind, expires: now() + LINK_TTL.as_secs(), lock_after };
    write_private(&dir.join(format!("{}.json", sha256(&token))), &serde_json::to_vec(&link)?)?;
    Ok(token)
}

fn clean_name(name: &str) -> String {
    let n: String = name.chars().filter(|c| !c.is_control()).take(60).collect();
    let n = n.trim();
    if n.is_empty() { "Browser".into() } else { n.into() }
}

/// "Firefox on Linux" from a User-Agent.
pub fn browser_name(ua: &str) -> String {
    let browser = [("Edg/", "Edge"), ("OPR/", "Opera"), ("Firefox/", "Firefox"), ("Chrome/", "Chrome"), ("Chromium/", "Chromium"), ("Safari/", "Safari")]
        .iter()
        .find(|(k, _)| ua.contains(k))
        .map_or("A browser", |(_, v)| v);
    let os = [("iPhone", "iPhone"), ("iPad", "iPad"), ("Android", "Android"), ("Mac OS X", "macOS"), ("Windows", "Windows"), ("CrOS", "ChromeOS"), ("Linux", "Linux")]
        .iter()
        .find(|(k, _)| ua.contains(k))
        .map(|(_, v)| *v);
    match os {
        Some(os) => format!("{browser} on {os}"),
        None => browser.into(),
    }
}

impl Access {
    pub fn open(config_dir: &Path, runtime_dir: &Path, port: u16) -> Access {
        let path = config_dir.join("devices.json");
        let devices: Vec<Device> = match std::fs::read(&path) {
            Ok(b) => serde_json::from_slice(&b).unwrap_or_else(|e| {
                tracing::error!("{}: {e}; every browser has to log in again", path.display());
                Vec::new()
            }),
            Err(_) => Vec::new(),
        };
        let saved_seen = devices.iter().map(|d| (d.id.clone(), d.last_seen)).collect();
        Access {
            path,
            links: links_dir(runtime_dir),
            devices: Mutex::new(devices),
            saved_seen: Mutex::new(saved_seen),
            failures: Mutex::new((Instant::now(), 0)),
            cookie: format!("webde_{port}"),
        }
    }

    fn save(&self, devices: &[Device]) {
        let data = serde_json::to_vec_pretty(devices).unwrap_or_default();
        if let Err(e) = write_private(&self.path, &data) {
            tracing::error!("can't save {}: {e}", self.path.display());
        }
    }

    /// Count a failed login; false once there have been too many this minute.
    fn failed(&self) -> bool {
        let mut f = self.failures.lock().unwrap();
        if f.0.elapsed() > FAILURE_WINDOW {
            *f = (Instant::now(), 0);
        }
        f.1 += 1;
        if f.1 == MAX_FAILURES + 1 {
            tracing::warn!("many failed logins this minute; refusing more for now");
        }
        f.1 <= MAX_FAILURES
    }

    fn too_many_failures(&self) -> bool {
        let f = self.failures.lock().unwrap();
        f.0.elapsed() <= FAILURE_WINDOW && f.1 > MAX_FAILURES
    }

    /// Use a login link. Returns the new cookie's value and the device.
    /// `epoch`: the password's (a new device starts unlocked, except the
    /// kiosk). `lock_after`: its own lock time, if any (the hand-off).
    pub fn redeem(&self, token: &str, local: bool, device_links: bool, user_agent: &str, epoch: u64) -> Result<(String, Device), &'static str> {
        if self.too_many_failures() {
            return Err("Too many failed logins. Try again in a minute.");
        }
        let fail = |msg| {
            self.failed();
            Err(msg)
        };
        let Some(token) = normalize(token) else { return fail("This login link or code is not valid.") };
        let file = self.links.join(format!("{}.json", sha256(&token)));
        // Read and remove at once: a link works once, even if two
        // requests race.
        let claimed = file.with_extension("claimed");
        if std::fs::rename(&file, &claimed).is_err() {
            return fail("This login link or code is not valid, or was used already.");
        }
        let link = std::fs::read(&claimed).ok().and_then(|b| serde_json::from_slice::<Link>(&b).ok());
        let _ = std::fs::remove_file(&claimed);
        let Some(link) = link else { return fail("This login link is not valid.") };
        if link.expires < now() {
            return fail("This login link or code has expired. Make a new one.");
        }
        if link.kind.local_only() && !local {
            tracing::warn!("a local login link was used from another device or through a proxy; refused");
            return fail("This link only works on the machine WebDE runs on. Use “Add a device” for other devices.");
        }
        if link.kind == Kind::Device && !local && !device_links {
            return fail("Login links for other devices are turned off here. Log in through the login service instead.");
        }
        let cookie = random_hex(32);
        let browser = browser_name(user_agent);
        let name = if link.kind == Kind::Device { link.name } else { browser.clone() };
        let t = now();
        let device = Device {
            id: random_hex(6),
            name,
            kind: link.kind,
            hash: sha256(&cookie),
            created: t,
            last_seen: t,
            active: t,
            browser,
            epoch,
            locked: link.kind == Kind::Kiosk,
            lock_after: link.lock_after,
            ..Default::default()
        };
        let mut devices = self.devices.lock().unwrap();
        if link.kind == Kind::Kiosk {
            devices.retain(|d| d.kind != Kind::Kiosk);
        }
        devices.push(device.clone());
        self.save(&devices);
        tracing::info!("logged in: {} ({:?}, {})", device.name, device.kind, device.browser);
        Ok((cookie, device))
    }

    /// The device a request's cookie belongs to, and whether it's locked.
    /// Using an unlocked device keeps it unlocked (not the kiosk: input
    /// does, see `touch`).
    pub fn check(&self, cookie_header: Option<&str>, local: bool, lock: &Lock) -> Option<(Device, State)> {
        let header = cookie_header?;
        // The older name, without the prefix, is still accepted: browsers
        // that logged in over HTTPS before it existed stay logged in.
        let value = cookie(header, &self.cookie_name(true)).or_else(|| cookie(header, &self.cookie))?;
        if !well_formed(value) {
            return None;
        }
        let hash = sha256(value);
        let mut devices = self.devices.lock().unwrap();
        let d = devices.iter_mut().find(|d| d.hash == hash)?;
        if d.kind.local_only() && !local {
            return None;
        }
        let t = now();
        if t > d.last_seen + COOKIE_DAYS * 86400 || (d.expires != 0 && t > d.expires) {
            return None;
        }
        let state = d.state(lock, t);
        d.last_seen = t;
        if state == State::Ok && d.kind != Kind::Kiosk {
            d.active = t;
        }
        let d = d.clone();
        // Keep last_seen on disk, but don't write on every request.
        let mut saved = self.saved_seen.lock().unwrap();
        if saved.get(&d.id).is_none_or(|s| t > s + 300) {
            saved.insert(d.id.clone(), t);
            self.save(&devices);
        }
        Some((d, state))
    }

    /// Change one device, saving at once.
    fn update(&self, id: &str, f: impl FnOnce(&mut Device)) -> bool {
        let mut devices = self.devices.lock().unwrap();
        let Some(d) = devices.iter_mut().find(|d| d.id == id) else { return false };
        f(d);
        self.save(&devices);
        true
    }

    /// The device is in use (the kiosk: input; others: an open session).
    /// Only an unlocked one: a locked one stays locked.
    pub fn touch(&self, id: &str, lock: &Lock) {
        let t = now();
        let mut devices = self.devices.lock().unwrap();
        let Some(d) = devices.iter_mut().find(|d| d.id == id) else { return };
        if d.state(lock, t) != State::Ok {
            return;
        }
        d.active = t;
        d.last_seen = t;
        let mut saved = self.saved_seen.lock().unwrap();
        if saved.get(id).is_none_or(|s| t > s + 300) {
            saved.insert(id.to_string(), t);
            self.save(&devices);
        }
    }

    /// The right password was entered on it.
    pub fn unlock(&self, id: &str, epoch: u64) -> bool {
        self.update(id, |d| {
            d.locked = false;
            d.epoch = epoch;
            d.active = now();
            d.failures = 0;
        })
    }

    /// A wrong password was entered on it. Returns how many in a row.
    pub fn unlock_failed(&self, id: &str) -> u32 {
        let mut n = 0;
        self.update(id, |d| {
            d.failures += 1;
            d.failed_at = now();
            n = d.failures;
        });
        n
    }

    pub fn set_lock_after(&self, id: &str, secs: u64) -> bool {
        self.update(id, |d| d.lock_after = secs.clamp(MIN_LOCK, MAX_LOCK))
    }

    pub fn set_origin(&self, id: &str, origin: &str) {
        self.update(id, |d| d.origin = origin.chars().take(300).collect());
    }

    /// Addresses devices logged in at (for the hand-off).
    pub fn origins(&self) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        for d in self.devices.lock().unwrap().iter() {
            if !d.origin.is_empty() && !out.contains(&d.origin) {
                out.push(d.origin.clone());
            }
        }
        out
    }

    pub fn get(&self, id: &str) -> Option<Device> {
        self.devices.lock().unwrap().iter().find(|d| d.id == id).cloned()
    }

    /// Log a browser in with a checked ticket from login service `service`
    /// (see trust.rs). The same device logging in again replaces its
    /// earlier login.
    pub fn login_ticket(&self, msg: &webde_ticket::Message, service: &str, hours: u32, user_agent: &str) -> (String, Device) {
        let cookie = random_hex(32);
        let browser = browser_name(user_agent);
        let name = if msg.name.is_empty() { format!("{} ({})", browser, msg.sub) } else { clean_name(&msg.name) };
        let t = now();
        let device = Device {
            id: random_hex(6),
            name,
            kind: Kind::Ticket,
            hash: sha256(&cookie),
            created: t,
            last_seen: t,
            browser,
            expires: t + hours as u64 * 3600,
            service: service.into(),
            ext: msg.dev.clone(),
            user: clean_name(&msg.sub),
            method: clean_name(&msg.method),
            active: t,
            ..Default::default()
        };
        let mut devices = self.devices.lock().unwrap();
        devices.retain(|d| !(d.kind == Kind::Ticket && d.service == service && d.ext == msg.dev));
        devices.push(device.clone());
        self.save(&devices);
        tracing::info!("logged in through a login service: {} as {} ({})", device.name, device.user, device.method);
        (cookie, device)
    }

    /// Log out what a login service logged in: one of its devices (`ext`),
    /// or all of them. Returns the ids removed.
    pub fn remove_from_service(&self, service: &str, ext: Option<&str>) -> Vec<String> {
        let mut devices = self.devices.lock().unwrap();
        let gone: Vec<String> = devices
            .iter()
            .filter(|d| d.kind == Kind::Ticket && d.service == service && ext.is_none_or(|e| d.ext == e))
            .map(|d| d.id.clone())
            .collect();
        if !gone.is_empty() {
            devices.retain(|d| !gone.contains(&d.id));
            self.save(&devices);
        }
        gone
    }

    pub fn list(&self) -> Vec<Device> {
        self.devices.lock().unwrap().clone()
    }

    /// Log a device out. True if it existed.
    pub fn remove(&self, id: &str) -> bool {
        let mut devices = self.devices.lock().unwrap();
        let before = devices.len();
        devices.retain(|d| d.id != id);
        if devices.len() == before {
            return false;
        }
        self.save(&devices);
        tracing::info!("device {id} logged out");
        true
    }

    pub fn rename(&self, id: &str, name: &str) -> bool {
        let mut devices = self.devices.lock().unwrap();
        let Some(d) = devices.iter_mut().find(|d| d.id == id) else { return false };
        d.name = clean_name(name);
        self.save(&devices);
        true
    }

    /// The cookie's name. Over HTTPS: `__Host-`, which browsers only take
    /// with Secure and Path=/ and no Domain, from HTTPS, so nothing on
    /// another port or a sibling name over plain HTTP can set or replace it.
    pub fn cookie_name(&self, secure: bool) -> String {
        if secure { format!("__Host-{}", self.cookie) } else { self.cookie.clone() }
    }

    /// The Set-Cookie header for a new login.
    pub fn set_cookie(&self, value: &str, secure: bool) -> String {
        format!(
            "{}={value}; Path=/; HttpOnly; SameSite=Strict; Max-Age={}{}",
            self.cookie_name(secure),
            COOKIE_DAYS * 86400,
            if secure { "; Secure" } else { "" }
        )
    }

    /// The Set-Cookie headers that log this browser out (both names).
    pub fn clear_cookies(&self) -> [String; 2] {
        [
            format!("{}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0", self.cookie),
            format!("{}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0", self.cookie_name(true)),
        ]
    }
}

/// A QR code of `text`, as SVG.
pub fn qr_svg(text: &str) -> Option<String> {
    let code = qrcode::QrCode::new(text.as_bytes()).ok()?;
    Some(code.render::<qrcode::render::svg::Color>().min_dimensions(200, 200).quiet_zone(true).build())
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOCK: Lock = Lock { epoch: 1, has_password: true, device_secs: 86400, kiosk_secs: 600 };

    #[test]
    fn a_device_link_is_a_code_that_can_be_typed() {
        let d = temp("code");
        let a = Access::open(&d, &d, 4);
        let t = new_link(&d, "Phone", Kind::Device).unwrap();
        assert!(t.len() == CODE_LEN && t.bytes().all(|b| CODE_ALPHABET.contains(&b)));
        let typed = show_code(&t).to_lowercase().replace('-', " - ");
        assert!(a.redeem(&typed, false, true, "", 1).is_ok(), "any case, dashes and spaces");
        assert!(a.redeem(&t, false, true, "", 1).is_err(), "once");
        assert!(a.redeem("K7QM-4XPA-9TZ0", false, true, "", 1).is_err(), "not a code: 0 isn't in it");
        assert!(well_formed(&new_link(&d, "", Kind::Local).unwrap()), "the machine's own links stay long");
    }

    #[test]
    fn locking() {
        let d = temp("lock");
        let a = Access::open(&d, &d, 4);
        let t = new_link(&d, "Phone", Kind::Device).unwrap();
        let (cookie, dev) = a.redeem(&t, false, true, "", 1).unwrap();
        let header = format!("webde_4={cookie}");
        assert_eq!(a.check(Some(&header), false, &LOCK).unwrap().1, State::Ok);
        // No password yet: set one first.
        let none = Lock { has_password: false, ..LOCK };
        assert_eq!(a.check(Some(&header), false, &none).unwrap().1, State::Setup);
        // The password changed: locked until it's entered.
        let changed = Lock { epoch: 2, ..LOCK };
        assert_eq!(a.check(Some(&header), false, &changed).unwrap().1, State::Locked);
        a.touch(&dev.id, &changed);
        assert!(a.unlock(&dev.id, 2));
        assert_eq!(a.check(Some(&header), false, &changed).unwrap().1, State::Ok);
        // Unused too long: locked, and using it doesn't unlock it.
        let dev = a.get(&dev.id).unwrap();
        let later = dev.active + LOCK.device_secs + 1;
        assert_eq!(dev.state(&changed, later), State::Locked);
        assert!(a.set_lock_after(&dev.id, 10 * 86400));
        assert_eq!(a.get(&dev.id).unwrap().state(&changed, later), State::Ok);
        assert!(a.set_lock_after(&dev.id, 1));
        assert_eq!(a.get(&dev.id).unwrap().lock_after, MIN_LOCK);
        // The kiosk starts locked, and waits after wrong passwords.
        let t = new_link(&d, "", Kind::Kiosk).unwrap();
        let (_, k) = a.redeem(&t, true, true, "", 2).unwrap();
        assert_eq!(k.state(&changed, now()), State::Locked);
        for _ in 0..4 {
            a.unlock_failed(&k.id);
        }
        assert!(a.get(&k.id).unwrap().retry_at() > now());
        // Ticket logins don't lock.
        let tk = Device { kind: Kind::Ticket, ..Default::default() };
        assert_eq!(tk.state(&none, now()), State::Ok);
    }

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("webde-access-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn links_work_once() {
        let d = temp("once");
        let a = Access::open(&d, &d, 1);
        let t = new_link(&d, "Phone", Kind::Device).unwrap();
        let (cookie, dev) = a.redeem(&t, false, true, "Mozilla/5.0 (iPhone) Safari/1", 1).unwrap();
        assert_eq!(dev.name, "Phone");
        assert!(a.redeem(&t, false, true, "", 1).is_err());
        let header = format!("other=1; webde_1={cookie}");
        assert_eq!(a.check(Some(&header), false, &LOCK).unwrap().0.id, dev.id);
        assert!(a.check(Some("webde_1=00"), false, &LOCK).is_none());
        // Survives a restart.
        let b = Access::open(&d, &d, 1);
        assert!(b.check(Some(&header), false, &LOCK).is_some());
        assert!(b.remove(&dev.id));
        assert!(b.check(Some(&header), false, &LOCK).is_none());
    }

    #[test]
    fn local_logins_stay_local() {
        let d = temp("local");
        let a = Access::open(&d, &d, 2);
        let t = new_link(&d, "", Kind::Local).unwrap();
        assert!(a.redeem(&t, false, true, "", 1).is_err());
        let t = new_link(&d, "", Kind::Kiosk).unwrap();
        let (cookie, _) = a.redeem(&t, true, true, "", 1).unwrap();
        let header = format!("webde_2={cookie}");
        assert!(a.check(Some(&header), true, &LOCK).is_some());
        assert!(a.check(Some(&header), false, &LOCK).is_none());
        // A second kiosk login replaces the first.
        let t = new_link(&d, "", Kind::Kiosk).unwrap();
        a.redeem(&t, true, true, "", 1).unwrap();
        assert!(a.check(Some(&header), true, &LOCK).is_none());
    }

    #[test]
    fn bad_tokens() {
        let d = temp("bad");
        let a = Access::open(&d, &d, 3);
        assert!(a.redeem("../../etc/passwd", true, true, "", 1).is_err());
        assert!(a.redeem(&"0".repeat(64), true, true, "", 1).is_err());
        assert_eq!(browser_name("Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0"), "Firefox on Linux");
    }
}
