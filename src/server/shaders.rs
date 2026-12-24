//! Your own animated wallpapers: shaders, text files in
//! `~/.local/share/webde/shaders/`. The page writes them there ("Add a
//! shader…"), or you do; they're only text here, the browser draws them.
//!
//! One can take in other files (`#include "noise.glsl"`): those next to it,
//! next to the shader itself, or anywhere under the folder. It can also draw
//! with pictures and with other shaders' pictures (`#iChannel0 "noise.png"`,
//! `#iChannel1 "bufferA.glsl"`: as VS Code's Shader Toy has it). One made of
//! several files has a folder of its own there.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde_json::{Value as Json, json};

/// The files' endings: what editors and shader tools use.
const ENDINGS: [&str; 4] = ["glsl", "frag", "fs", "h"];
/// The pictures', those browsers have a decoder for.
const PICTURES: [&str; 4] = ["png", "jpg", "jpeg", "webp"];
/// The longest name made from one typed, in characters.
const MAX_NAME: usize = 60;
/// Bigger files are refused: the longest on shadertoy.com are far smaller.
const MAX_CODE: u64 = 256 << 10;
/// At most this many are listed.
const MAX_LISTED: usize = 500;
/// A shader takes in this many files at most (a whole library's are fewer).
const MAX_PARTS: usize = 100;
/// Folders in folders, at most.
const MAX_DEPTH: usize = 8;

/// Other files that belong to a shader: where they are, and their code.
pub type Parts = BTreeMap<String, String>;

fn folder() -> PathBuf {
    let data = std::env::var_os("XDG_DATA_HOME").map(PathBuf::from);
    folder_in(&data.unwrap_or_else(|| PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(".local/share")))
}

fn folder_in(data: &Path) -> PathBuf {
    data.join("webde/shaders")
}

/// Whether `file` names a shader's file.
pub fn valid(file: &str) -> bool {
    inside(file, &ENDINGS)
}

/// Whether it names a picture for one.
pub fn is_picture(file: &str) -> bool {
    inside(file, &PICTURES)
}

/// One in the folder or in one of its folders, nothing hidden, no way out.
fn inside(file: &str, endings: &[&str]) -> bool {
    let plain = |part: &str| !part.is_empty() && !part.starts_with('.') && !part.contains('\\') && !part.chars().any(char::is_control);
    file.split('/').count() <= MAX_DEPTH
        && file.split('/').all(plain)
        && file.rsplit_once('.').is_some_and(|(_, e)| endings.contains(&e.to_ascii_lowercase().as_str()))
}

/// Without its folder and ending.
fn name(file: &str) -> &str {
    let file = file.rsplit('/').next().unwrap_or(file);
    file.rsplit_once('.').map_or(file, |(n, _)| n)
}

/// Whether it's a whole shader, not only a part of others.
fn has_main(code: &str) -> bool {
    code.contains("mainImage") || code.split("void").skip(1).any(|c| c.trim_start().strip_prefix("main").is_some_and(|c| c.trim_start().starts_with('(')))
}

/// Those there are, also one folder down: each its name and file.
pub fn list() -> Json {
    list_in(&folder())
}

fn list_in(dir: &Path) -> Json {
    let entries = |dir: PathBuf| std::fs::read_dir(dir).into_iter().flatten().flatten().filter_map(|e| e.file_name().into_string().ok());
    let mut files: Vec<String> = Vec::new();
    for entry in entries(dir.to_path_buf()) {
        if dir.join(&entry).is_dir() {
            files.extend(entries(dir.join(&entry)).map(|f| format!("{entry}/{f}")));
        } else {
            files.push(entry);
        }
    }
    files.retain(|f| valid(f));
    files.sort_by_key(|f| name(f).to_lowercase());
    files.truncate(MAX_LISTED);
    let whole: Vec<(String, String)> = files.into_iter().filter_map(|f| read_in(dir, &f).ok().filter(|c| has_main(c)).map(|c| (f, c))).collect();
    // One that another one draws with isn't a wallpaper by itself.
    let used: Vec<String> = whole.iter().flat_map(|(f, code)| parts_in(dir, f, code).0.into_keys()).collect();
    whole.iter().filter(|(f, _)| !used.contains(f)).map(|(f, _)| json!({"name": name(f), "file": f})).collect()
}

