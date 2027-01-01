//! The WebDE password. It never logs a new browser in (that takes a
//! one-time link, see access.rs); it unlocks a paired one that locked:
//! unused for too long, the kiosk starting or left idle, or the password
//! changed since it last unlocked.
//!
//! Where it comes from, first match wins:
//! 1. the config: `password_file` (a file holding it), `password_hash` (an
//!    Argon2id hash), or `WEBDE_PASSWORD` (taken out of the environment at
//!    start, so sessions don't inherit it). Settings can't change these.
//! 2. `password.json` next to config.toml (mode 0600): an Argon2id hash,
//!    set by `webde --set-password`, the kiosk's setup screen or Settings.
//!
//! One that is set but can't be read (the file is missing, the hash isn't
//! one, password.json is damaged) is still a password: devices stay as they
//! are, locked ones can't be unlocked until it's repaired, and nobody is
//! asked to choose a first one.
//!
//! Each change bumps an epoch; a device unlocked under an older epoch is
//! locked. (Which ones those are is kept in devices.json too: after a start
//! with a damaged password.json the epoch isn't known.) A password in the config is fingerprinted, so changing it there
//! locks every device too.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;

use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use serde::{Deserialize, Serialize};

use crate::login::access::{now, write_private};
use crate::config::Config;

pub const MIN_LEN: usize = 8;
pub const MAX_LEN: usize = 1024;

/// `WEBDE_PASSWORD`, taken out of the environment at start.
static FROM_ENV: OnceLock<String> = OnceLock::new();

