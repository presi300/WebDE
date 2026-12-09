//! Embeds the web client in the binary.
//!
//! The web client is two npm workspaces in `web/`: the client library
//! (`packages/client`) and the default shell built on it (`packages/shell`,
//! a Vite + React app). The shell's build output
//! (`web/packages/shell/dist`) is embedded; it's rebuilt here (with npm,
//! from the devshell) when its sources are newer. Packagers build it
//! separately and point `WEBDE_WEB_DIST` at the output (no npm here then).

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::SystemTime;

fn newest(path: &Path) -> Option<SystemTime> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_dir() {
        return meta.modified().ok();
    }
    std::fs::read_dir(path).ok()?.flatten().filter_map(|e| newest(&e.path())).max()
}

fn files(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let p = e.path();
        if p.is_dir() {
            files(&p, out);
        } else {
            out.push(p);
        }
    }
}

fn mime(p: &Path) -> &'static str {
    match p.extension().and_then(|e| e.to_str()).unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json",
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

fn run(cmd: &mut Command) {
    let status = cmd.status().unwrap_or_else(|e| {
        panic!("can't run {cmd:?} ({e}); building the web client needs Node.js and npm (run `nix develop`)")
    });
    assert!(status.success(), "{cmd:?} failed");
}

fn main() {
    // Identifies this build (sessions outlive upgrades; the client points
    // out sessions still running an older build).
    let t = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap().as_secs();
    println!("cargo:rustc-env=WEBDE_BUILD={}-{t:x}", std::env::var("CARGO_PKG_VERSION").unwrap());
    println!("cargo:rerun-if-env-changed=WEBDE_WEB_DIST");
    let web = Path::new("web");
    let prebuilt = std::env::var_os("WEBDE_WEB_DIST").map(PathBuf::from);
    let dist = prebuilt.clone().unwrap_or_else(|| web.join("packages/shell/dist"));
    // Not whole package folders: the output is inside one.
    let sources = [
        "package.json", "package-lock.json", "tsconfig.base.json",
        "packages/client/package.json", "packages/client/tsconfig.json", "packages/client/src",
        "packages/shell/package.json", "packages/shell/tsconfig.json", "packages/shell/src",
        "packages/shell/index.html", "packages/shell/vite.config.ts",
    ];
    for s in sources {
        println!("cargo:rerun-if-changed=web/{s}");
    }
    println!("cargo:rerun-if-changed=web/packages/shell/dist");
    // A new build id whenever the program changes.
    println!("cargo:rerun-if-changed=src");
    println!("cargo:rerun-if-env-changed=WEBDE_SKIP_WEB_BUILD");

    let src_time = sources.iter().filter_map(|s| newest(&web.join(s))).max();
    let stale = match (newest(&dist), src_time) {
        (None, _) => true,
        (Some(d), Some(s)) => s > d,
        _ => false,
    };
    if stale && prebuilt.is_none() && std::env::var_os("WEBDE_SKIP_WEB_BUILD").is_none() {
        if !web.join("node_modules").is_dir() {
            run(Command::new("npm").args(["ci", "--no-audit", "--no-fund"]).current_dir(web));
        }
        run(Command::new("npm").args(["run", "build"]).current_dir(web));
    }

    let mut list = Vec::new();
    files(&dist, &mut list);
    list.sort();
    let mut code = String::from("pub fn get(path: &str) -> Option<(&'static str, &'static [u8])> {\n    match path {\n");
    for f in &list {
        let rel = f.strip_prefix(&dist).unwrap().to_string_lossy().replace('\\', "/");
        let abs = std::fs::canonicalize(f).unwrap();
        code.push_str(&format!("        {:?} => Some(({:?}, include_bytes!({:?}))),\n", format!("/{rel}"), mime(f), abs));
    }
    code.push_str("        _ => None,\n    }\n}\n");
    std::fs::write(PathBuf::from(std::env::var("OUT_DIR").unwrap()).join("assets.rs"), code).unwrap();
}
