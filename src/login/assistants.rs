//! The AI assistants that may use WebDE over MCP (server/mcp.rs), and their
//! keys: `assistants.json` beside `devices.json`.
//!
//! A key is all an assistant logs in with, and it opens nothing but `/mcp`:
//! not the page, not the API. Like login cookies it's kept as a hash. It
//! ends when the assistant is removed, or when it goes unused for the days
//! the settings say (`assistants.expire_days`).

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use super::access::{clean_name, now, random_hex, sha256, well_formed, write_private};

/// Keys begin with this: whoever finds one somewhere knows what it is.
const PREFIX: &str = "webde_";
/// How often its last use is written down, in seconds.
const SAVE_SEEN: u64 = 300;
/// The chat's assistant: its id, which no other has (those are hex), and what
/// it's called in the sessions it works in.
pub const CHAT: &str = "chat";
pub const CHAT_NAME: &str = "Assistant";
/// It's at work for this long after it asked for something, in seconds.
const WORKING: u64 = 60;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Assistant {
    pub id: String,
    pub name: String,
    /// The key's.
    hash: String,
    pub created: u64,
    /// When it last asked for something (0: never).
    #[serde(default)]
    pub used: u64,
    /// It may ask the user to use their sessions, too.
    #[serde(default)]
    pub user_sessions: bool,
}

impl Assistant {
    /// The chat's (server/chat/), which isn't in the list: its keys are its
    /// own. `user_sessions`: the conversation is about one of the user's.
    pub fn chat(user_sessions: bool) -> Assistant {
        Assistant { id: CHAT.into(), name: CHAT_NAME.into(), user_sessions, ..Default::default() }
    }

    /// When its key ends if it isn't used.
    pub fn expires(&self, days: u32) -> u64 {
        self.used.max(self.created) + u64::from(days) * 86400
    }

    pub fn working(&self) -> bool {
        self.used + WORKING > now()
    }
}

pub struct Assistants {
    path: PathBuf,
    list: Mutex<(Vec<Assistant>, u64)>,
}

impl Assistants {
    pub fn open(config_dir: &Path) -> Assistants {
        let path = config_dir.join("assistants.json");
        let list = match std::fs::read(&path) {
            Ok(b) => serde_json::from_slice(&b).unwrap_or_else(|e| {
                tracing::error!("{}: {e}; assistants have to be added again", path.display());
                Vec::new()
            }),
            Err(_) => Vec::new(),
        };
        Assistants { path, list: Mutex::new((list, 0)) }
    }

    fn save(&self, list: &[Assistant]) -> Result<(), String> {
        let data = serde_json::to_vec_pretty(list).unwrap_or_default();
        write_private(&self.path, &data).map_err(|e| {
            tracing::error!("can't save {}: {e}", self.path.display());
            format!("Can't save {}: {e}", self.path.display())
        })
    }

    /// A new one, and its key: the only time that's known.
    pub fn add(&self, name: &str) -> Result<(Assistant, String), String> {
        let secret = random_hex(32);
        let a = Assistant { id: random_hex(6), name: clean_name(name), hash: sha256(&secret), created: now(), ..Default::default() };
        let mut all = self.list.lock().unwrap();
        all.0.push(a.clone());
        if let Err(e) = self.save(&all.0) {
            all.0.pop();
            return Err(e);
        }
        tracing::info!("assistant {:?} added", a.name);
        Ok((a, format!("{PREFIX}{secret}")))
    }

    /// Whose key it is, now used. (Wrong ones aren't counted as wrong logins
    /// are: a key can't be guessed, and an assistant with an old one must
    /// not lock the user's browser out.)
    pub fn check(&self, key: &str, days: u32) -> Option<Assistant> {
        let secret = key.strip_prefix(PREFIX).filter(|s| well_formed(s))?;
        let hash = sha256(secret);
        let mut all = self.list.lock().unwrap();
        let t = now();
        let a = all.0.iter_mut().find(|a| a.hash == hash && a.expires(days) > t)?;
        a.used = t;
        let found = a.clone();
        if t > all.1 + SAVE_SEEN {
            all.1 = t;
            let _ = self.save(&all.0);
        }
        Some(found)
    }

    /// Those whose keys still count.
    pub fn list(&self, days: u32) -> Vec<Assistant> {
        self.list.lock().unwrap().0.iter().filter(|a| a.expires(days) > now()).cloned().collect()
    }

    /// Change one. False: there's none by that id.
    pub fn change(&self, id: &str, name: Option<&str>, user_sessions: Option<bool>) -> Result<bool, String> {
        let mut all = self.list.lock().unwrap();
        let Some(a) = all.0.iter_mut().find(|a| a.id == id) else { return Ok(false) };
        if let Some(name) = name {
            a.name = clean_name(name);
        }
        if let Some(on) = user_sessions {
            a.user_sessions = on;
        }
        self.save(&all.0).map(|()| true)
    }

    pub fn remove(&self, id: &str) -> Result<bool, String> {
        let mut all = self.list.lock().unwrap();
        let before = all.0.len();
        all.0.retain(|a| a.id != id);
        if all.0.len() == before {
            return Ok(false);
        }
        tracing::info!("assistant {id} removed");
        self.save(&all.0).map(|()| true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_counts_until_it_goes_unused() {
        let dir = std::env::temp_dir().join(format!("webde-assistants-{}", std::process::id()));
        let all = Assistants::open(&dir);
        let (a, key) = all.add("Claude Code").unwrap();
        assert_eq!(all.check(&key, 90).unwrap().id, a.id);
        assert!(all.check(key.strip_prefix(PREFIX).unwrap(), 90).is_none() && all.check("webde_", 90).is_none());
        assert!(!std::fs::read_to_string(dir.join("assistants.json")).unwrap().contains(key.strip_prefix(PREFIX).unwrap()), "only its hash");
        // Known after a restart, but not once it's old.
        let all = Assistants::open(&dir);
        assert!(all.check(&key, 90).is_some());
        {
            let list = &mut all.list.lock().unwrap().0;
            (list[0].used, list[0].created) = (now() - 3 * 86400, now() - 9 * 86400);
        }
        assert!(all.check(&key, 3).is_none() && all.list(3).is_empty());
        assert!(all.check(&key, 4).is_some());
        assert!(all.remove(&a.id).unwrap() && all.check(&key, 90).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