/// A shader, the files it's made of, and the pictures it draws with.
pub fn read(file: &str) -> Result<(String, Parts, Vec<String>), String> {
    let dir = folder();
    let code = read_in(&dir, file)?;
    let (parts, pictures) = parts_in(&dir, file, &code);
    Ok((code, parts, pictures))
}

/// Where a picture is.
pub fn picture(file: &str) -> Option<PathBuf> {
    is_picture(file).then(|| folder().join(file))
}

/// Put a picture there, next to the shader that draws with it.
pub fn save_picture(file: &str, data: &[u8]) -> Result<(), String> {
    let path = picture(file).ok_or("not a name for a picture")?;
    if !path.parent().is_some_and(Path::is_dir) {
        return Err("this shader no longer exists".into());
    }
    std::fs::write(path, data).map_err(|e| e.to_string())
}

fn read_in(dir: &Path, file: &str) -> Result<String, String> {
    if !valid(file) {
        return Err("this file isn’t part of a shader".into());
    }
    let path = dir.join(file);
    // (Opening a pipe could wait forever.)
    let meta = std::fs::metadata(&path).map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.len() > MAX_CODE {
        return Err("this file isn’t part of a shader".into());
    }
    std::fs::read_to_string(&path).map_err(|e| e.to_string())
}

/// What `code` needs: the names in its `#include` and `#iChannel…` lines.
/// (Those in comments too; the page knows better, and doesn't miss any.)
fn needs(code: &str) -> impl Iterator<Item = &str> {
    code.lines().filter_map(|line| {
        let line = line.trim_start().strip_prefix('#')?.trim_start();
        if let Some(rest) = line.strip_prefix("include") {
            return rest.trim_start().strip_prefix(['"', '<'])?.split(['"', '>']).next();
        }
        // (Not its settings: `#iChannel0::WrapMode "Repeat"`.)
        let rest = line.strip_prefix("iChannel")?.trim_start_matches(|c: char| c.is_ascii_digit());
        let file = rest.trim_start().strip_prefix('"')?.split('"').next()?;
        Some(file.strip_prefix("file://").unwrap_or(file))
    })
}

/// `file` as seen from the folder `from` is in. (`..` doesn't lead out.)
fn beside(from: &str, file: &str) -> String {
    let mut parts: Vec<&str> = from.split('/').collect();
    parts.pop();
    for part in file.split('/') {
        match part {
            "" | "." => {}
            ".." => drop(parts.pop()),
            p => parts.push(p),
        }
    }
    parts.join("/")
}

/// The files `main` is made of, and the pictures. Missing ones are left out:
/// the page says so. (It looks for them in the same places: `files.ts`.)
fn parts_in(dir: &Path, main: &str, code: &str) -> (Parts, Vec<String>) {
    let (mut parts, mut pictures) = (Parts::new(), Vec::new());
    let mut next = vec![(main.to_string(), code.to_string())];
    while let Some((from, code)) = next.pop() {
        for file in needs(&code) {
            let places = [beside(&from, file), beside(main, file), beside("", file)];
            if places.iter().any(|p| p == main) || parts.len() + pictures.len() >= MAX_PARTS {
                continue;
            }
            if let Some(place) = places.iter().find(|p| is_picture(p) && dir.join(p).is_file()) {
                if !pictures.contains(place) {
                    pictures.push(place.clone());
                }
            } else if let Some((place, code)) = places.into_iter().find_map(|p| read_in(dir, &p).ok().map(|c| (p, c)))
                && parts.insert(place.clone(), code.clone()).is_none()
            {
                next.push((place, code));
            }
        }
    }
    (parts, pictures)
}

/// A new one: which file. It's named after it; with `parts` (as seen from it),
/// or pictures to come, it gets a folder.
pub fn add(name: &str, code: &str, parts: &Parts, pictures: bool) -> Result<String, String> {
    add_in(&folder(), name, code, parts, pictures)
}

