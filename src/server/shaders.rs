//! Your own animated wallpapers: shaders, each a text file in
//! `~/.local/share/webde/shaders/`. The page writes them there ("Add a
//! shader…"), or you do; they're only text here, the browser draws them.

use std::path::{Path, PathBuf};

use serde_json::{Value as Json, json};

/// The files' endings: what editors and shader tools use.
const ENDINGS: [&str; 2] = ["glsl", "frag"];
/// The longest name made from one typed, in characters.
const MAX_NAME: usize = 60;
/// Bigger ones are refused: the longest on shadertoy.com are far smaller.
const MAX_CODE: u64 = 256 << 10;
/// At most this many are listed.
const MAX_LISTED: usize = 500;

fn folder() -> PathBuf {
    let data = std::env::var_os("XDG_DATA_HOME").map(PathBuf::from);
    folder_in(&data.unwrap_or_else(|| PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(".local/share")))
}

fn folder_in(data: &Path) -> PathBuf {
    data.join("webde/shaders")
}

/// Whether `file` names a shader: a file of the folder itself, nothing hidden.
pub fn valid(file: &str) -> bool {
    !file.starts_with('.')
        && !file.contains(['/', '\\'])
        && !file.chars().any(char::is_control)
        && file.rsplit_once('.').is_some_and(|(_, e)| ENDINGS.contains(&e))
}

/// Without its ending.
fn name(file: &str) -> &str {
    file.rsplit_once('.').map_or(file, |(n, _)| n)
}

/// Those there are: each its name and file.
pub fn list() -> Json {
    let mut files: Vec<String> = std::fs::read_dir(folder())
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().is_file())
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|f| valid(f))
        .collect();
    files.sort_by_key(|f| name(f).to_lowercase());
    files.truncate(MAX_LISTED);
    files.iter().map(|f| json!({"name": name(f), "file": f})).collect()
}

pub fn read(file: &str) -> Result<String, String> {
    read_in(&folder(), file)
}

fn read_in(dir: &Path, file: &str) -> Result<String, String> {
    if !valid(file) {
        return Err("not a shader's file".into());
    }
    let path = dir.join(file);
    // (Opening a pipe could wait forever.)
    let meta = std::fs::metadata(&path).map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.len() > MAX_CODE {
        return Err("not a shader's file".into());
    }
    std::fs::read_to_string(&path).map_err(|e| e.to_string())
}

/// A new one, in a file named after it: which.
pub fn add(name: &str, code: &str) -> Result<String, String> {
    add_in(&folder(), name, code)
}

fn add_in(dir: &Path, name: &str, code: &str) -> Result<String, String> {
    use std::io::Write;
    check(code)?;
    std::fs::create_dir_all(dir).map_err(|e| format!("can't make {}: {e}", dir.display()))?;
    let name: String = name.chars().map(|c| if c.is_control() || matches!(c, '/' | '\\') { ' ' } else { c }).take(MAX_NAME).collect();
    let name = match name.trim_start_matches(|c: char| c == '.' || c.is_whitespace()).trim_end() {
        "" => "Shader",
        n => n,
    };
    // One that's there isn't replaced: the name gets a number.
    for n in 1..1000 {
        let file = if n == 1 { format!("{name}.glsl") } else { format!("{name} {n}.glsl") };
        match std::fs::File::create_new(dir.join(&file)) {
            Ok(mut f) => return f.write_all(code.as_bytes()).map(|()| file).map_err(|e| e.to_string()),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e.to_string()),
        }
    }
    Err("too many shaders of that name".into())
}

/// Change one that's there.
pub fn save(file: &str, code: &str) -> Result<(), String> {
    read(file)?;
    check(code)?;
    std::fs::write(folder().join(file), code).map_err(|e| e.to_string())
}

fn check(code: &str) -> Result<(), String> {
    if code.len() as u64 > MAX_CODE { Err(format!("a shader can have {} KB at most", MAX_CODE >> 10)) } else { Ok(()) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_stay_in_the_folder() {
        for good in ["Silk.glsl", "my waves 2.frag", "a.b.glsl"] {
            assert!(valid(good), "{good}");
        }
        for bad in ["", ".glsl", ".hidden.glsl", "../x.glsl", "a/b.glsl", "a\\b.glsl", "x.txt", "glsl", "a\n.glsl"] {
            assert!(!valid(bad), "{bad}");
        }
    }

    #[test]
    fn a_new_one_replaces_none() {
        let data = std::env::temp_dir().join(format!("webde-shaders-{}", std::process::id()));
        let dir = folder_in(&data);
        assert_eq!(add_in(&dir, "Silk", "one").unwrap(), "Silk.glsl");
        assert_eq!(add_in(&dir, "Silk", "two").unwrap(), "Silk 2.glsl");
        assert_eq!(read_in(&dir, "Silk.glsl").unwrap(), "one");
        assert_eq!(add_in(&dir, "../../up", "x").unwrap(), "up.glsl", "named after it, but in the folder");
        assert_eq!(add_in(&dir, " . ", "x").unwrap(), "Shader.glsl");
        assert!(add_in(&dir, "Big", &"x".repeat(MAX_CODE as usize + 1)).is_err());
        assert!(read_in(&dir, "missing.glsl").is_err());
        let _ = std::fs::remove_dir_all(&data);
    }
}
