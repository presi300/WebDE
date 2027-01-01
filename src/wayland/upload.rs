//! Files from the browser's machine, dropped on a window or pasted: saved in
//! the drop folder (`WEBDE_DROP_DIR`, default ~/Downloads/WebDE), and given to
//! the app as paths, as a file manager here would.

use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::Deserialize;

use crate::session::files::file_uri;

/// A file that's to come.
#[derive(Deserialize)]
pub struct UploadFile {
    name: String,
}

/// Files being saved, or saved.
#[derive(Default)]
pub struct Upload {
    /// Each file's place; none for one that couldn't be saved.
    files: Vec<Option<PathBuf>>,
    /// The file being written: (index, file).
    open: Option<(usize, File)>,
    /// The names of those that couldn't be saved.
    failed: Vec<String>,
    /// Why, of the first.
    why: String,
}

impl Upload {
    /// Files are coming, to be saved in `dir`.
    pub fn begin(dir: &Path, files: &[UploadFile]) -> Upload {
        let mut up = Upload::default();
        if files.is_empty() {
            return up;
        }
        let made = std::fs::create_dir_all(dir);
        for f in files {
            let reserved = made.as_ref().map_err(|e| format!("{}: {e}", dir.display())).and_then(|_| reserve(dir, &f.name).map_err(|e| e.to_string()));
            match reserved {
                Ok(path) => up.files.push(Some(path)),
                Err(e) => {
                    up.files.push(None);
                    up.fail(f.name.clone(), e);
                }
            }
        }
        up
    }

    fn fail(&mut self, name: String, why: String) {
        tracing::warn!("upload: can't save {name:?}: {why}");
        if self.failed.is_empty() {
            self.why = why;
        }
        self.failed.push(name);
    }

    /// u32 file index | bytes, in order.
    pub fn data(&mut self, data: &[u8]) {
        let Some(idx) = data.get(..4).map(|b| u32::from_le_bytes(b.try_into().unwrap()) as usize) else { return };
        let Some(path) = self.files.get(idx).cloned().flatten() else { return };
        let written = match self.open.take() {
            Some((i, f)) if i == idx => Ok(f),
            _ => File::options().append(true).open(&path),
        }
        .and_then(|mut f| f.write_all(&data[4..]).map(|_| f));
        match written {
            Ok(f) => self.open = Some((idx, f)),
            // The rest of it is dropped: a file with a piece missing is
            // worse than none.
            Err(e) => {
                let _ = std::fs::remove_file(&path);
                self.files[idx] = None;
                self.fail(path.file_name().unwrap_or_default().to_string_lossy().into_owned(), e.to_string());
            }
        }
    }

    /// All of it is here. What to tell the user, if some of it couldn't be
    /// saved.
    pub fn end(&mut self) -> Option<String> {
        self.open = None;
        if let Some(dir) = self.saved().next().and_then(|p| p.parent()) {
            tracing::info!("upload: saved {} file(s) in {}", self.saved().count(), dir.display());
        }
        let what = match &self.failed[..] {
            [] => return None,
            [name] => format!("“{name}”"),
            more => format!("{} files", more.len()),
        };
        Some(format!("Couldn’t save {what} on the server: {}", self.why))
    }

    /// The files there are.
    pub fn saved(&self) -> impl Iterator<Item = &PathBuf> {
        self.files.iter().flatten()
    }

    /// Files came, whether or not they could be saved.
    pub fn any(&self) -> bool {
        !self.files.is_empty()
    }

    /// The files as `text/uri-list`.
    pub fn uri_list(&self) -> String {
        self.saved().map(|p| format!("{}\r\n", file_uri(&p.to_string_lossy()))).collect()
    }

    /// The files as text: a path on each line.
    pub fn paths(&self) -> String {
        self.saved().map(|p| p.to_string_lossy().into_owned()).collect::<Vec<_>>().join("\n")
    }
}

/// The longest name most filesystems take, in bytes.
const NAME_MAX: usize = 255;
/// Of which this much for an extension, and this much for a number.
const EXT_MAX: usize = 32;
const NUMBER_MAX: usize = 12;

/// `s` cut to at most `max` bytes, between characters.
fn cut(s: &str, max: usize) -> &str {
    &s[..s.floor_char_boundary(max)]
}