fn add_in(dir: &Path, name: &str, code: &str, parts: &Parts, pictures: bool) -> Result<String, String> {
    use std::io::Write;
    check(code, parts)?;
    std::fs::create_dir_all(dir).map_err(|e| format!("can't make {}: {e}", dir.display()))?;
    let name: String = name.chars().map(|c| if c.is_control() || matches!(c, '/' | '\\') { ' ' } else { c }).take(MAX_NAME).collect();
    let name = match name.trim_start_matches(|c: char| c == '.' || c.is_whitespace()).trim_end() {
        "" => "Shader",
        n => n,
    };
    // One that's there isn't replaced: the name gets a number.
    for n in 1..1000 {
        let name = if n == 1 { name.to_string() } else { format!("{name} {n}") };
        let made = if parts.is_empty() && !pictures {
            let file = format!("{name}.glsl");
            std::fs::File::create_new(dir.join(&file)).and_then(|mut f| f.write_all(code.as_bytes())).map(|()| file)
        } else {
            let main = [name.as_str(), "main", "shader main"].map(|n| format!("{n}.glsl")).into_iter().find(|f| !parts.contains_key(f));
            let main = main.ok_or("two files have the same name")?;
            let own = dir.join(&name);
            std::fs::create_dir(&own).and_then(|()| write_parts(&own, parts)).and_then(|()| std::fs::write(own.join(&main), code)).map(|()| format!("{name}/{main}"))
        };
        match made {
            Ok(file) => return Ok(file),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e.to_string()),
        }
    }
    Err("too many shaders have this name".into())
}

/// Change one that's there, and the `parts` given.
pub fn save(file: &str, code: &str, parts: &Parts) -> Result<(), String> {
    let dir = folder();
    read_in(&dir, file)?;
    check(code, parts)?;
    if parts.contains_key(file) {
        return Err("two files have the same name".into());
    }
    write_parts(&dir, parts).and_then(|()| std::fs::write(dir.join(file), code)).map_err(|e| e.to_string())
}

fn write_parts(dir: &Path, parts: &Parts) -> std::io::Result<()> {
    for (file, code) in parts {
        let path = dir.join(file);
        if let Some(folder) = path.parent() {
            std::fs::create_dir_all(folder)?;
        }
        std::fs::write(path, code)?;
    }
    Ok(())
}

