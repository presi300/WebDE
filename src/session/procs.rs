//! The session's running apps, including ones without windows.
//!
//! A process belongs to the session if its environment points at the
//! session's Wayland socket or private D-Bus bus. That follows apps through
//! double forks and daemonizing, which a parent/child walk wouldn't. The
//! processes are grouped by app (the topmost process of each tree), and
//! matched to windows by pid.

use std::collections::{HashMap, HashSet};

use serde_json::{Value as Json, json};
use smithay::reexports::wayland_server::Resource;

use crate::session::state::{State, Win, WinKind};

struct Proc {
    ppid: i32,
    comm: String,
    argv0: String,
    rss_kb: u64,
    /// A Flatpak app's id (its sandbox says so).
    flatpak: Option<String>,
}

fn read_proc(pid: i32) -> Option<Proc> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    // "pid (comm) state ppid …"; comm may contain spaces and parens.
    let open = stat.find('(')?;
    let close = stat.rfind(')')?;
    let comm = stat[open + 1..close].to_string();
    let rest: Vec<&str> = stat[close + 2..].split(' ').collect();
    if rest.first() == Some(&"Z") {
        return None;
    }
    let ppid = rest.get(1)?.parse().ok()?;
    let cmdline = std::fs::read(format!("/proc/{pid}/cmdline")).unwrap_or_default();
    let argv0 = cmdline.split(|&b| b == 0).next().map(|a| String::from_utf8_lossy(a).into_owned()).unwrap_or_default();
    let pages: u64 = std::fs::read_to_string(format!("/proc/{pid}/statm"))
        .ok()
        .and_then(|s| s.split(' ').nth(1).and_then(|v| v.parse().ok()))
        .unwrap_or(0);
    // SAFETY: sysconf has no preconditions.
    let page_kb = (unsafe { libc::sysconf(libc::_SC_PAGESIZE) }.max(4096) / 1024) as u64;
    Some(Proc { ppid, comm, argv0, rss_kb: pages * page_kb, flatpak: None })
}

/// The session's processes (not WebDE's own helpers): those it started,
/// those that own one of its windows, those whose environment names the
/// session's Wayland socket or bus, and their descendants. (Electron apps
/// write their process title over their environment, so it names nothing:
/// VS Code was only found by its window.) (Sandboxes rewrite the environment: `flatpak run`
/// becomes bwrap in the process WebDE started, with an environment that
/// names neither, and the app inside may name the socket otherwise. Without
/// the started one, the app inside would count as the top of its tree, and
/// its command line, which only works inside the sandbox, would be what's
/// saved to restore it.)
fn session_procs(state: &State) -> HashMap<i32, Proc> {
    let mut marks = vec![format!("WAYLAND_DISPLAY={}", state.socket_name).into_bytes()];
    if let Some(bus) = &state.bus {
        marks.push(format!("DBUS_SESSION_BUS_ADDRESS={}", bus.address).into_bytes());
    }
    let me = std::process::id() as i32;
    let helpers: HashSet<i32> = state.bus.as_ref().map(|b| b.pid() as i32).into_iter().collect();
    let started: HashSet<i32> = state.launched.borrow().keys().copied().collect();
    let owners: HashSet<i32> = windows_by_pid(state).into_keys().collect();
    // SAFETY: getuid has no preconditions.
    let uid = unsafe { libc::getuid() };
    let mut all: HashMap<i32, (Proc, bool)> = HashMap::new();
    let Ok(dir) = std::fs::read_dir("/proc") else { return HashMap::new() };
    for e in dir.flatten() {
        let Some(pid) = e.file_name().to_str().and_then(|s| s.parse::<i32>().ok()) else { continue };
        if pid == me || helpers.contains(&pid) {
            continue;
        }
        use std::os::unix::fs::MetadataExt;
        if e.metadata().map(|m| m.uid()).ok() != Some(uid) {
            continue;
        }
        let env = std::fs::read(format!("/proc/{pid}/environ")).unwrap_or_default();
        let Some(mut p) = read_proc(pid) else { continue };
        // One it started is still its child (a pid used again by another
        // process isn't).
        let marked = (started.contains(&pid) && p.ppid == me) || owners.contains(&pid) || env.split(|&b| b == 0).any(|v| marks.iter().any(|m| v == m.as_slice()));
        if p.comm == "Xwayland" {
            continue;
        }
        p.flatpak = env.split(|&b| b == 0).find_map(|v| v.strip_prefix(b"FLATPAK_ID=")).map(|v| String::from_utf8_lossy(v).into_owned());
        all.insert(pid, (p, marked));
    }
    // Descendants of members are members.
    let mut member: HashMap<i32, bool> = HashMap::new();
    fn is_member(pid: i32, all: &HashMap<i32, (Proc, bool)>, memo: &mut HashMap<i32, bool>, depth: u32) -> bool {
        if let Some(&m) = memo.get(&pid) {
            return m;
        }
        let m = match all.get(&pid) {
            Some((_, true)) => true,
            Some((p, false)) if depth < 64 => is_member(p.ppid, all, memo, depth + 1),
            _ => false,
        };
        memo.insert(pid, m);
        m
    }
    let pids: Vec<i32> = all.keys().copied().collect();
    for pid in pids {
        is_member(pid, &all, &mut member, 0);
    }
    all.into_iter().filter(|(pid, _)| member.get(pid) == Some(&true)).map(|(pid, (p, _))| (pid, p)).collect()
}

