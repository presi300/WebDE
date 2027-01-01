//! Sessions: independent desktops, each its own compositor process.
//!
//! A session runs detached from the server and from any browser tab: tabs
//! attach to it and detach again, and it keeps running (with its apps) until
//! it's ended. Sessions even outlive the server; a restarted server finds
//! them again.
//!
//! Each session lives in the runtime directory
//! (`$XDG_RUNTIME_DIR/webde`, or `--runtime-dir`):
//! - `<id>.json`: name and creation time, written by the server;
//! - `<id>.process.json`: its process, written by the server, so that it
//!   can be ended before it has reported in itself;
//! - `<id>.run.json`: pid and display names, written by the session;
//! - `<id>.sock`: where the session accepts browser connections (the server
//!   proxies the tab's WebSocket to it);
//! - `<id>.bus`: the session's private D-Bus session bus;
//! - `<id>.alive`: its heartbeat, written by its watchdog (watchdog.rs).
//!
//! Its log is kept elsewhere, so it survives the session (see logging.rs).

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::config::Config;

/// How often a stopping session's process is checked for having exited.
const EXIT_POLL: Duration = Duration::from_millis(25);
/// A session that didn't start is killed if it hasn't ended by then.
const KILL_AFTER: Duration = Duration::from_secs(5);

/// Set by the server for the session process: its settings, as TOML.
pub const CONFIG_ENV: &str = "WEBDE_SESSION_CONFIG";

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Meta {
    pub id: String,
    pub name: String,
    /// Unix time, seconds.
    pub created: u64,
    /// A mobile session: the shell acts like a phone's, apps are told
    /// they're on one.
    #[serde(default)]
    pub mobile: bool,
    /// The AI assistant that started it for itself (its id).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub assistant: Option<String>,
}

/// Set by the server for a mobile session's process.
pub const MOBILE_ENV: &str = "WEBDE_SESSION_MOBILE";

/// What a running session reports about itself.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Run {
    pub pid: u32,
    pub wayland_display: String,
    pub x_display: Option<u32>,
    /// The session's build (see `BUILD`).
    #[serde(default)]
    pub build: String,
    /// When the process started (see `Process`); 0 from an older session.
    #[serde(default)]
    pub start: u64,
}

/// A process: its pid, and when it started (in the kernel's ticks since
/// boot), as another may have the pid later.
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
struct Process {
    pid: u32,
    start: u64,
}

impl Process {
    fn alive(&self) -> bool {
        // SAFETY: signal 0 only checks that the process exists.
        self.pid > 0 && unsafe { libc::kill(self.pid as i32, 0) } == 0 && (self.start == 0 || start_of(self.pid) == Some(self.start))
    }

    /// Send it a signal, if it's still there.
    fn signal(&self, signal: i32) {
        if self.alive() {
            // SAFETY: plain syscall, to a process just checked to be ours.
            unsafe { libc::kill(self.pid as i32, signal) };
        }
    }
}

/// When the process that has this pid now started.
pub fn start_of(pid: u32) -> Option<u64> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    crate::server::monitor::parse_stat(&stat).map(|s| s.4)
}

/// This program's build: `VERSION-COMMIT-TIME`, the commit with `+changes`
/// if it was built with uncommitted changes, the time in hex seconds
/// (build.rs). Two builds are the same only if this is.
pub const BUILD: &str = env!("WEBDE_BUILD");
/// The same for people: `0.1.0 (e5afe79+changes, built 2026-12-17 13:05 UTC)`.
pub const BUILD_TEXT: &str = env!("WEBDE_BUILD_TEXT");

#[derive(Clone, Debug, Serialize)]
pub struct Info {
    #[serde(flatten)]
    pub meta: Meta,
    /// "running" or "starting".
    pub state: &'static str,
    /// False when its main loop is stuck, or the process is frozen (see
    /// watchdog.rs).
    pub responding: bool,
    #[serde(flatten)]
    pub run: Option<Run>,
}

pub fn default_dir() -> PathBuf {
    match std::env::var_os("XDG_RUNTIME_DIR") {
        Some(d) => PathBuf::from(d).join("webde"),
        // SAFETY: getuid can't fail.
        None => PathBuf::from(format!("/tmp/webde-{}", unsafe { libc::getuid() })),
    }
}

