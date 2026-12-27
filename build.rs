//! Embeds the web client in the binary.
//!
//! The web client is npm workspaces in `web/`: the client library
//! (`packages/client`), the components (`packages/kit`) and the default shell
//! built on them (`packages/shell`, a Vite + React app). The shell's build output
//! (`web/packages/shell/dist`) is embedded; it's rebuilt here (with npm,
//! from the devshell) when its sources are newer. Packagers build it
//! separately and point `WEBDE_WEB_DIST` at the output (no npm here then).
//! Without the `embedded-shell` feature nothing is built or embedded: the
//! server then serves a shell from `shell_dir`.
//!
//! Also compiles the shader for Vulkan's video encoder, and collects the licences of the libraries in the program (build/licences.rs).

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::SystemTime;

#[path = "build/licences.rs"]
mod licences;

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

fn run(cmd: &mut Command) {
    let status = cmd.status().unwrap_or_else(|e| {
        panic!("can't run {cmd:?} ({e}); building the web client needs Node.js and npm (run `nix develop`)")
    });
    assert!(status.success(), "{cmd:?} failed");
}

/// The commit built, with `+changes` if files git tracks were changed since:
/// from git, or from `WEBDE_REV` (Nix builds have no .git: the flake passes
/// its revision, `-dirty` for uncommitted changes). `unknown` without either.
fn revision() -> String {
    println!("cargo:rerun-if-env-changed=WEBDE_REV");
    if let Ok(rev) = std::env::var("WEBDE_REV") {
        return match rev.strip_suffix("-dirty") {
            Some(r) => format!("{r}+changes"),
            None => rev,
        };
    }
    // A commit or checkout writes here; changed files rerun this anyway (below).
    println!("cargo:rerun-if-changed=.git/logs/HEAD");
    let git = |args: &[&str]| Command::new("git").args(args).output().ok().filter(|o| o.status.success()).map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string());
    let Some(rev) = git(&["rev-parse", "--short=7", "HEAD"]) else { return "unknown".into() };
    let changed = git(&["status", "--porcelain", "--untracked-files=no"]).is_some_and(|s| !s.is_empty());
    if changed { format!("{rev}+changes") } else { rev }
}

/// `secs` since 1970 as `YYYY-MM-DD HH:MM` UTC (Howard Hinnant's algorithm).
fn utc(secs: u64) -> String {
    let (days, rest) = (secs / 86400, secs % 86400);
    let z = days as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02} {:02}:{:02}", rest / 3600, rest % 3600 / 60)
}

/// The colour conversion for Vulkan's video encoder (src/picture/nv12.wgsl), as
/// Vulkan takes it.
fn shader() {
    let path = "src/picture/nv12.wgsl";
    let source = std::fs::read_to_string(path).unwrap();
    let module = naga::front::wgsl::parse_str(&source).unwrap_or_else(|e| panic!("{path}: {}", e.emit_to_string(&source)));
    let capabilities = naga::valid::Capabilities::IMMEDIATES;
    let info = naga::valid::Validator::new(naga::valid::ValidationFlags::all(), capabilities).validate(&module).unwrap_or_else(|e| panic!("{path}: {e:?}"));
    let words = naga::back::spv::write_vec(&module, &info, &Default::default(), None).unwrap_or_else(|e| panic!("{path}: {e}"));
    let bytes: Vec<u8> = words.iter().flat_map(|w| w.to_ne_bytes()).collect();
    std::fs::write(Path::new(&std::env::var_os("OUT_DIR").unwrap()).join("nv12.spv"), bytes).unwrap();
}

fn main() {
    shader();
    // FFmpeg's Vulkan device says how its queues were made from 9.0 on.
    println!("cargo:rustc-check-cfg=cfg(ffmpeg_queue_flags)");
    if std::env::var_os("DEP_FFMPEG_FFMPEG_9_0").is_some_and(|v| v == "true") {
        println!("cargo:rustc-cfg=ffmpeg_queue_flags");
    }
    // Identifies this build: which commit, and when it was built (sessions
    // outlive upgrades; the client points out sessions still running an
    // older build, and the page and `--version` say which this is).
    let t = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap().as_secs();
    let version = std::env::var("CARGO_PKG_VERSION").unwrap();
    let rev = revision();
    println!("cargo:rustc-env=WEBDE_BUILD={version}-{rev}-{t:x}");
    println!("cargo:rustc-env=WEBDE_BUILD_TEXT={version} ({rev}, built {} UTC)", utc(t));
    println!("cargo:rerun-if-changed=build");
    println!("cargo:rerun-if-changed=Cargo.lock");
    let folder = PathBuf::from(std::env::var("OUT_DIR").unwrap());
    std::fs::write(folder.join("licences.txt"), licences::text(Path::new("src/wayland/protocol"))).unwrap();
    println!("cargo:rerun-if-env-changed=WEBDE_WEB_DIST");
    let out = folder.join("assets.rs");
    if std::env::var_os("CARGO_FEATURE_EMBEDDED_SHELL").is_none() {
        std::fs::write(out, "pub const EMBEDDED: bool = false;\npub fn get(_path: &str) -> Option<&'static [u8]> {\n    None\n}\n").unwrap();
        return;
    }
    let web = Path::new("web");
    let prebuilt = std::env::var_os("WEBDE_WEB_DIST").map(PathBuf::from);
    let dist = prebuilt.clone().unwrap_or_else(|| web.join("packages/shell/dist"));
    // Not whole package folders: the output is inside one.
    let sources = [
        "package.json", "package-lock.json", "tsconfig.base.json",
        "packages/client/package.json", "packages/client/tsconfig.json", "packages/client/src",
        "packages/kit/package.json", "packages/kit/tsconfig.json", "packages/kit/src",
        "packages/shell/package.json", "packages/shell/tsconfig.json", "packages/shell/src", "packages/shell/public",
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
    let mut code = String::from("pub const EMBEDDED: bool = true;\npub fn get(path: &str) -> Option<&'static [u8]> {\n    match path {\n");
    for f in &list {
        let rel = f.strip_prefix(&dist).unwrap().to_string_lossy().replace('\\', "/");
        let abs = std::fs::canonicalize(f).unwrap();
        code.push_str(&format!("        {:?} => Some(include_bytes!({:?})),\n", format!("/{rel}"), abs));
    }
    code.push_str("        _ => None,\n    }\n}\n");
    std::fs::write(out, code).unwrap();
}
