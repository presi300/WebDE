//! Files from the browser's machine, dropped on a window or pasted: saved in
//! the drop folder (`WEBDE_DROP_DIR`, default ~/Downloads/WebDE), and given to
//! the app as paths, as a file manager here would.

use std::fs::File;
use std::io::Write;
use std::path::PathBuf;

use serde::Deserialize;

use crate::logging::OrLog;

/// A file that's to come.
#[derive(Deserialize)]
pub struct UploadFile {
    name: String,
}

/// Files being saved, or saved.
#[derive(Default)]
pub struct Upload {
    pub files: Vec<PathBuf>,
    /// The file being written: (index, file).
    open: Option<(usize, File)>,
}

impl Upload {
    /// Files are coming, to be saved in `dir`.
    pub fn begin(dir: &std::path::Path, files: &[UploadFile]) -> Upload {
        if files.is_empty() {
            return Upload::default();
        }
        if let Err(e) = std::fs::create_dir_all(dir) {
            tracing::warn!("upload: can't create {}: {e}", dir.display());
            return Upload::default();
        }
        let mut paths = Vec::new();
        for f in files {
            let path = target_path(dir, &f.name);
            // Taken now, so two files of one upload can't get the same name.
            File::create(&path).or_warn("upload: reserving a file name");
            paths.push(path);
        }
        Upload { files: paths, open: None }
    }

    /// u32 file index | bytes, in order.
    pub fn data(&mut self, data: &[u8]) {
        let Some(idx) = data.get(..4).map(|b| u32::from_le_bytes(b.try_into().unwrap()) as usize) else { return };
        if self.open.as_ref().is_none_or(|(i, _)| *i != idx) {
            self.open = self.files.get(idx).and_then(|p| File::options().append(true).open(p).ok()).map(|f| (idx, f));
        }
        if let Some((_, f)) = self.open.as_mut()
            && let Err(e) = f.write_all(&data[4..]) {
            tracing::warn!("upload: write failed: {e}");
            self.open = None;
        }
    }

    /// All of it is here.
    pub fn end(&mut self) {
        self.open = None;
        if let Some(dir) = self.files.first().and_then(|p| p.parent()) {
            tracing::info!("upload: saved {} file(s) in {}", self.files.len(), dir.display());
        }
    }

    /// The files as `text/uri-list`.
    pub fn uri_list(&self) -> String {
        self.files.iter().map(|p| format!("{}\r\n", file_uri(p))).collect()
    }

    /// The files as text: a path on each line.
    pub fn paths(&self) -> String {
        self.files.iter().map(|p| p.to_string_lossy().into_owned()).collect::<Vec<_>>().join("\n")
    }
}

/// A file name from the browser, made safe, not clobbering existing files.
fn target_path(dir: &std::path::Path, name: &str) -> PathBuf {
    let clean: String = name.chars().map(|c| if c == '/' || c == '\0' || c.is_control() { '_' } else { c }).collect();
    let clean = match clean.trim() {
        "" | "." | ".." => "file".to_string(),
        c => c.to_string(),
    };
    let (stem, ext) = match clean.rfind('.') {
        Some(i) if i > 0 => (&clean[..i], &clean[i..]),
        _ => (clean.as_str(), ""),
    };
    let mut path = dir.join(&clean);
    let mut n = 1;
    while path.exists() {
        path = dir.join(format!("{stem} ({n}){ext}"));
        n += 1;
    }
    path
}

fn file_uri(p: &std::path::Path) -> String {
    let mut s = String::from("file://");
    for b in p.to_string_lossy().bytes() {
        if b.is_ascii_alphanumeric() || b"/-._~".contains(&b) {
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
    fn names_are_made_safe_and_never_overwrite() {
        let dir = std::env::temp_dir().join(format!("webde-upload-{}", std::process::id()));
        let file = |name: &str| UploadFile { name: name.into() };
        let mut up = Upload::begin(&dir, &[file("a b.txt"), file("a b.txt"), file("../x"), file("..")]);
        let names: Vec<_> = up.files.iter().map(|p| p.strip_prefix(&dir).unwrap().to_str().unwrap().to_string()).collect();
        assert_eq!(names, ["a b.txt", "a b (1).txt", ".._x", "file"]);
        up.data(&[&1u32.to_le_bytes()[..], b"one"].concat());
        up.data(&[&1u32.to_le_bytes()[..], b" two"].concat());
        up.data(&[&9u32.to_le_bytes()[..], b"no such file"].concat());
        up.data(b"x");
        up.end();
        assert_eq!(std::fs::read(&up.files[1]).unwrap(), b"one two");
        assert!(up.uri_list().starts_with(&format!("file://{}/a%20b.txt\r\n", dir.display())));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