/// Create the runtime directory, private to this user. One that's there
/// must be ours: whoever owns it can log in (login links are files in it),
/// and without `$XDG_RUNTIME_DIR` it's in /tmp, where anyone can make one.
pub fn ensure_dir(dir: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};
    let failed = |e: std::io::Error| std::io::Error::other(format!("the runtime folder {}: {e}", dir.display()));
    std::fs::DirBuilder::new().recursive(true).mode(0o700).create(dir).map_err(failed)?;
    // The folder, and a link to it: its owner could lead it elsewhere.
    let (link, folder) = (std::fs::symlink_metadata(dir).map_err(failed)?, std::fs::metadata(dir).map_err(failed)?);
    // SAFETY: geteuid can't fail.
    let me = unsafe { libc::geteuid() };
    if folder.uid() != me || ![me, 0].contains(&link.uid()) {
        return Err(std::io::Error::other(format!("the runtime folder {} belongs to another user: set XDG_RUNTIME_DIR, or use another one (--runtime-dir)", dir.display())));
    }
    if folder.mode() & 0o077 != 0 {
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700)).map_err(failed)?;
    }
    Ok(())
}

pub fn sock_path(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{id}.sock"))
}

fn meta_path(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{id}.json"))
}

fn apps_path(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{id}.apps.json"))
}

/// The apps running in a session (see `procs::running_report`).
pub fn apps(dir: &Path, id: &str) -> serde_json::Value {
    read_json(&apps_path(dir, id)).unwrap_or(serde_json::Value::Array(Vec::new()))
}

fn run_path(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{id}.run.json"))
}

/// Session ids are short and safe to put in file names and URLs.
pub fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 32 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

pub fn new_id() -> String {
    let mut b = [0u8; 4];
    // SAFETY: fills our buffer.
    let n = unsafe { libc::getrandom(b.as_mut_ptr().cast(), b.len(), 0) };
    if n != b.len() as isize {
        let t = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos() as u32;
        b = (t ^ std::process::id().rotate_left(16)).to_le_bytes();
    }
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs()
}

fn write_json<T: Serialize>(path: &Path, v: &T) -> std::io::Result<()> {
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(v)?)?;
    std::fs::rename(tmp, path)
}

fn read_json<T: for<'a> Deserialize<'a>>(path: &Path) -> Option<T> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

fn process_path(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{id}.process.json"))
}

/// A session's process: as it reported, or as the server started it.
fn process(dir: &Path, id: &str, run: Option<&Run>) -> Option<Process> {
    run.map(|r| Process { pid: r.pid, start: r.start }).or_else(|| read_json(&process_path(dir, id)))
}

fn remove_files(dir: &Path, id: &str) {
    for p in [meta_path(dir, id), run_path(dir, id), process_path(dir, id), apps_path(dir, id), sock_path(dir, id), dir.join(format!("{id}.bus")), dir.join(format!("{id}.bus.conf")), crate::session::watchdog::alive_path(dir, id)] {
        let _ = std::fs::remove_file(p);
    }
    let _ = std::fs::remove_dir_all(dir.join(format!("{id}.services")));
    for d in crate::services::portal::files(dir, id) {
        let _ = std::fs::remove_dir_all(d);
    }
}

/// Live sessions, oldest first. Leftovers of sessions that died are
/// cleaned up.
pub fn list(dir: &Path) -> Vec<Info> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut out = Vec::new();
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let Some(id) = name.strip_suffix(".json").filter(|id| valid_id(id)) else { continue };
        let Some(meta) = read_json::<Meta>(&e.path()) else { continue };
        let run = read_json::<Run>(&run_path(dir, id));
        let running = process(dir, id, run.as_ref()).is_some_and(|p| p.alive());
        match run {
            Some(run) if running => {
                let responding = crate::session::watchdog::responding(dir, id);
                out.push(Info { meta, state: "running", responding, run: Some(run) });
            }
            // Just created; the process hasn't reported in yet.
            None if running || now().saturating_sub(meta.created) < 15 => out.push(Info { meta, state: "starting", responding: true, run: None }),
            _ => {
                // It died without cleaning up after itself: a crash, unless
                // the server that saw it exit already recorded it.
                let created = UNIX_EPOCH + Duration::from_secs(meta.created);
                let recorded = crate::logging::session_crash(id)
                    .and_then(|p| std::fs::metadata(p).ok()?.modified().ok())
                    .is_some_and(|t| t >= created);
                if !recorded {
                    crate::logging::session_died(id, &meta.name, None);
                }
                tracing::info!("session {id} is gone; cleaning up");
                remove_files(dir, id);
            }
        }
    }
    out.sort_by(|a, b| (a.meta.created, &a.meta.id).cmp(&(b.meta.created, &b.meta.id)));
    out
}