/// App (root pid) → its processes.
fn groups(procs: &HashMap<i32, Proc>) -> HashMap<i32, Vec<i32>> {
    let mut g: HashMap<i32, Vec<i32>> = HashMap::new();
    for &pid in procs.keys() {
        let mut root = pid;
        let mut seen = 0;
        while let Some(p) = procs.get(&root) {
            if !procs.contains_key(&p.ppid) || seen > 64 {
                break;
            }
            root = p.ppid;
            seen += 1;
        }
        g.entry(root).or_default().push(pid);
    }
    g
}

impl State {
    /// The process a window belongs to (as the app says, for X11's).
    pub fn pid_of(&self, w: &Win) -> Option<i32> {
        match &w.kind {
            WinKind::X11(x) => x.pid().map(|p| p as i32),
            _ => self.dh.get_client(w.wl.id()).ok().and_then(|c| c.get_credentials(&self.dh).ok()).map(|c| c.pid),
        }
    }
}

/// Windows by the pid of the process that owns them.
pub fn windows_by_pid(state: &State) -> HashMap<i32, Vec<(u32, String, String)>> {
    let mut m: HashMap<i32, Vec<(u32, String, String)>> = HashMap::new();
    for w in &state.windows {
        let (title, app) = match &w.kind {
            WinKind::Toplevel(t) => crate::session::state::toplevel_title(t),
            WinKind::X11(x) if !x.is_override_redirect() => (x.title(), x.class()),
            _ => continue,
        };
        if let Some(pid) = state.pid_of(w) {
            m.entry(pid).or_default().push((w.id, title, app));
        }
    }
    m
}