/// Before anything is written: the files' names and sizes.
fn check(code: &str, parts: &Parts) -> Result<(), String> {
    if parts.len() > MAX_PARTS {
        return Err(format!("a shader can have at most {MAX_PARTS} files"));
    }
    if let Some(file) = parts.keys().find(|f| !valid(f)) {
        return Err(format!("“{file}” isn’t a valid name for a shader file"));
    }
    if parts.values().map(String::as_str).chain([code]).any(|c| c.len() as u64 > MAX_CODE) {
        return Err(format!("a shader file can be at most {} KB", MAX_CODE >> 10));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A folder of the test's own, and it deleted afterwards.
    fn with_folder(name: &str, test: impl FnOnce(&Path)) {
        let data = std::env::temp_dir().join(format!("webde-shaders-{name}-{}", std::process::id()));
        test(&folder_in(&data));
        let _ = std::fs::remove_dir_all(&data);
    }

    fn parts(files: &[(&str, &str)]) -> Parts {
        files.iter().map(|(f, c)| (f.to_string(), c.to_string())).collect()
    }

    #[test]
    fn files_stay_in_the_folder() {
        for good in ["Silk.glsl", "my waves 2.frag", "a.b.glsl", "lygia/math/mod.glsl"] {
            assert!(valid(good), "{good}");
        }
        for bad in ["", ".glsl", ".hidden.glsl", "../x.glsl", "a/../b.glsl", "/a.glsl", "a//b.glsl", ".git/b.glsl", "a\\b.glsl", "x.txt", "glsl", "a\n.glsl"] {
            assert!(!valid(bad), "{bad}");
        }
        assert_eq!(beside("a/b.glsl", "../../../c.glsl"), "c.glsl");
        assert_eq!(beside("a/b.glsl", "./d/e.glsl"), "a/d/e.glsl");
    }

    #[test]
    fn a_new_one_replaces_none() {
        with_folder("new", |dir| {
            let none = Parts::new();
            assert_eq!(add_in(dir, "Silk", "one", &none, false).unwrap(), "Silk.glsl");
            assert_eq!(add_in(dir, "Silk", "two", &none, false).unwrap(), "Silk 2.glsl");
            assert_eq!(read_in(dir, "Silk.glsl").unwrap(), "one");
            assert_eq!(add_in(dir, "../../up", "x", &none, false).unwrap(), "up.glsl", "named after it, but in the folder");
            assert_eq!(add_in(dir, " . ", "x", &none, false).unwrap(), "Shader.glsl");
            assert!(add_in(dir, "Big", &"x".repeat(MAX_CODE as usize + 1), &none, false).is_err());
            assert!(read_in(dir, "missing.glsl").is_err());

            let two = parts(&[("lib/noise.glsl", "n")]);
            assert_eq!(add_in(dir, "Two", "t", &two, false).unwrap(), "Two/Two.glsl");
            assert_eq!(add_in(dir, "Two", "t", &two, false).unwrap(), "Two 2/Two 2.glsl");
            assert_eq!(read_in(dir, "Two/lib/noise.glsl").unwrap(), "n");
            assert!(add_in(dir, "Out", "t", &parts(&[("../out.glsl", "")]), false).is_err());
            assert!(!dir.join("Out").exists(), "nothing is written then");
        });
    }

    #[test]
    fn what_one_takes_in() {
        with_folder("parts", |dir| {
            let main = "#include \"noise.glsl\"\n  # include <shared/hash.glsl>\n#include \"gone.glsl\"\n#include \"../../../etc/passwd\"\nvoid main() {}";
            write_parts(dir, &parts(&[
                ("Two/Two.glsl", main),
                ("Two/noise.glsl", "#include \"hash.glsl\"\n#include \"Two.glsl\""),
                ("Two/hash.glsl", "its own"),
                ("shared/hash.glsl", "#include \"more.glsl\""),
                ("shared/more.glsl", "#include \"hash.glsl\""),
                ("noise.glsl", "another's"),
            ])).unwrap();
            let (found, _) = parts_in(dir, "Two/Two.glsl", main);
            assert_eq!(found.keys().collect::<Vec<_>>(), ["Two/hash.glsl", "Two/noise.glsl", "shared/hash.glsl", "shared/more.glsl"]);
            assert_eq!(list_in(dir), json!([{"name": "Two", "file": "Two/Two.glsl"}]), "parts aren't shaders");
        });
    }

    #[test]
    fn what_one_draws_with() {
        with_folder("channels", |dir| {
            let main = "#iChannel0 \"file://bufferA.glsl\"\n#iChannel1 \"Noise.PNG\"\n#iChannel1::WrapMode \"Repeat\"\n#iChannel2 \"https://example.com/a.png\"\nvoid mainImage() {}";
            write_parts(dir, &parts(&[("Fire/Fire.glsl", main), ("Fire/bufferA.glsl", "#iChannel0 \"self\"\n#iChannel1 \"Noise.PNG\"\nvoid mainImage() {}"), ("Fire/Noise.PNG", "")])).unwrap();
            let (found, pictures) = parts_in(dir, "Fire/Fire.glsl", main);
            assert_eq!(found.into_keys().collect::<Vec<_>>(), ["Fire/bufferA.glsl"]);
            assert_eq!(pictures, ["Fire/Noise.PNG"]);
            assert_eq!(list_in(dir), json!([{"name": "Fire", "file": "Fire/Fire.glsl"}]), "a pass isn't a shader");
            assert_eq!(add_in(dir, "Lone", "x", &Parts::new(), true).unwrap(), "Lone/Lone.glsl", "a folder for the pictures to come");
        });
    }
}