pub fn get(dir: &Path, id: &str) -> Option<Info> {
    valid_id(id).then(|| list(dir).into_iter().find(|s| s.meta.id == id)).flatten()
}

/// The program to start sessions with. After a rebuild the running
/// server's executable shows as deleted; the new one has the same path.
fn exe() -> std::io::Result<PathBuf> {
    let p = std::env::current_exe()?;
    let s = p.to_string_lossy();
    Ok(match s.strip_suffix(" (deleted)") {
        Some(orig) => PathBuf::from(orig),
        None => p,
    })
}

/// Start a session with `config` and wait (briefly) until it accepts
/// connections.
pub fn create(dir: &Path, name: &str, mobile: bool, config: &Config) -> std::io::Result<Info> {
    start(dir, Meta { id: new_id(), name: name.into(), created: 0, mobile, assistant: None }, config, false)
}

/// The same for an AI assistant (by its id).
pub fn create_for_assistant(dir: &Path, name: &str, assistant: &str, config: &Config) -> std::io::Result<Info> {
    start(dir, Meta { id: new_id(), name: name.into(), created: 0, mobile: false, assistant: Some(assistant.into()) }, config, false)
}

/// Start a session again from its saved layout (layout.rs), with the same
/// id and name.
pub fn restore(dir: &Path, id: &str, config: &Config) -> std::io::Result<Info> {
    let layout = crate::session::layout::load(id).ok_or_else(|| std::io::Error::new(std::io::ErrorKind::NotFound, "no saved layout"))?;
    if get(dir, id).is_some() {
        return Err(std::io::Error::new(std::io::ErrorKind::AlreadyExists, "the session is running"));
    }
    // Leftovers of the crashed session.
    remove_files(dir, id);
    start(dir, Meta { id: id.into(), name: layout.name, created: 0, mobile: layout.mobile, assistant: None }, config, true)
}

/// No session is running: start the saved ones again (with
/// `session.restore = "always"`), else a new one.
pub fn start_first(dir: &Path, config: &Config) -> std::io::Result<Vec<Info>> {
    let restored = restore_saved(dir, config);
    if !restored.is_empty() {
        return Ok(restored);
    }
    Ok(vec![create(dir, "Session 1", false, config)?])
}

/// The saved sessions started again, with `session.restore = "always"`.
pub fn restore_saved(dir: &Path, config: &Config) -> Vec<Info> {
    if config.session.restore != crate::config::Restore::Always {
        return Vec::new();
    }
    crate::session::layout::saved()
        .iter()
        .filter_map(|l| restore(dir, &l.id, config).inspect_err(|e| tracing::warn!("can't restore session {}: {e}", l.id)).ok())
        .collect()
}

/// Restored this soon after a restore, a session that crashes again isn't
/// restored automatically (what it restores may be what crashes it).
const RESTORE_AGAIN_AFTER: Duration = Duration::from_secs(120);

