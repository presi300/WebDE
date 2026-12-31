//! The shell: the web page the server serves at everything that isn't the
//! API, a session socket or a login page. Built in (the `embedded-shell`
//! feature: the default shell, web/packages/shell) or from a folder
//! (`shell_dir`: any shell's build output, see docs/SHELLS.md).

use std::borrow::Cow;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use super::http::gzip;

mod embedded {
    include!(concat!(env!("OUT_DIR"), "/assets.rs"));
}

/// The licences of the libraries in the program, and in the built-in shell
/// (its vite.config.ts writes them down).
pub fn licences() -> String {
    let mut text = String::from(include_str!(concat!(env!("OUT_DIR"), "/licences.txt")));
    if let Some(shell) = embedded::get("/licences.txt") {
        text += "\n\n";
        text += &String::from_utf8_lossy(shell);
    }
    text
}

pub(super) enum ShellFiles {
    Embedded,
    /// A folder (canonical path), holding index.html.
    Dir(PathBuf),
}

impl ShellFiles {
    /// The folder if one is set, else the built-in shell.
    pub(super) fn open(dir: Option<&Path>) -> Result<ShellFiles, String> {
        match dir {
            Some(d) => {
                let root = d.canonicalize().map_err(|e| format!("shell_dir {}: {e}", d.display()))?;
                if !root.join("index.html").is_file() {
                    return Err(format!("shell_dir {}: no index.html (is it a shell's build output?)", d.display()));
                }
                Ok(ShellFiles::Dir(root))
            }
            None if embedded::EMBEDDED => Ok(ShellFiles::Embedded),
            None => Err("this build has no shell built in (the embedded-shell feature is off): set shell_dir (--shell-dir, WEBDE_SHELL_DIR) to a shell's build output".into()),
        }
    }

    /// Where the shell comes from, for the log.
    pub(super) fn describe(&self) -> String {
        match self {
            ShellFiles::Embedded => "the built-in shell".into(),
            ShellFiles::Dir(d) => format!("the shell in {}", d.display()),
        }
    }

    /// A file of the shell: its type and contents. `path` is the request's
    /// path ("/" is index.html).
    pub(super) fn get(&self, path: &str) -> Option<(&'static str, Cow<'static, [u8]>)> {
        let path = if path == "/" { "/index.html" } else { path };
        let body = match self {
            ShellFiles::Embedded => Cow::Borrowed(embedded::get(path)?),
            ShellFiles::Dir(root) => Cow::Owned(std::fs::read(inside(root, path)?).ok()?),
        };
        Some((mime(path), body))
    }

    /// `body`, the file at `path`, compressed. The built-in shell's files stay
    /// as they are: compressed well, once.
    pub(super) fn gzipped(&self, path: &str, body: &[u8]) -> Cow<'static, [u8]> {
        static MADE: Mutex<BTreeMap<String, &'static [u8]>> = Mutex::new(BTreeMap::new());
        if matches!(self, ShellFiles::Dir(_)) {
            return Cow::Owned(gzip(body, flate2::Compression::default()));
        }
        let mut made = MADE.lock().unwrap();
        // (Only files there are get here, each kept until WebDE ends.)
        Cow::Borrowed(made.entry(path.into()).or_insert_with(|| gzip(body, flate2::Compression::best()).leak()))
    }
}

/// `path` as a file under `root`, never outside it (no `..`, no links
/// leading out).
fn inside(root: &Path, path: &str) -> Option<PathBuf> {
    let rel = path.strip_prefix('/')?;
    if rel.is_empty() || rel.split('/').any(|p| p.is_empty() || p == "." || p == ".." || p.contains('\\') || p.contains('\0')) {
        return None;
    }
    let file = root.join(rel).canonicalize().ok()?;
    (file.starts_with(root) && file.is_file()).then_some(file)
}

fn mime(path: &str) -> &'static str {
    match path.rsplit_once('.').map(|(_, e)| e).unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json",
        "webmanifest" => "application/manifest+json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "woff2" => "font/woff2",
        "ico" => "image/x-icon",
        "txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_stay_inside() {
        let dir = std::env::temp_dir().join(format!("webde-shell-test-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("assets")).unwrap();
        std::fs::write(dir.join("index.html"), "<!doctype html>").unwrap();
        std::fs::write(dir.join("assets/a.js"), "x").unwrap();
        let outside = dir.parent().unwrap().join(format!("webde-shell-secret-{}", std::process::id()));
        std::fs::write(&outside, "secret").unwrap();
        std::os::unix::fs::symlink(&outside, dir.join("link")).unwrap();
        let files = ShellFiles::open(Some(&dir)).unwrap();
        assert_eq!(files.get("/").unwrap().0, "text/html; charset=utf-8");
        assert_eq!(&*files.get("/assets/a.js").unwrap().1, b"x");
        for bad in ["/../webde-shell-secret", "/assets/../../x", "/link", "//etc/passwd", "/assets/", "/./index.html", "/assets", "relative"] {
            assert!(files.get(bad).is_none(), "{bad}");
        }
        assert!(ShellFiles::open(Some(&dir.join("assets"))).is_err(), "a folder without index.html");
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_file(&outside);
    }
}