/// Make an empty file in `dir` by a name from the browser, made safe; one
/// that's there isn't replaced: the name gets a number.
fn reserve(dir: &Path, name: &str) -> std::io::Result<PathBuf> {
    let clean: String = name.chars().map(|c| if c == '/' || c == '\0' || c.is_control() { '_' } else { c }).collect();
    let clean = match clean.trim() {
        "" | "." | ".." => "file",
        c => c,
    };
    let (stem, ext) = match clean.rfind('.') {
        Some(i) if i > 0 && clean.len() - i <= EXT_MAX => clean.split_at(i),
        _ => (clean, ""),
    };
    let stem = cut(stem, NAME_MAX - ext.len() - NUMBER_MAX);
    let mut path = dir.join(format!("{stem}{ext}"));
    let mut n = 1;
    loop {
        match File::create_new(&path) {
            Ok(_) => return Ok(path),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                path = dir.join(format!("{stem} ({n}){ext}"));
                n += 1;
            }
            Err(e) => return Err(e),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_made_safe_and_never_overwrite() {
        let dir = std::env::temp_dir().join(format!("webde-upload-{}", std::process::id()));
        let file = |name: &str| UploadFile { name: name.into() };
        let mut up = Upload::begin(&dir, &[file("a b.txt"), file("a b.txt"), file("../x"), file("..")]);
        let names: Vec<_> = up.saved().map(|p| p.strip_prefix(&dir).unwrap().to_str().unwrap().to_string()).collect();
        assert_eq!(names, ["a b.txt", "a b (1).txt", ".._x", "file"]);
        up.data(&[&1u32.to_le_bytes()[..], b"one"].concat());
        up.data(&[&1u32.to_le_bytes()[..], b" two"].concat());
        up.data(&[&9u32.to_le_bytes()[..], b"no such file"].concat());
        up.data(b"x");
        assert_eq!(up.end(), None);
        assert_eq!(std::fs::read(up.saved().nth(1).unwrap()).unwrap(), b"one two");
        assert!(up.uri_list().starts_with(&format!("file://{}/a%20b.txt\r\n", dir.display())));
        std::fs::remove_dir_all(&dir).unwrap();
    }
    #[test]
    fn a_file_that_cannot_be_written_is_left_out_and_said() {
        let dir = std::env::temp_dir().join(format!("webde-upload-failed-{}", std::process::id()));
        let file = |name: &str| UploadFile { name: name.into() };
        let mut up = Upload::begin(&dir, &[file("whole.txt"), file("broken.txt")]);
        // (Its first piece can't be written: a folder took its place.)
        let broken = dir.join("broken.txt");
        std::fs::remove_file(&broken).unwrap();
        std::fs::create_dir(&broken).unwrap();
        up.data(&[&1u32.to_le_bytes()[..], b"one"].concat());
        // Now it could: but the first piece is missing.
        std::fs::remove_dir(&broken).unwrap();
        std::fs::write(&broken, "").unwrap();
        up.data(&[&1u32.to_le_bytes()[..], b" two"].concat());
        up.data(&[&0u32.to_le_bytes()[..], b"all"].concat());
        let said = up.end().unwrap();
        assert!(said.starts_with("Couldn’t save “broken.txt”"), "{said}");
        assert_eq!(std::fs::read(&broken).unwrap(), b"", "nothing more was written to it");
        assert_eq!(up.paths(), dir.join("whole.txt").to_str().unwrap());
        // The folder can't be made: nothing is saved, and it's said.
        let mut up = Upload::begin(&dir.join("whole.txt/below"), &[file("a"), file("b")]);
        up.data(&[&0u32.to_le_bytes()[..], b"x"].concat());
        assert!(up.end().unwrap().starts_with("Couldn’t save 2 files"));
        assert!(up.any() && up.paths().is_empty());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn long_names_are_shortened_to_what_fits() {
        let dir = std::env::temp_dir().join(format!("webde-upload-long-{}", std::process::id()));
        let long = format!("{}.jpeg", "é".repeat(200));
        let files = [UploadFile { name: long.clone() }, UploadFile { name: long }];
        let up = Upload::begin(&dir, &files);
        let names: Vec<_> = up.saved().map(|p| p.file_name().unwrap().to_str().unwrap().to_string()).collect();
        assert_eq!(names.len(), 2);
        assert!(names.iter().all(|n| n.len() <= NAME_MAX && n.starts_with("éé") && n.ends_with(".jpeg")), "{names:?}");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