/// Start `meta`'s session. (Its time of creation is now.)
fn start(dir: &Path, meta: Meta, config: &Config, restoring: bool) -> std::io::Result<Info> {
    use std::os::unix::process::{CommandExt, ExitStatusExt};
    ensure_dir(dir)?;
    let (id, mobile) = (meta.id.clone(), meta.mobile);
    let meta = Meta { name: clean_name(&meta.name), created: now(), ..meta };
    write_json(&meta_path(dir, &id), &meta)?;
    crate::logging::prune_sessions(&list(dir).into_iter().map(|s| s.meta.id).collect::<Vec<_>>());
    let log_file = crate::logging::session_log(&id);
    let log = crate::logging::open_append(&log_file)?;
    // (The password is the server's to check.)
    let config = &Config { password_hash: String::new(), ..config.clone() };
    let toml = toml::to_string(config).map_err(std::io::Error::other)?;
    let mut cmd = std::process::Command::new(exe()?);
    cmd.arg("--session-id")
        .arg(&id)
        .arg("--runtime-dir")
        .arg(dir)
        .env(CONFIG_ENV, toml)
        .env(MOBILE_ENV, if mobile { "1" } else { "" })
        .env(crate::session::layout::RESTORE_ENV, if restoring { "1" } else { "" })
        .stdin(std::process::Stdio::null())
        .stdout(log.try_clone()?)
        .stderr(log);
    // Its own process session: the server's terminal (Ctrl+C, hangup)
    // doesn't reach it.
    // The usual open-file limit, not the server's raised one.
    let file_limit = crate::logging::usual_file_limit();
    // SAFETY: setsid and setrlimit are async-signal-safe.
    unsafe {
        cmd.pre_exec(move || {
            libc::setsid();
            if let Some(lim) = &file_limit {
                libc::setrlimit(libc::RLIMIT_NOFILE, lim);
            }
            Ok(())
        });
    }
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            remove_files(dir, &id);
            return Err(e);
        }
    };
    let pid = child.id();
    let process = Process { pid, start: start_of(pid).unwrap_or(0) };
    if let Err(e) = write_json(&process_path(dir, &id), &process) {
        tracing::warn!("can't write which process session {id} is: {e}");
    }
    // Reap it if it exits while we run; an unexpected end is recorded.
    let (rid, rname, rdir, rconfig, started) = (id.clone(), meta.name.clone(), dir.to_path_buf(), config.clone(), std::time::Instant::now());
    std::thread::spawn(move || {
        let Ok(status) = child.wait() else { return };
        if status.success() {
            return;
        }
        // Ended (see `stop`) before it could clean up after itself.
        if !meta_path(&rdir, &rid).exists() && matches!(status.signal(), Some(libc::SIGTERM | libc::SIGKILL)) {
            return remove_files(&rdir, &rid);
        }
        crate::logging::session_died(&rid, &rname, Some(status));
        let again = !restoring || started.elapsed() > RESTORE_AGAIN_AFTER;
        if rconfig.session.restore == crate::config::Restore::Always && again && crate::session::layout::load(&rid).is_some() {
            tracing::info!("restoring session {rid} ({rname:?})");
            if let Err(e) = restore(&rdir, &rid, &rconfig) {
                tracing::warn!("can't restore session {rid}: {e}");
            }
        }
    });
    let sock = sock_path(dir, &id);
    for _ in 0..200 {
        if std::os::unix::net::UnixStream::connect(&sock).is_ok() {
            tracing::info!("session {id} ({:?}) started, pid {pid}", meta.name);
            return Ok(get(dir, &id).unwrap_or(Info { meta, state: "starting", responding: true, run: None }));
        }
        if !process.alive() {
            break;
        }
        std::thread::sleep(EXIT_POLL);
    }
    let tail = crate::logging::tail(&log_file, 5);
    stop(dir, &id);
    // (One that's stuck may not react to being asked.)
    std::thread::spawn(move || {
        std::thread::sleep(KILL_AFTER);
        process.signal(libc::SIGKILL);
    });
    Err(std::io::Error::other(format!("session didn't start: {tail}")))
}

fn clean_name(name: &str) -> String {
    let n: String = name.trim().chars().filter(|c| !c.is_control()).take(64).collect();
    if n.is_empty() { "Session".into() } else { n }
}

pub fn rename(dir: &Path, id: &str, name: &str) -> bool {
    let Some(mut meta) = valid_id(id).then(|| read_json::<Meta>(&meta_path(dir, id))).flatten() else { return false };
    meta.name = clean_name(name);
    write_json(&meta_path(dir, id), &meta).is_ok()
}

/// End a session (its apps are closed with it, and not brought back).
pub fn end(dir: &Path, id: &str) -> bool {
    let ended = stop(dir, id);
    crate::session::layout::remove(id);
    ended
}

fn stop(dir: &Path, id: &str) -> bool {
    let Some(info) = get(dir, id) else { return false };
    // The session cleans up on SIGTERM.
    if let Some(p) = process(dir, id, info.run.as_ref()) {
        p.signal(libc::SIGTERM);
    }
    // The session removes its own files when it exits; remove the metadata
    // now so it disappears from lists at once.
    let _ = std::fs::remove_file(meta_path(dir, id));
    true
}

/// Session side: the files the session itself maintains.
pub struct Own {
    pub dir: PathBuf,
    pub id: String,
}

impl Own {
    /// Its metadata; none once it's been ended (see `end`).
    pub fn meta(&self) -> Option<Meta> {
        read_json(&meta_path(&self.dir, &self.id))
    }

    pub fn report_apps(&self, apps: &serde_json::Value) {
        crate::logging::OrLog::or_warn(write_json(&apps_path(&self.dir, &self.id), apps), "writing the session's app list");
    }

    pub fn report(&self, run: &Run) {
        if let Err(e) = write_json(&run_path(&self.dir, &self.id), run) {
            tracing::warn!("can't write session info: {e}");
        }
    }
}

impl Drop for Own {
    /// A clean exit: its files go (its log is kept, see logging.rs).
    fn drop(&mut self) {
        remove_files(&self.dir, &self.id);
    }
}