fn base(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

const SHELLS: &[&str] = &["sh", "bash", "dash", "zsh", "fish"];

/// The session's apps for the browser.
pub fn list(state: &State) -> Json {
    let procs = session_procs(state);
    let wins = windows_by_pid(state);
    let mut apps = Vec::new();
    for (root, pids) in groups(&procs) {
        let mut windows: Vec<Json> = Vec::new();
        let mut app_id = String::new();
        for pid in &pids {
            for (id, title, app) in wins.get(pid).into_iter().flatten() {
                windows.push(json!({"id": id, "title": title}));
                if app_id.is_empty() {
                    app_id = app.clone();
                }
            }
        }
        // Name it after the first process that isn't a launcher shell.
        let mut name_pid = root;
        while SHELLS.contains(&procs[&name_pid].comm.as_str()) {
            let Some(child) = pids.iter().filter(|&&p| procs[&p].ppid == name_pid).min() else { break };
            name_pid = *child;
        }
        let p = &procs[&name_pid];
        let mut exe = if p.argv0.is_empty() { p.comm.clone() } else { base(&p.argv0).to_string() };
        // A Flatpak app: its id says more than "flatpak" or "bwrap".
        let flatpak = pids.iter().find_map(|q| procs[q].flatpak.clone());
        if let Some(id) = &flatpak
            && (matches!(exe.as_str(), "flatpak" | "bwrap" | "flatpak-bwrap") || app_id.is_empty()) {
            exe = id.clone();
        }
        let name = if !app_id.is_empty() { app_id.clone() } else { exe.clone() };
        let rss: u64 = pids.iter().map(|p| procs[p].rss_kb).sum();
        apps.push(json!({
            "pid": root,
            "name": name,
            "exe": exe,
            "icon": if app_id.is_empty() { exe } else { app_id },
            "processes": pids.len(),
            "memory_kb": rss,
            "windows": windows,
        }));
    }
    apps.sort_by_key(|a| (a["windows"].as_array().is_some_and(|w| !w.is_empty()), a["name"].as_str().unwrap_or("").to_lowercase()));
    json!({"t": "apps_running", "apps": apps})
}

/// One of the session's apps: the process at the top of its tree, the
/// command line that started it, its windows, and its Flatpak id if it's
/// one.
pub struct App {
    pub root: i32,
    pub command: Vec<String>,
    pub windows: Vec<u32>,
    pub flatpak: Option<String>,
}

/// The session's apps (see layout.rs).
pub fn apps(state: &State) -> Vec<App> {
    let procs = session_procs(state);
    let wins = windows_by_pid(state);
    groups(&procs)
        .into_iter()
        .map(|(root, pids)| {
            let windows = pids.iter().flat_map(|p| wins.get(p).into_iter().flatten().map(|w| w.0)).collect();
            let flatpak = pids.iter().find_map(|p| procs[p].flatpak.clone());
            let command = std::fs::read(format!("/proc/{root}/cmdline"))
                .unwrap_or_default()
                .split(|&b| b == 0)
                .filter(|a| !a.is_empty())
                .map(|a| String::from_utf8_lossy(a).into_owned())
                .collect();
            App { root, command, windows, flatpak }
        })
        .collect()
}

/// The session's running apps for other sessions' pages: each app's root
/// pid, the names it goes by (app ids and program names, lowercase), and
/// its name and icon as shown (for the system monitor).
/// A move follows the pid: an app hidden in the tray keeps running under
/// another name once its windows are gone.
pub fn running_report(state: &State) -> Json {
    let mut out = Vec::new();
    if let Some(apps) = list(state)["apps"].as_array() {
        for a in apps {
            let mut names: Vec<String> = ["icon", "exe", "name"].iter().filter_map(|k| a[*k].as_str()).filter(|n| !n.is_empty()).map(str::to_lowercase).collect();
            names.sort();
            names.dedup();
            out.push(json!({"pid": a["pid"], "names": names, "label": a["name"], "icon": a["icon"], "windows": a["windows"].as_array().map_or(0, Vec::len)}));
        }
    }
    out.sort_by_key(|a| a["pid"].as_i64());
    Json::Array(out)
}

/// Close apps (by root pid, or by name): `close` asks their windows to
/// close (an app may ask to save first; one without windows gets
/// SIGTERM), `term` sends SIGTERM (apps that stay in the tray), `kill`
/// SIGKILL.
pub fn close_apps(state: &mut State, names: &[String], pids: &[i64], mode: &str) {
    let Some(apps) = list(state)["apps"].as_array().cloned() else { return };
    for a in apps {
        let by_pid = a["pid"].as_i64().is_some_and(|p| pids.contains(&p));
        let by_name = ["icon", "exe"].iter().any(|k| a[*k].as_str().is_some_and(|n| names.iter().any(|m| m.eq_ignore_ascii_case(n))));
        if !by_pid && !by_name {
            continue;
        }
        let pid = a["pid"].as_i64().unwrap_or(0) as i32;
        let wins: Vec<u32> = a["windows"].as_array().into_iter().flatten().filter_map(|w| w["id"].as_u64()).map(|i| i as u32).collect();
        tracing::info!("{mode} {} for another session", a["name"]);
        match mode {
            "kill" => signal(state, pid, true),
            "term" => signal(state, pid, false),
            _ if wins.is_empty() => signal(state, pid, false),
            _ => {
                for id in wins {
                    match state.win(id).map(|w| &w.kind) {
                        Some(WinKind::Toplevel(t)) => t.send_close(),
                        Some(WinKind::X11(x)) => {
                            let x = x.clone();
                            crate::wayland::xwayland::close(state, &x);
                        }
                        _ => {}
                    }
                }
            }
        }
    }
}

/// End an app (all its processes). Only the session's own apps.
pub fn signal(state: &State, root: i32, kill: bool) {
    let procs = session_procs(state);
    let Some(pids) = groups(&procs).remove(&root) else { return };
    let sig = if kill { libc::SIGKILL } else { libc::SIGTERM };
    tracing::info!("{} app {} ({} processes)", if kill { "killing" } else { "ending" }, procs[&root].comm, pids.len());
    for pid in pids {
        // SAFETY: plain kill(2) on a pid we just checked is ours.
        unsafe { libc::kill(pid, sig) };
    }
}
