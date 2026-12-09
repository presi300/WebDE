//! Apps that run once per user (per profile), whatever the display, found
//! running outside WebDE.
//!
//! Browsers (Chromium and its kin, Firefox), Electron apps (VS Code,
//! Discord…) and Steam hand a second launch over to the copy already
//! running, which opens the window on *its* display. Started in a session
//! while it runs on the host's own desktop, such an app's window appears
//! on the host. The page asks first instead (close it there, or use a
//! separate profile).

use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// How long a scan's answer is reused: every tab asks every few seconds.
const CACHE_TIME: Duration = Duration::from_secs(3);

fn base(p: &str) -> &str {
    p.rsplit('/').next().unwrap_or(p)
}

/// A single-instance app's main process outside WebDE: (pid, name).
/// `apps`: the program names to look for (lower case).
fn scan(dir: &Path, apps: &[String]) -> Vec<(i32, String)> {
    if apps.is_empty() {
        return Vec::new();
    }
    let sessions = crate::sessions::list(dir);
    let marks: Vec<Vec<u8>> = sessions
        .iter()
        .flat_map(|s| {
            let mut m = vec![format!("DBUS_SESSION_BUS_ADDRESS=unix:path={}", dir.join(format!("{}.bus", s.meta.id)).display()).into_bytes()];
            if let Some(r) = &s.run {
                m.push(format!("WAYLAND_DISPLAY={}", r.wayland_display).into_bytes());
            }
            m
        })
        .collect();
    // SAFETY: getuid has no preconditions.
    let uid = unsafe { libc::getuid() };
    let mut out = Vec::new();
    let Ok(rd) = std::fs::read_dir("/proc") else { return out };
    for e in rd.flatten() {
        let Some(pid) = e.file_name().to_str().and_then(|s| s.parse::<i32>().ok()) else { continue };
        use std::os::unix::fs::MetadataExt;
        if e.metadata().map(|m| m.uid()).ok() != Some(uid) {
            continue;
        }
        let Ok(cmdline) = std::fs::read(format!("/proc/{pid}/cmdline")) else { continue };
        // Chromium rewrites its title: argv[0] can be the whole command
        // line, spaces and all. The executable's name is surer.
        let cmd = String::from_utf8_lossy(&cmdline).replace('\0', " ");
        let argv0 = cmd.split(' ').next().unwrap_or("");
        let exe = std::fs::read_link(format!("/proc/{pid}/exe")).map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
        let Some(name) = [base(&exe), base(argv0)].into_iter().map(str::to_lowercase).find(|n| apps.contains(n)) else { continue };
        // Helper processes (renderers, zygotes, GPU) go with the main one.
        if cmd.contains(" --type=") {
            continue;
        }
        let Ok(env) = std::fs::read(format!("/proc/{pid}/environ")) else { continue };
        if env.split(|&b| b == 0).any(|v| marks.iter().any(|m| v == m.as_slice())) {
            continue; // in a WebDE session
        }
        out.push((pid, name));
    }
    out
}

static CACHE: Mutex<Option<(Instant, Vec<String>)>> = Mutex::new(None);

/// Names of single-instance apps running outside WebDE (cached briefly).
pub fn running(dir: &Path, apps: &[String]) -> Vec<String> {
    let mut c = CACHE.lock().unwrap();
    if let Some((at, names)) = c.as_ref()
        && at.elapsed() < CACHE_TIME {
        return names.clone();
    }
    let mut names: Vec<String> = scan(dir, apps).into_iter().map(|(_, n)| n).collect();
    names.sort();
    names.dedup();
    *c = Some((Instant::now(), names.clone()));
    names
}

/// Ask those apps outside WebDE to quit (SIGTERM: browsers save their
/// tabs and exit as when closed).
pub fn close(dir: &Path, apps: &[String], names: &[String]) -> usize {
    let mut n = 0;
    for (pid, name) in scan(dir, apps) {
        if names.iter().any(|m| m.eq_ignore_ascii_case(&name)) {
            tracing::info!("asking {name} ({pid}) outside WebDE to quit");
            // SAFETY: plain kill(2) on a process of ours we just found.
            unsafe { libc::kill(pid, libc::SIGTERM) };
            n += 1;
        }
    }
    *CACHE.lock().unwrap() = None;
    n
}
