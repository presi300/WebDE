//! Login services (WebDE-auth) this WebDE trusts, and pairing with them
//! (the format and checks are in the webde-ticket crate).
//!
//! `webde --pair` makes a code (a file in the runtime directory, readable
//! by us only, for 10 minutes). The login service sends it a pairing
//! request made with that code (`POST /api/pair`); WebDE then trusts the
//! service's key and tells it its instance id. From then on, the service's
//! tickets log browsers in (`/login?ticket=…`) and its drop messages log
//! them out (`POST /api/auth/drop`).
//!
//! Kept in `auth.json` next to config.toml (mode 0600): the instance id
//! and each service's name, address and public key.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use webde_ticket::{Message, PairReply, PairRequest, ReplayCache, TrustedKey};

use crate::login::access::{now, write_private};

/// How long a pairing code works.
pub const CODE_TTL: std::time::Duration = std::time::Duration::from_secs(600);
/// Wrong pairing requests before every pending code is thrown away.
const MAX_PAIR_FAILURES: u32 = 10;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Service {
    /// Its key's id.
    pub id: String,
    pub name: String,
    /// Where browsers log in.
    pub url: String,
    /// Its public key (base64url).
    pub public: String,
    pub paired: u64,
}

#[derive(Serialize, Deserialize, Default)]
struct Saved {
    /// This WebDE's id: what tickets are addressed to.
    instance: String,
    services: Vec<Service>,
}

#[derive(Serialize, Deserialize)]
struct Pending {
    code: String,
    expires: u64,
}

pub struct Trust {
    path: PathBuf,
    codes: PathBuf,
    saved: Mutex<Saved>,
    replay: Mutex<ReplayCache>,
    failures: Mutex<u32>,
    /// When this server started: it doesn't know which tickets were used
    /// before.
    started: u64,
}

fn codes_dir(runtime_dir: &Path) -> PathBuf {
    runtime_dir.join("pairing")
}

/// Make a pairing code (for `webde --pair`).
pub fn new_code(runtime_dir: &Path) -> std::io::Result<String> {
    let dir = codes_dir(runtime_dir);
    std::fs::create_dir_all(&dir)?;
    std::fs::set_permissions(&dir, std::os::unix::fs::PermissionsExt::from_mode(0o700))?;
    let code = webde_ticket::new_code();
    let pending = Pending { code: code.clone(), expires: now() + CODE_TTL.as_secs() };
    write_private(&dir.join(format!("{}.json", webde_ticket::random_id())), &serde_json::to_vec(&pending)?)?;
    Ok(code)
}

impl Trust {
    pub fn open(config_dir: &Path, runtime_dir: &Path) -> Trust {
        let path = config_dir.join("auth.json");
        let mut saved: Saved = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        let fresh = saved.instance.is_empty();
        if fresh {
            saved.instance = webde_ticket::random_id();
        }
        let t = Trust { path, codes: codes_dir(runtime_dir), saved: Mutex::new(saved), replay: Mutex::default(), failures: Mutex::new(0), started: now() };
        if fresh {
            t.save(&t.saved.lock().unwrap());
        }
        t
    }

    fn save(&self, saved: &Saved) {
        let data = serde_json::to_vec_pretty(saved).unwrap_or_default();
        if let Err(e) = write_private(&self.path, &data) {
            tracing::error!("can't save {}: {e}", self.path.display());
        }
    }

    pub fn instance(&self) -> String {
        self.saved.lock().unwrap().instance.clone()
    }

    pub fn services(&self) -> Vec<Service> {
        self.saved.lock().unwrap().services.clone()
    }

    /// Check a ticket or drop message: signed by a paired service, for us,
    /// in date, and not seen before.
    pub fn verify(&self, token: &str) -> Result<(Message, Service), String> {
        let (keys, instance, services) = {
            let s = self.saved.lock().unwrap();
            let keys: Vec<TrustedKey> = s.services.iter().map(|x| TrustedKey { id: x.id.clone(), public: x.public.clone() }).collect();
            (keys, s.instance.clone(), s.services.clone())
        };
        let t = now();
        let msg = webde_ticket::verify(token, &keys, &instance, t).map_err(|e| e.to_string())?;
        if msg.typ == webde_ticket::Kind::Ticket && msg.iat <= self.started {
            return Err("the ticket was issued before WebDE started".into());
        }
        if !self.replay.lock().unwrap().first_use(&msg, t) {
            return Err("the ticket has already been used".into());
        }
        let service = services.into_iter().find(|x| x.id == msg.iss).ok_or("unknown login service")?;
        Ok((msg, service))
    }

