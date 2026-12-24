//! Downloading what an app copied or drags (see src/downloads.rs): a file as
//! it is, several or a folder as a zip.

use super::*;
use crate::downloads;
use crate::server::zip::{self, Zip};

/// The browser may take nothing for this long (one pauses while it asks
/// where to save); the connection itself is given up after two minutes too
/// (see `keepalive`).
const PATIENCE: Duration = Duration::from_secs(120);

pub(super) fn route(stream: &mut Conn, a: &Api) -> Answer {
    let ("GET", ["downloads", id]) = (a.req.method.as_str(), a.parts) else { return Err(Box::new(NoRoute)) };
    let paths = downloads::take(&a.server.dir, id).unwrap_or_default();
    let gone = |stream: &mut Conn| json_response(stream, "404 Not Found", &json!({"error": "This download has expired. Copy the files again."}));
    let Some(first) = paths.first() else { return gone(stream) };
    let name = first.file_name().map_or("Files".into(), |n| n.to_string_lossy().into_owned());
    stream.set_write_timeout(Some(PATIENCE))?;
    if let [path] = &paths[..]
        && !path.is_dir() {
        let Ok(mut file) = std::fs::File::open(path) else { return gone(stream) };
        let size = file.metadata()?.len();
        return respond_with(stream, "application/octet-stream", size, &[("Content-Disposition", &attachment(&name))], |out| zip::copy(&mut file, size, out).map(|_| ()));
    }
    let zip = Zip::of(&paths);
    let name = if paths.len() == 1 { format!("{name}.zip") } else { "Files.zip".into() };
    respond_with(stream, "application/zip", zip.length(), &[("Content-Disposition", &attachment(&name))], |out| zip.write(out))
}

/// Saved under that name, whatever is in it.
fn attachment(name: &str) -> String {
    let mut s = String::from("attachment; filename*=UTF-8''");
    for b in name.bytes() {
        if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
            s.push(b as char);
        } else {
            s.push_str(&format!("%{b:02X}"));
        }
    }
    s
}
