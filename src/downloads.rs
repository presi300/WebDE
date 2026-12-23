//! Files an app copied or drags, offered to the user's device.
//!
//! Browsers let no page put files on their clipboard or drag them out, so
//! the page offers a download instead. The session, which knows what the app
//! has, writes an offer into the runtime directory and tells the page its
//! secret; the server, asked for that secret by a logged-in browser, sends
//! those files and nothing else (server/api/downloads.rs). An offer works
//! once, and for ten minutes.

use std::collections::VecDeque;
use std::os::unix::ffi::OsStringExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value as Json, json};

use crate::login::access::{now, random_hex, sha256, write_private};
use crate::server::parse::percent_bytes;

/// Long enough to finish what one was doing before downloading, short enough
/// that a forgotten one isn't around for the day.
const OFFER_TTL: Duration = Duration::from_secs(600);
/// A session's latest offers count, as many as the page shows messages at
/// once: an app that copies all the time doesn't fill the folder.
const OFFERS_KEPT: usize = 4;

#[derive(Serialize, Deserialize)]
struct Offer {
    paths: Vec<PathBuf>,
    /// Unix time, seconds.
    expires: u64,
}

/// Named after the secret's hash, so the folder doesn't tell it.
fn path_of(runtime_dir: &Path, secret: &str) -> PathBuf {
    runtime_dir.join("downloads").join(format!("{}.json", sha256(secret)))
}

fn read(path: &Path) -> Option<Offer> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

/// The files of an offer, which is used up with that.
pub fn take(runtime_dir: &Path, secret: &str) -> Option<Vec<PathBuf>> {
    let path = path_of(runtime_dir, secret);
    let offer = read(&path)?;
    // (Of two asking at once, one gets to remove it.)
    std::fs::remove_file(&path).ok()?;
    (offer.expires >= now()).then_some(offer.paths)
}

/// A session's offers.
#[derive(Clone)]
pub struct Offers {
    runtime_dir: PathBuf,
    recent: Arc<Mutex<VecDeque<String>>>,
}

impl Offers {
    pub fn new(runtime_dir: &Path) -> Offers {
        Offers { runtime_dir: runtime_dir.into(), recent: Default::default() }
    }

    /// Offer the files of an app's `text/uri-list`; what the page is told:
    /// `{id, name, count}`. None if it has no files (links, say).
    /// It looks at the files, which can take a while on a network drive: not
    /// for the main loop.
    pub fn offer(&self, uri_list: &[u8]) -> Option<Json> {
        let paths = local_files(uri_list);
        let name = paths.first()?.file_name().unwrap_or_default().to_string_lossy().into_owned();
        let told = |id: &str| json!({"id": id, "name": name, "count": paths.len()});
        let secret = random_hex(16);
        let offer = Offer { paths: paths.clone(), expires: now() + OFFER_TTL.as_secs() };
        self.sweep();
        if let Err(e) = write_private(&path_of(&self.runtime_dir, &secret), &serde_json::to_vec(&offer).ok()?) {
            tracing::warn!("can't offer an app's files for download: {e}");
            return None;
        }
        let told = told(&secret);
        let mut recent = self.recent.lock().unwrap();
        recent.push_back(secret);
        if recent.len() > OFFERS_KEPT
            && let Some(old) = recent.pop_front() {
            let _ = std::fs::remove_file(path_of(&self.runtime_dir, &old));
        }
        Some(told)
    }

    /// Remove expired offers, also those of sessions that ended.
    fn sweep(&self) {
        let Ok(dir) = std::fs::read_dir(self.runtime_dir.join("downloads")) else { return };
        for path in dir.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|e| e == "json")) {
            if read(&path).is_some_and(|o| o.expires < now()) {
                let _ = std::fs::remove_file(path);
            }
        }
    }
}

/// The files and folders of a `text/uri-list` that are there. File names are
/// bytes, not always UTF-8.
fn local_files(uri_list: &[u8]) -> Vec<PathBuf> {
    String::from_utf8_lossy(uri_list)
        .lines()
        .filter_map(|line| line.trim().strip_prefix("file://"))
        // (A host name may come before the path; ours, as it's an app here.)
        .filter_map(|rest| rest.find('/').map(|i| PathBuf::from(std::ffi::OsString::from_vec(percent_bytes(&rest[i..])))))
        // (Not a pipe or device: reading one may never end.)
        .filter(|p| p.is_file() || p.is_dir())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_offer_works_once() {
        let dir = std::env::temp_dir().join(format!("webde-offers-{}", std::process::id()));
        let file = dir.join("a b.txt");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(&file, "x").unwrap();
        let offers = Offers::new(&dir);
        let list = format!("# copied\r\nhttps://example.org/\r\nfile://{0}/a%20b.txt\r\nfile://localhost{0}\r\nfile:///not/there\r\n", dir.display());
        let told = offers.offer(list.as_bytes()).unwrap();
        assert_eq!((&told["name"], &told["count"]), (&json!("a b.txt"), &json!(2)));
        let id = told["id"].as_str().unwrap();
        assert_eq!(take(&dir, id), Some(vec![file, dir.clone()]));
        assert_eq!(take(&dir, id), None);
        assert_eq!(take(&dir, "../../etc/passwd"), None);
        assert!(offers.offer(b"https://example.org/\r\n").is_none(), "links aren't files");
        assert!(offers.offer(b"file:///dev/zero\r\n").is_none(), "nor are devices");

        // Only the latest are kept, and none past its time.
        let ids: Vec<String> = (0..=OFFERS_KEPT).map(|_| offers.offer(list.as_bytes()).unwrap()["id"].as_str().unwrap().into()).collect();
        assert!(take(&dir, &ids[0]).is_none() && take(&dir, &ids[1]).is_some());
        let old = Offer { paths: vec![dir.clone()], expires: now() - 1 };
        write_private(&path_of(&dir, "old"), &serde_json::to_vec(&old).unwrap()).unwrap();
        offers.sweep();
        assert!(!path_of(&dir, "old").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
