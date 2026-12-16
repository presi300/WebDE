//! Folders and files for the page's file dialog: listing, finding, and the
//! places in its sidebar.

use std::path::{Path, PathBuf};

use serde_json::{Value as Json, json};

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