/// Take `WEBDE_PASSWORD` out of the environment. Call while still
/// single-threaded, before anything is started.
pub fn take_from_env() {
    if let Some(p) = std::env::var_os("WEBDE_PASSWORD") {
        // SAFETY: called at the start of main, single-threaded.
        unsafe { std::env::remove_var("WEBDE_PASSWORD") };
        let p = p.to_string_lossy().into_owned();
        if !p.is_empty() {
            let _ = FROM_ENV.set(p);
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    /// None yet: it has to be set up.
    None,
    /// password.json (can be changed in Settings).
    Stored,
    /// The config or environment.
    Config,
}

#[derive(Serialize, Deserialize, Default, Clone)]
struct Saved {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    hash: String,
    #[serde(default)]
    epoch: u64,
    /// What the config's password was last time (a hash of it); empty when
    /// the config has none.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    fingerprint: String,
    #[serde(default)]
    changed: u64,
    /// The file was damaged and written anew, so there may have been a hash:
    /// until a password is set, that isn't the same as having none.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    lost: bool,
}

enum Secret {
    Plain(String),
    Hash(String),
}

/// The config's password, if it sets one.
fn from_config(config: &Config) -> Result<Option<Secret>, String> {
    if let Some(f) = &config.password_file {
        let p = std::fs::read_to_string(f).map_err(|e| format!("password_file {}: {e}", f.display()))?;
        let p = p.trim_end_matches(['\n', '\r']).to_string();
        if p.is_empty() {
            return Err(format!("password_file {} is empty", f.display()));
        }
        return Ok(Some(Secret::Plain(p)));
    }
    if !config.password_hash.is_empty() {
        PasswordHash::new(&config.password_hash).map_err(|e| format!("password_hash isn't an Argon2 hash: {e}"))?;
        return Ok(Some(Secret::Hash(config.password_hash.clone())));
    }
    Ok(FROM_ENV.get().map(|p| Secret::Plain(p.clone())))
}

fn sha256(s: &str) -> String {
    ring::digest::digest(&ring::digest::SHA256, s.as_bytes()).as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

/// An Argon2id hash of `password` (PHC string).
pub fn hash(password: &str) -> String {
    use ring::rand::SecureRandom;
    let mut salt = [0u8; 16];
    ring::rand::SystemRandom::new().fill(&mut salt).expect("no system randomness");
    let salt = SaltString::encode_b64(&salt).expect("a 16-byte salt");
    argon2::Argon2::default().hash_password(password.as_bytes(), &salt).expect("argon2 with default settings").to_string()
}

fn verify_hash(password: &str, hash: &str) -> bool {
    PasswordHash::new(hash).is_ok_and(|h| argon2::Argon2::default().verify_password(password.as_bytes(), &h).is_ok())
}

/// Is `password` acceptable as a new one?
pub fn check_new(password: &str) -> Result<(), String> {
    let n = password.chars().count();
    if n < MIN_LEN {
        return Err(format!("The password must have at least {MIN_LEN} characters."));
    }
    if password.len() > MAX_LEN {
        return Err("The password is too long.".into());
    }
    Ok(())
}

/// password.json as last read.
#[derive(Default)]
struct Slot {
    saved: Saved,
    /// When the file was last changed.
    mtime: Option<SystemTime>,
    /// It's there, but can't be read.
    damaged: Option<String>,
}

impl Slot {
    /// Why the stored password can't be read, if it can't.
    fn problem(&self) -> Option<String> {
        self.damaged.clone().or_else(|| self.saved.lost.then(|| "password.json was damaged, and the password in it is lost: set a new one with webde --set-password".into()))
    }

    /// The epoch, unless the file was damaged before it was ever read.
    fn epoch(&self) -> Option<u64> {
        (self.damaged.is_none() || self.saved.epoch > 0).then_some(self.saved.epoch)
    }

    /// An epoch no device was unlocked under. (Of a damaged file the last
    /// one isn't known: the time is above any that was counted up to.)
    fn next_epoch(&self) -> u64 {
        let last = self.saved.epoch;
        1 + if self.damaged.is_some() { last.max(now()) } else { last }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Status {
    pub source: Source,
    /// None: not known (password.json is damaged).
    pub epoch: Option<u64>,
}

pub struct Password {
    path: PathBuf,
    saved: Mutex<Slot>,
    /// Why the password can't be read, as last logged.
    logged: Mutex<Option<String>>,
    /// Checks one at a time (Argon2 is slow on purpose).
    verifying: Mutex<()>,
}

impl Password {
    pub fn open(config_dir: &Path) -> Password {
        let p = Password { path: config_dir.join("password.json"), saved: Mutex::default(), logged: Mutex::default(), verifying: Mutex::new(()) };
        p.reload(&mut p.saved.lock().unwrap());
        p
    }

    /// Read password.json again if it changed (`webde --set-password`).
    fn reload(&self, slot: &mut Slot) {
        let mtime = std::fs::metadata(&self.path).and_then(|m| m.modified()).ok();
        if mtime.is_some() && mtime == slot.mtime && slot.damaged.is_none() {
            return;
        }
        let read = match std::fs::read(&self.path) {
            Ok(b) => serde_json::from_slice(&b).map_err(|e| e.to_string()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Saved::default()),
            Err(e) => Err(e.to_string()),
        };
        match read {
            Ok(saved) => *slot = Slot { saved, mtime, damaged: None },
            // (What was read before, its epoch above all, still counts.)
            Err(e) => slot.damaged = Some(format!("{}: {e}", self.path.display())),
        }
    }

    /// Write what `slot` holds to password.json.
    fn save(&self, slot: &mut Slot) -> Result<(), String> {
        let data = serde_json::to_vec_pretty(&slot.saved).map_err(|e| e.to_string())?;
        if let Some(e) = &slot.damaged {
            let aside = self.path.with_extension("json.damaged");
            // (A copy: without the file, and the new one not written, there
            // would be no password.)
            match std::fs::copy(&self.path, &aside) {
                Ok(_) => tracing::warn!("password.json is damaged ({e}): a new one is written, and {} is a copy", aside.display()),
                Err(no) => tracing::warn!("password.json is damaged ({e}): a new one is written, without a copy of it: {no}"),
            }
        }
        write_private(&self.path, &data).map_err(|e| format!("can't save {}: {e}", self.path.display()))?;
        slot.mtime = std::fs::metadata(&self.path).and_then(|m| m.modified()).ok();
        slot.damaged = None;
        Ok(())
    }

    /// Why the password can't be read, if it can't: no password is right
    /// then, and trying one isn't the user's mistake.
    pub fn problem(&self, config: &Config) -> Option<String> {
        match from_config(config) {
            Err(e) => Some(e),
            Ok(Some(_)) => None,
            Ok(None) => {
                let mut slot = self.saved.lock().unwrap();
                self.reload(&mut slot);
                slot.problem()
            }
        }
    }

    /// Log `problem`, once.
    fn log(&self, problem: Option<String>) {
        let mut logged = self.logged.lock().unwrap();
        if *logged != problem {
            if let Some(e) = &problem {
                tracing::error!("the WebDE password can't be read, so locked devices can't be unlocked: {e}");
            }
            *logged = problem;
        }
    }

    /// Where the password comes from now, and its epoch.
    pub fn status(&self, config: &Config) -> Status {
        let secret = match from_config(config) {
            Ok(s) => s,
            // Which one it is isn't known, but there is one. Its
            // fingerprint stays, so the same one readable again changes
            // nothing.
            Err(e) => {
                self.log(Some(e));
                let mut slot = self.saved.lock().unwrap();
                self.reload(&mut slot);
                return Status { source: Source::Config, epoch: slot.epoch() };
            }
        };
        let fingerprint = match &secret {
            Some(Secret::Plain(p)) => sha256(&format!("plain\0{p}")),
            Some(Secret::Hash(h)) => sha256(&format!("hash\0{h}")),
            None => String::new(),
        };
        let mut slot = self.saved.lock().unwrap();
        self.reload(&mut slot);
        self.log(if secret.is_none() { slot.problem() } else { None });
        // (Of a password.json damaged before it was read it isn't known
        // whether the config had a password, so without one now nothing has
        // changed.)
        if (secret.is_some() || slot.epoch().is_some()) && slot.saved.fingerprint != fingerprint {
            // The config's password appeared, changed or went: every device
            // unlocks again.
            slot.saved.fingerprint = fingerprint;
            slot.saved.epoch = slot.next_epoch();
            slot.saved.changed = now();
            slot.saved.lost |= slot.damaged.is_some() && slot.saved.hash.is_empty();
            if let Err(e) = self.save(&mut slot) {
                tracing::error!("{e}");
            }
            tracing::info!("the password in the config changed; every device has to unlock again");
        }
        let source = if secret.is_some() {
            Source::Config
        } else if slot.saved.hash.is_empty() && slot.problem().is_none() {
            Source::None
        } else {
            Source::Stored
        };
        Status { source, epoch: slot.epoch() }
    }

    /// Is it the password?
    pub fn verify(&self, config: &Config, password: &str) -> bool {
        if password.is_empty() || password.len() > MAX_LEN {
            return false;
        }
        let _one = self.verifying.lock().unwrap();
        match from_config(config) {
            Ok(Some(Secret::Plain(p))) => sha256(&p) == sha256(password),
            Ok(Some(Secret::Hash(h))) => verify_hash(password, &h),
            Err(_) => false,
            Ok(None) => {
                let stored = {
                    let mut slot = self.saved.lock().unwrap();
                    self.reload(&mut slot);
                    if slot.problem().is_some() {
                        return false;
                    }
                    slot.saved.hash.clone()
                };
                !stored.is_empty() && verify_hash(password, &stored)
            }
        }
    }

    /// Set a new password (not one from the config). Returns the new epoch.
    pub fn set(&self, password: &str) -> Result<u64, String> {
        check_new(password)?;
        let h = hash(password);
        let mut slot = self.saved.lock().unwrap();
        self.reload(&mut slot);
        let before = slot.saved.clone();
        slot.saved = Saved { hash: h, epoch: slot.next_epoch(), changed: now(), fingerprint: before.fingerprint.clone(), lost: false };
        if let Err(e) = self.save(&mut slot) {
            // The old one still counts: on disk, and so here.
            slot.saved = before;
            tracing::error!("the WebDE password wasn't changed: {e}");
            return Err(format!("The password wasn’t changed: {e}."));
        }
        tracing::info!("the WebDE password was changed; every other device has to unlock again");
        Ok(slot.saved.epoch)
    }
}

/// Read a password from the terminal without showing it (or a line from
/// stdin when it isn't a terminal).
pub fn prompt(label: &str) -> std::io::Result<String> {
    use std::io::{BufRead, IsTerminal, Write};
    let stdin = std::io::stdin();
    let tty = stdin.is_terminal();
    let fd = 0;
    let mut old: libc::termios = unsafe { std::mem::zeroed() };
    if tty {
        eprint!("{label}");
        std::io::stderr().flush()?;
        // SAFETY: plain termios calls on stdin.
        unsafe {
            libc::tcgetattr(fd, &mut old);
            let mut t = old;
            t.c_lflag &= !libc::ECHO;
            libc::tcsetattr(fd, libc::TCSANOW, &t);
        }
    }
    let mut line = String::new();
    let r = stdin.lock().read_line(&mut line);
    if tty {
        unsafe { libc::tcsetattr(fd, libc::TCSANOW, &old) };
        eprintln!();
    }
    r?;
    Ok(line.trim_end_matches(['\n', '\r']).to_string())
}

/// Ask for a new password (twice on a terminal).
pub fn prompt_new() -> Result<String, String> {
    use std::io::IsTerminal;
    let p = prompt("New WebDE password: ").map_err(|e| e.to_string())?;
    check_new(&p)?;
    if std::io::stdin().is_terminal() && prompt("Again: ").map_err(|e| e.to_string())? != p {
        return Err("The passwords don’t match.".into());
    }
    Ok(p)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn set_verify_and_epochs() {
        let d = std::env::temp_dir().join(format!("webde-password-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let p = Password::open(&d);
        let mut config = Config::default();
        let s = p.status(&config);
        assert_eq!(s.source, Source::None);
        assert!(!p.verify(&config, "anything"));
        assert!(p.set("short").is_err());
        let e1 = p.set("correct horse").unwrap();
        assert!(Some(e1) > s.epoch);
        assert_eq!(p.status(&config).source, Source::Stored);
        assert!(p.verify(&config, "correct horse"));
        assert!(!p.verify(&config, "correct horsf"));
        // Another process (webde --set-password) changing it is noticed.
        let other = Password::open(&d);
        let e2 = other.set("battery staple").unwrap();
        assert_eq!(p.status(&config).epoch, Some(e2));
        assert!(p.verify(&config, "battery staple"));
        // One in the config wins, and changing it bumps the epoch.
        config.password_hash = hash("from config");
        let s3 = p.status(&config);
        assert_eq!(s3.source, Source::Config);
        assert!(s3.epoch > Some(e2));
        assert!(p.verify(&config, "from config"));
        assert!(!p.verify(&config, "battery staple"));
        assert_eq!(p.status(&config).epoch, s3.epoch);
        let f = d.join("pw");
        std::fs::write(&f, "in a file\n").unwrap();
        config.password_file = Some(f);
        assert!(p.status(&config).epoch > s3.epoch);
        assert!(p.verify(&config, "in a file"));
        std::fs::remove_dir_all(&d).unwrap();
    }

    fn folder(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("webde-password-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn one_that_cannot_be_read_is_still_a_password() {
        let d = folder("unreadable");
        let p = Password::open(&d);
        let file = d.join("pw");
        std::fs::write(&file, "in a file\n").unwrap();
        let mut config = Config { password_file: Some(file.clone()), ..Config::default() };
        let before = p.status(&config);
        assert!(p.problem(&config).is_none());
        // Gone, or empty: nobody is asked to choose a first password, and
        // no device has to unlock again for it.
        for broken in [None, Some("")] {
            match broken {
                None => std::fs::remove_file(&file).unwrap(),
                Some(text) => std::fs::write(&file, text).unwrap(),
            }
            let s = p.status(&config);
            assert_eq!((s.source, s.epoch), (Source::Config, before.epoch));
            assert!(p.problem(&config).is_some());
            assert!(!p.verify(&config, "in a file"));
        }
        std::fs::write(&file, "in a file\n").unwrap();
        assert_eq!(p.status(&config).epoch, before.epoch, "the same one again isn't a change");
        assert!(p.verify(&config, "in a file"));
        config = Config { password_hash: "not a hash".into(), ..Config::default() };
        assert_eq!(p.status(&config).source, Source::Config);
        // One set in WebDE before doesn't take over.
        p.set("correct horse").unwrap();
        assert!(!p.verify(&config, "correct horse"));
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn a_damaged_password_json_locks_rather_than_asking_for_a_first_password() {
        let d = folder("damaged");
        let config = Config::default();
        Password::open(&d).set("correct horse").unwrap();
        std::fs::write(d.join("password.json"), "{\"hash\": \"$arg").unwrap();
        let p = Password::open(&d);
        assert_eq!(p.status(&config).source, Source::Stored);
        assert_eq!(p.status(&config).epoch, None, "nothing to compare devices with");
        assert!(p.problem(&config).is_some());
        assert!(!p.verify(&config, "correct horse"));
        // `webde --set-password` repairs it, and locks every device.
        assert!(p.set("battery staple").unwrap() > 1000);
        assert!(p.problem(&config).is_none());
        assert!(p.verify(&config, "battery staple"));
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn a_change_in_the_config_locks_devices_though_password_json_is_damaged() {
        let d = folder("damaged-config");
        let file = d.join("password.json");
        let with = |password: &str| Config { password_hash: hash(password), ..Config::default() };
        let (first, second, third) = (with("first one"), with("second one"), with("third one"));
        let p = Password::open(&d);
        let before = p.status(&first).epoch;
        // Damaged while the server runs...
        std::fs::write(&file, "{").unwrap();
        assert_eq!(p.status(&first).epoch, before, "the same password: nothing changed");
        let changed = p.status(&second).epoch;
        assert!(changed > before);
        assert_eq!(p.status(&second).epoch, changed, "once");
        assert_eq!(std::fs::read_to_string(d.join("password.json.damaged")).unwrap(), "{");
        // ...and it's whole again, for the next start.
        assert_eq!(Password::open(&d).status(&second).epoch, changed);
        // The config's going is a change too.
        let p = Password::open(&d);
        p.status(&second);
        std::fs::write(&file, "{").unwrap();
        let gone = p.status(&Config::default()).epoch;
        assert!(gone > changed);
        assert_eq!(p.status(&Config::default()).epoch, gone, "once");
        // Or before it starts: what it was isn't known, so devices lock.
        std::fs::write(&file, "{").unwrap();
        let p = Password::open(&d);
        let unknown = p.status(&third).epoch;
        assert!(unknown > before && unknown >= Some(now()));
        assert_eq!(p.status(&third).epoch, unknown);
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn a_stored_password_lost_behind_one_in_the_config_is_not_none() {
        let d = folder("lost");
        let none = Config::default();
        let config = Config { password_hash: hash("from config"), ..Config::default() };
        Password::open(&d).set("correct horse").unwrap();
        std::fs::write(d.join("password.json"), "{").unwrap();
        assert_eq!(Password::open(&d).status(&config).source, Source::Config);
        // The config's goes: nobody gets to choose a first one, after
        // another start either.
        for _ in 0..2 {
            let p = Password::open(&d);
            assert_eq!(p.status(&none).source, Source::Stored);
            assert!(p.problem(&none).is_some());
            assert!(!p.verify(&none, "correct horse") && !p.verify(&none, ""));
            assert!(p.problem(&config).is_none() && p.verify(&config, "from config"));
        }
        let p = Password::open(&d);
        p.set("battery staple").unwrap();
        assert!(p.problem(&none).is_none());
        assert!(p.verify(&none, "battery staple"));
        // Known before it was damaged: written again as it was.
        p.status(&none);
        std::fs::write(d.join("password.json"), "{").unwrap();
        p.status(&config);
        assert!(Password::open(&d).verify(&none, "battery staple"));
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn a_change_that_cannot_be_saved_is_an_error_and_changes_nothing() {
        let d = folder("unsaved");
        let config = Config::default();
        let p = Password::open(&d);
        let epoch = p.set("correct horse").unwrap();
        // (A folder in the way of the file it writes: permissions wouldn't
        // stop root.)
        let kept = std::fs::read(d.join("password.json")).unwrap();
        std::fs::remove_dir_all(&d).unwrap();
        std::fs::write(&d, "").unwrap();
        assert!(p.set("battery staple").is_err());
        std::fs::remove_file(&d).unwrap();
        std::fs::create_dir(&d).unwrap();
        std::fs::write(d.join("password.json"), kept).unwrap();
        assert_eq!(p.status(&config).epoch, Some(epoch));
        assert!(p.verify(&config, "correct horse"));
        assert!(!p.verify(&config, "battery staple"));
        std::fs::remove_dir_all(&d).unwrap();
    }
}
