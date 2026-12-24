//! The licences of the libraries built into the program, as one text
//! (`webde --licences`, Settings → About): most ask for their notice to go
//! along with the program. From what cargo really links in, so a new
//! dependency is in it by itself.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::Path;
use std::process::Command;

use serde_json::Value;

const MIT: &str = "Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the \"Software\"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED \"AS IS\", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.";

const WTFPL: &str = "DO WHAT THE FUCK YOU WANT TO PUBLIC LICENSE, Version 2: You just DO WHAT THE FUCK YOU WANT TO.";

const RULE: &str = "--------------------------------------------------------------------------------";

/// The text. `own`: a folder with Wayland protocols of others that are in
/// this project.
pub fn text(own: &Path) -> String {
    let metadata = metadata();
    let packages: HashMap<&str, &Value> = list(&metadata["packages"]).map(|p| (word(&p["id"]), p)).collect();
    // Who has each text: many have the very same one.
    let mut texts: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut overview = Vec::new();
    for p in linked(&metadata, &packages) {
        let (name, version) = (word(&p["name"]), word(&p["version"]));
        // (Ours are under WebDE's own.)
        if p["source"].is_null() && name.starts_with("webde") {
            continue;
        }
        let licence = p["license"].as_str().unwrap_or("its own");
        overview.push(format!("{name} {version}: {licence}{}", p["repository"].as_str().map(|r| format!(", {r}")).unwrap_or_default()));
        let mut found = Vec::new();
        notices(Path::new(word(&p["manifest_path"])).parent().unwrap(), &mut found);
        if found.iter().all(|(whole, _)| !whole) {
            found.push((true, usual(name, licence, p)));
        }
        for (_, t) in found {
            texts.entry(t).or_default().insert(format!("{name} {version}"));
        }
    }
    let mut protocols = Vec::new();
    notices(own, &mut protocols);
    for (_, t) in protocols {
        texts.entry(t).or_default().insert("Wayland protocols".into());
    }
    texts.entry(format!("Copyright (c) The Rust Project Contributors\n\n{MIT}")).or_default().insert("Rust's standard library".into());
    overview.sort();

    let mut out = format!("Libraries built into WebDE\n\n{}\nRust's standard library: MIT OR Apache-2.0, https://github.com/rust-lang/rust\n", overview.join("\n"));
    for (t, who) in &texts {
        out += &format!("\n{RULE}\n{}:\n\n{t}\n", who.iter().map(String::as_str).collect::<Vec<_>>().join(", "));
    }
    out
}

fn metadata() -> Value {
    let env = |name| std::env::var(name).unwrap();
    let mut cargo = Command::new(env("CARGO"));
    // The features this build has don't matter: none adds a library.
    cargo.args(["metadata", "--format-version", "1", "--locked", "--filter-platform", &env("TARGET")]);
    let out = cargo.output().unwrap_or_else(|e| panic!("can't run {cargo:?}: {e}"));
    assert!(out.status.success(), "{cargo:?} failed: {}", String::from_utf8_lossy(&out.stderr));
    serde_json::from_slice(&out.stdout).expect("cargo metadata's answer")
}

fn list(v: &Value) -> impl Iterator<Item = &Value> {
    v.as_array().into_iter().flatten()
}

fn word(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}

/// The packages in the program: not those only used to build or test it, nor
/// macros, which run while it's built.
fn linked<'a>(metadata: &'a Value, packages: &HashMap<&'a str, &'a Value>) -> Vec<&'a Value> {
    let nodes: HashMap<&str, &Value> = list(&metadata["resolve"]["nodes"]).map(|n| (word(&n["id"]), n)).collect();
    let is_macro = |id: &str| list(&packages[id]["targets"]).any(|t| list(&t["kind"]).any(|k| k == "proc-macro"));
    let mut seen = BTreeSet::new();
    let mut next = vec![word(&metadata["resolve"]["root"])];
    while let Some(id) = next.pop() {
        if seen.insert(id) {
            // (A plain dependency's kind is null.)
            next.extend(list(&nodes[id]["deps"]).filter(|d| list(&d["dep_kinds"]).any(|k| k["kind"].is_null())).map(|d| word(&d["pkg"])).filter(|id| !is_macro(id)));
        }
    }
    seen.iter().map(|id| packages[id]).collect()
}

/// The licences in a folder, also of what a library brings along in folders
/// of its own (libwebp, libjpeg-turbo), and the notices in Wayland protocols
/// (code is made from those). With each, whether it's a licence's file.
fn notices(folder: &Path, out: &mut Vec<(bool, String)>) {
    let Ok(entries) = std::fs::read_dir(folder) else { return };
    let mut entries: Vec<_> = entries.flatten().map(|e| e.path()).collect();
    entries.sort();
    for path in entries {
        let name = path.file_name().unwrap().to_string_lossy().to_lowercase();
        if path.is_dir() {
            notices(&path, out);
            continue;
        }
        let read = || std::fs::read(&path).map(|b| String::from_utf8_lossy(&b).replace("\r\n", "\n")).unwrap_or_default();
        let named = ["licen", "copying", "notice", "unlicense", "copyright", "patents", "readme.ijg"].iter().any(|n| name.starts_with(n));
        if named && ![".rs", ".rtf", ".h", ".c", ".html"].iter().any(|e| name.ends_with(e)) {
            out.push((true, read().trim().to_string()));
        } else if name.ends_with(".xml")
            && let Some((notice, _)) = read().split_once("<copyright>").and_then(|(_, r)| r.split_once("</copyright>")) {
            // (Indented and wrapped in many ways.)
            let paragraphs: Vec<String> = notice.replace("<![CDATA[", "").replace("]]>", "").trim().lines().map(|l| l.trim().to_string()).collect();
            out.push((false, paragraphs.join("\n")));
        }
    }
}

/// The licence of a library that names one but doesn't bring its text.
fn usual(name: &str, licence: &str, package: &Value) -> String {
    if licence.contains("MIT") {
        let authors: Vec<&str> = list(&package["authors"]).map(|a| word(a).split(" <").next().unwrap()).collect();
        let who = if authors.is_empty() { format!("the authors of {name}") } else { authors.join(", ") };
        format!("Copyright (c) {who}\n\n{MIT}")
    } else if licence == "WTFPL" {
        WTFPL.into()
    } else {
        panic!("{name} comes without the text of its licence ({licence}): add what to say to build/licences.rs");
    }
}