    /// A login service asks to pair. Checked against every pending code.
    pub fn pair(&self, req: &PairRequest) -> Result<PairReply, &'static str> {
        // Its address becomes a link on the login page: a web address only.
        let url = req.url.trim_end_matches('/');
        let web = (url.starts_with("https://") || url.starts_with("http://")) && !url.chars().any(|c| c.is_whitespace() || c.is_control() || c == '"' || c == '<' || c == '>');
        if !web {
            return Err("the address of the login service must begin with http:// or https://");
        }
        let mut failures = self.failures.lock().unwrap();
        let mut matched = None;
        if let Ok(entries) = std::fs::read_dir(&self.codes) {
            for e in entries.flatten() {
                let pending = std::fs::read(e.path()).ok().and_then(|b| serde_json::from_slice::<Pending>(&b).ok());
                let Some(p) = pending.filter(|p| p.expires >= now()) else {
                    let _ = std::fs::remove_file(e.path());
                    continue;
                };
                if matched.is_none() && req.check(&p.code) {
                    let _ = std::fs::remove_file(e.path());
                    matched = Some(p.code);
                }
            }
        }
        let Some(code) = matched else {
            *failures += 1;
            tracing::warn!("a pairing request with a wrong or expired code ({} so far)", *failures);
            if *failures >= MAX_PAIR_FAILURES {
                tracing::warn!("too many wrong pairing requests: pending codes thrown away (make a new one)");
                let _ = std::fs::remove_dir_all(&self.codes);
                *failures = 0;
            }
            return Err("the pairing code is wrong or has expired");
        };
        *failures = 0;
        let public = webde_ticket::b64_decode(&req.key).ok_or("bad key")?;
        let id = webde_ticket::key_id(&public);
        let name: String = req.name.chars().filter(|c| !c.is_control()).take(100).collect();
        let mut saved = self.saved.lock().unwrap();
        saved.services.retain(|s| s.id != id);
        saved.services.push(Service { id: id.clone(), name: name.clone(), url: url.to_string(), public: req.key.clone(), paired: now() });
        self.save(&saved);
        tracing::info!("paired with the login service {name:?} at {url} (key {id})");
        PairReply::new(&code, &saved.instance, req).ok_or("bad code")
    }

    /// Forget a service. True if it was paired.
    pub fn unpair(&self, id: &str) -> bool {
        let mut saved = self.saved.lock().unwrap();
        let before = saved.services.len();
        saved.services.retain(|s| s.id != id);
        let gone = saved.services.len() != before;
        if gone {
            self.save(&saved);
            tracing::info!("login service {id} unpaired");
        }
        gone
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use webde_ticket::Signer;

    #[test]
    fn pair_then_tickets() {
        let d = std::env::temp_dir().join(format!("webde-trust-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let mut trust = Trust::open(&d, &d);
        trust.started -= 1;
        let s = Signer::generate();
        // A wrong code doesn't pair.
        let code = new_code(&d).unwrap();
        let wrong = PairRequest::new(&webde_ticket::new_code(), s.public_key(), "auth", "https://a").unwrap();
        assert!(trust.pair(&wrong).is_err());
        let req = PairRequest::new(&code, s.public_key(), "auth", "https://a").unwrap();
        let reply = trust.pair(&req).unwrap();
        assert!(reply.check(&code, &req));
        assert_eq!(reply.instance, trust.instance());
        // The code worked once.
        assert!(trust.pair(&req).is_err());
        // Tickets from it log in, once.
        let t = s.sign(&Message::ticket(&trust.instance(), "anna", "passkey", "d1", "", now(), 300));
        assert!(trust.verify(&t).is_ok());
        assert!(trust.verify(&t).is_err());
        // Survives a restart, and unpairing ends it.
        let mut again = Trust::open(&d, &d);
        // One from before the start may have been used: refused.
        let before = s.sign(&Message::ticket(&trust.instance(), "anna", "passkey", "d1", "", now(), 300));
        assert!(again.verify(&before).unwrap_err().contains("before WebDE started"));
        assert!(again.verify(&s.sign(&Message::drop_device(&trust.instance(), "d1", now()))).is_ok(), "logging out is no risk");
        again.started -= 60;
        assert_eq!(again.instance(), trust.instance());
        let t = s.sign(&Message::ticket(&trust.instance(), "anna", "passkey", "d1", "", now(), 300));
        assert!(again.unpair(&s.key_id()));
        assert!(again.verify(&t).is_err());
    }
}
