//! Logging: levels, log files, crash reports and bug reports.
//!
//! Everything lives in one folder (`$XDG_STATE_HOME/webde/logs`, normally
//! `~/.local/state/webde/logs`; `WEBDE_LOG_DIR` overrides it), so logs
//! survive a crash, a logout and a reboot:
//! - `server.log`: the front server (also printed to its stderr);
//! - `session-<id>.log`: a session's compositor (its stderr, so messages
//!   from libraries and the processes it starts directly land there too);
//! - `session-<id>.apps.log`: the output of the apps it launched;
//! - `crashes/<time>-<who>.txt`: one report per crash (a panic, or a
//!   session process that died), with the last lines of its log.
//!
//! Each log is cut when it passes a size limit: the older half moves to
//! `<name>.1` (every writer appends, so cutting a file under them is safe).
//! Only the latest sessions' logs and crash reports are kept.
//!
//! The level (`log_level` in the config file, `WEBDE_LOG`, `--log-level`)
//! sets how much is written; `RUST_LOG` overrides it with a full filter.

use std::fs::{File, OpenOptions};
use std::io::{IsTerminal, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tracing_subscriber::filter::LevelFilter;
use tracing_subscriber::layer::{Layer, SubscriberExt};
use tracing_subscriber::EnvFilter;
use tracing_subscriber::util::SubscriberInitExt;

/// A session's own crash report this recent is the same crash: added to.
const SAME_CRASH: Duration = Duration::from_secs(60);
/// Logs written to this recently are kept even past `KEEP_SESSIONS`:
/// maybe another WebDE's (another runtime folder) using the same folder.
const KEEP_RECENT: Duration = Duration::from_secs(24 * 3600);
/// How often logs that grew too big are rotated, and open files counted.
const HOUSEKEEPING_EVERY: Duration = Duration::from_secs(30);

/// A failure worth a line in the log rather than silence: `.or_warn("what
/// was being done")` logs the error (with where it happened) and goes on.
pub trait OrLog<T> {
    fn or_warn(self, what: &str) -> Option<T>;
    fn or_debug(self, what: &str) -> Option<T>;
}

impl<T, E: std::fmt::Display> OrLog<T> for Result<T, E> {
    #[track_caller]
    fn or_warn(self, what: &str) -> Option<T> {
        let at = std::panic::Location::caller();
        self.map_err(|e| tracing::warn!("{what}: {e} ({}:{})", at.file(), at.line())).ok()
    }
    #[track_caller]
    fn or_debug(self, what: &str) -> Option<T> {
        let at = std::panic::Location::caller();
        self.map_err(|e| tracing::debug!("{what}: {e} ({}:{})", at.file(), at.line())).ok()
    }
}

/// The levels, least to most verbose.
pub const LEVELS: &[&str] = &["error", "warn", "info", "debug", "trace"];

/// A log is cut when it grows past this.
const MAX_LOG: u64 = 10 << 20;
/// Apps can be chatty; their output gets less room.
const MAX_APPS_LOG: u64 = 5 << 20;
/// Logs of this many sessions are kept (running ones always are).
const KEEP_SESSIONS: usize = 10;
const KEEP_CRASHES: usize = 30;
/// Lines of the log copied into a crash report.
const CRASH_TAIL: usize = 80;

/// Who this process is: "server" or "session-<id>" (names crash reports).
static WHO: OnceLock<String> = OnceLock::new();
/// This process's own log file.
static OWN_LOG: OnceLock<PathBuf> = OnceLock::new();

pub enum Role<'a> {
    Server,
    Session(&'a str),
    /// A one-off command (`--report`, `--print-config`): stderr only.
    Tool,
}

pub fn dir() -> PathBuf {
    if let Some(d) = std::env::var_os("WEBDE_LOG_DIR").filter(|d| !d.is_empty()) {
        return PathBuf::from(d);
    }
    let state = std::env::var_os("XDG_STATE_HOME")
        .filter(|d| !d.is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/state")))
        .unwrap_or_else(std::env::temp_dir);
    state.join("webde/logs")
}

pub fn crash_dir() -> PathBuf {
    dir().join("crashes")
}

pub fn server_log() -> PathBuf {
    dir().join("server.log")
}

pub fn session_log(id: &str) -> PathBuf {
    dir().join(format!("session-{id}.log"))
}

pub fn apps_log(id: &str) -> PathBuf {
    dir().join(format!("session-{id}.apps.log"))
}

/// A file opened for appending (created, with its folder, if need be).
pub fn open_append(path: &Path) -> std::io::Result<File> {
    if let Some(d) = path.parent() {
        std::fs::create_dir_all(d)?;
    }
    OpenOptions::new().create(true).append(true).open(path)
}

/// The logs are only for this user: they have the names of apps and
/// windows. (A folder chosen with WEBDE_LOG_DIR keeps the permissions it has.)
fn make_private() {
    use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
    let chosen = std::env::var_os("WEBDE_LOG_DIR").is_some_and(|d| !d.is_empty());
    let there = dir().is_dir();
    let _ = std::fs::DirBuilder::new().recursive(true).mode(0o700).create(dir());
    if there && !chosen {
        let _ = std::fs::set_permissions(dir(), std::fs::Permissions::from_mode(0o700));
    }
}

/// The tracing filter for a level.
fn filter_for(level: &str) -> &'static str {
    match level {
        "error" => "error",
        "warn" => "warn",
        "debug" => "webde=debug,smithay=info,warn",
        "trace" => "webde=trace,smithay=debug,info",
        _ => "webde=info,warn",
    }
}

/// Set up logging for this process. Call once, early.
pub fn init(level: &str, role: Role) {
    let filter = std::env::var("RUST_LOG").ok().filter(|f| !f.trim().is_empty()).unwrap_or_else(|| filter_for(level).into());
    let env = EnvFilter::try_new(&filter).unwrap_or_else(|_| EnvFilter::new(filter_for("info")));
    let tty = std::io::stderr().is_terminal();
    // In a terminal the link to log in with has to be easy to find: only problems besides it.
    // The file has the rest.
    let quiet = tty && matches!(role, Role::Server) && filter == filter_for("info");
    let stderr = tracing_subscriber::fmt::layer()
        .with_writer(std::io::stderr)
        .with_ansi(tty)
        .with_filter(if quiet { LevelFilter::WARN } else { LevelFilter::TRACE });
    let mut file_error = None;
    if matches!(role, Role::Server) {
        make_private();
    }
    let file = match role {
        Role::Server => match open_append(&server_log()) {
            Ok(f) => Some(tracing_subscriber::fmt::layer().with_ansi(false).with_writer(Arc::new(f))),
            Err(e) => {
                file_error = Some(e);
                None
            }
        },
        _ => None,
    };
    let _ = tracing_subscriber::registry().with(env).with(stderr).with(file).try_init();

    let (who, own) = match role {
        Role::Server => ("server".to_string(), Some(server_log())),
        Role::Session(id) => (format!("session-{id}"), Some(session_log(id))),
        Role::Tool => ("webde".to_string(), None),
    };
    let _ = WHO.set(who);
    if let Some(own) = own {
        let _ = OWN_LOG.set(own);
        install_panic_hook();
    }
    if let Some(e) = file_error {
        tracing::warn!("can't write {}: {e}; logging to stderr only", server_log().display());
    }
}

fn install_panic_hook() {
    std::panic::set_hook(Box::new(|info| {
        let thread = std::thread::current();
        let thread = thread.name().unwrap_or("unnamed").to_string();
        let msg = info
            .payload()
            .downcast_ref::<&str>()
            .map(|s| s.to_string())
            .or_else(|| info.payload().downcast_ref::<String>().cloned())
            .unwrap_or_else(|| "(no message)".into());
        let place = info.location().map(|l| format!("{}:{}", l.file(), l.line())).unwrap_or_default();
        tracing::error!("crashed (panic in thread {thread:?} at {place}): {msg}");
        let backtrace = std::backtrace::Backtrace::force_capture();
        let who = WHO.get().map(String::as_str).unwrap_or("webde");
        let text = format!(
            "What: panic in thread {thread:?}\nWhere: {place}\nMessage: {msg}\n\nBacktrace:\n{backtrace}\n"
        );
        match write_crash(who, &text) {
            Some(p) => eprintln!("webde: crash report written to {}", p.display()),
            None => eprintln!("webde: panic in thread {thread:?} at {place}: {msg}\n{backtrace}"),
        }
    }));
}

/// The last `n` lines of a file (reading at most its last 512 KiB).
pub fn tail(path: &Path, n: usize) -> String {
    let Ok(mut f) = File::open(path) else { return String::new() };
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    let start = len.saturating_sub(512 << 10);
    if f.seek(SeekFrom::Start(start)).is_err() {
        return String::new();
    }
    let mut buf = Vec::new();
    let _ = f.read_to_end(&mut buf);
    let text = String::from_utf8_lossy(&buf);
    let lines: Vec<&str> = text.lines().collect();
    lines[lines.len().saturating_sub(n)..].join("\n")
}

/// Seconds since 1970 → "2026-12-09 14:03:07" (UTC).
pub fn utc(secs: u64) -> String {
    let (days, rest) = (secs / 86400, secs % 86400);
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
    let z = days as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02} {:02}:{:02}:{:02}", rest / 3600, rest % 3600 / 60, rest % 60)
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// Write a crash report for `who` (e.g. "server", "session-<id>"): the
/// header, `text`, then the end of its log. Returns where it went.
pub fn write_crash(who: &str, text: &str) -> Option<PathBuf> {
    let dir = crash_dir();
    std::fs::create_dir_all(&dir).ok()?;
    let t = now();
    let stamp = utc(t).replace([' ', ':'], "-");
    let path = dir.join(format!("{stamp}-{who}.txt"));
    let log = OWN_LOG.get().cloned().filter(|_| who == WHO.get().map(String::as_str).unwrap_or(""));
    let log = log.or_else(|| who.strip_prefix("session-").map(session_log)).unwrap_or_else(server_log);
    let report = format!(
        "WebDE crash report\nWho: {who}\nWhen: {} UTC\nBuild: {}\n{text}\nLast lines of {}:\n{}\n",
        utc(t),
        crate::sessions::BUILD_TEXT,
        log.display(),
        tail(&log, CRASH_TAIL)
    );
    std::fs::write(&path, report).ok()?;
    prune(&dir, |_| true, KEEP_CRASHES);
    Some(path)
}

/// The newest crash report about session `id`, if any.
pub fn session_crash(id: &str) -> Option<PathBuf> {
    let suffix = format!("-session-{id}.txt");
    let mut found: Vec<PathBuf> = std::fs::read_dir(crash_dir())
        .ok()?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.file_name().is_some_and(|n| n.to_string_lossy().ends_with(&suffix)))
        .collect();
    found.sort();
    found.pop()
}

/// A session process ended without cleaning up after itself: record it
/// (adding to the session's own report if it wrote one, e.g. on a panic).
/// `how` is its exit status when the server saw it exit.
pub fn session_died(id: &str, name: &str, how: Option<std::process::ExitStatus>) {
    use std::os::unix::process::ExitStatusExt;
    let how = match how {
        Some(s) => match (s.code(), s.signal()) {
            (Some(c), _) => format!("exited with code {c}"),
            (_, Some(sig)) => format!("was killed by signal {sig} ({})", signal_name(sig)),
            _ => format!("ended ({s})"),
        },
        None => "is gone (found when WebDE looked for it; its exit status is unknown)".into(),
    };
    tracing::error!("session {id} ({name:?}) {how}");
    let line = format!("The session process {how}.\n");
    // Its own report from the last minute (a panic): add to it.
    if let Some(p) = session_crash(id).filter(|p| {
        std::fs::metadata(p).and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age < SAME_CRASH)
    })
        && let Ok(mut f) = open_append(&p)
    {
        use std::io::Write;
        let _ = write!(f, "\n{line}");
        return;
    }
    write_crash(&format!("session-{id}"), &format!("What: session \"{name}\" stopped unexpectedly\n{line}"));
}

pub fn signal_name(sig: i32) -> &'static str {
    match sig {
        libc::SIGSEGV => "SIGSEGV, invalid memory access",
        libc::SIGABRT => "SIGABRT, aborted",
        libc::SIGBUS => "SIGBUS, bus error",
        libc::SIGFPE => "SIGFPE, arithmetic error",
        libc::SIGILL => "SIGILL, illegal instruction",
        libc::SIGKILL => "SIGKILL, killed (out of memory?)",
        libc::SIGTERM => "SIGTERM",
        libc::SIGINT => "SIGINT",
        libc::SIGHUP => "SIGHUP",
        libc::SIGPIPE => "SIGPIPE",
        _ => "unknown",
    }
}

/// Keep the newest `keep` files in `dir` that `select` picks (by name;
/// newest by modification time); delete the rest.
fn prune(dir: &Path, select: impl Fn(&str) -> bool, keep: usize) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut files: Vec<(SystemTime, PathBuf)> = entries
        .flatten()
        .filter(|e| select(&e.file_name().to_string_lossy()))
        .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
        .collect();
    files.sort_by_key(|f| std::cmp::Reverse(f.0));
    for (_, p) in files.into_iter().skip(keep) {
        let _ = std::fs::remove_file(p);
    }
}

/// Remove logs of old sessions: keep those of the newest few and of the
/// running ones (`live` ids).
pub fn prune_sessions(live: &[String]) {
    let dir = dir();
    let Ok(entries) = std::fs::read_dir(&dir) else { return };
    let mut ids: Vec<(SystemTime, String)> = Vec::new();
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let Some(id) = name.strip_prefix("session-").and_then(|r| r.split('.').next()).map(str::to_string) else { continue };
        let Some(t) = e.metadata().ok().and_then(|m| m.modified().ok()) else { continue };
        match ids.iter_mut().find(|(_, i)| *i == id) {
            Some(x) => x.0 = x.0.max(t),
            None => ids.push((t, id)),
        }
    }
    ids.sort_by_key(|i| std::cmp::Reverse(i.0));
    // Written to in the last day: maybe a session of another WebDE (another
    // runtime folder) using the same log folder; kept.
    let recent = |t: &SystemTime| t.elapsed().is_ok_and(|age| age < KEEP_RECENT);
    for (_, id) in ids.into_iter().skip(KEEP_SESSIONS).filter(|(t, id)| !live.contains(id) && !recent(t)) {
        for p in [session_log(&id), apps_log(&id)] {
            let _ = std::fs::remove_file(&p);
            let _ = std::fs::remove_file(rotated(&p));
        }
    }
}

fn rotated(p: &Path) -> PathBuf {
    let mut s = p.as_os_str().to_owned();
    s.push(".1");
    PathBuf::from(s)
}

/// Cut a log that grew past `max`: its content moves to `<name>.1` and the
/// file starts over. Its writers append, so they carry on at the new end.
pub fn rotate_if_big(path: &Path, max: u64) {
    let Ok(len) = std::fs::metadata(path).map(|m| m.len()) else { return };
    if len <= max {
        return;
    }
    if std::fs::copy(path, rotated(path)).is_ok()
        && let Ok(f) = OpenOptions::new().write(true).open(path) {
        let _ = f.set_len(0);
    }
}

/// Watch this process's logs (cut them when big) and its open files (a
/// leak shows as a warning before "too many open files").
pub fn spawn_watcher(logs: Vec<PathBuf>, apps: Option<PathBuf>) {
    let _ = std::thread::Builder::new().name("log-watch".into()).spawn(move || {
        let mut warned = false;
        loop {
            for p in &logs {
                rotate_if_big(p, MAX_LOG);
            }
            if let Some(p) = &apps {
                rotate_if_big(p, MAX_APPS_LOG);
            }
            if let Some((open, limit)) = open_files() {
                tracing::debug!("open files: {open} of {limit}");
                if open * 10 >= limit * 8 {
                    if !warned {
                        tracing::warn!("{open} files open, the limit is {limit}: something may be leaking them");
                        warned = true;
                    }
                } else if open * 10 < limit * 6 {
                    warned = false;
                }
            }
            std::thread::sleep(HOUSEKEEPING_EVERY);
        }
    });
}

/// (open files, soft limit) for this process.
pub fn open_files() -> Option<(u64, u64)> {
    let open = std::fs::read_dir("/proc/self/fd").ok()?.count() as u64;
    let mut lim = libc::rlimit { rlim_cur: 0, rlim_max: 0 };
    // SAFETY: getrlimit fills the struct we pass.
    if unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut lim) } != 0 {
        return None;
    }
    Some((open, lim.rlim_cur))
}

/// The open-file limit WebDE was started with, before `raise_file_limit`.
static FILE_LIMIT: OnceLock<libc::rlimit> = OnceLock::new();

/// Let the server use as many files as it's allowed to (the soft limit is
/// often 1024, the hard one far more). Every browser connection costs a
/// few, so a busy server could otherwise run out. Its sessions, and so the
/// apps, get the usual limit back (`usual_file_limit`): some old programs
/// break with more.
pub fn raise_file_limit() {
    let mut lim = libc::rlimit { rlim_cur: 0, rlim_max: 0 };
    // SAFETY: getrlimit/setrlimit on a struct we own.
    unsafe {
        if libc::getrlimit(libc::RLIMIT_NOFILE, &mut lim) != 0 {
            return;
        }
        let _ = FILE_LIMIT.set(lim);
        if lim.rlim_cur < lim.rlim_max {
            let raised = libc::rlimit { rlim_cur: lim.rlim_max, rlim_max: lim.rlim_max };
            if libc::setrlimit(libc::RLIMIT_NOFILE, &raised) == 0 {
                tracing::debug!("open-file limit raised from {} to {}", lim.rlim_cur, lim.rlim_max);
            }
        }
    }
}

/// The limit to give processes the server starts (see `raise_file_limit`).
pub fn usual_file_limit() -> Option<libc::rlimit> {
    FILE_LIMIT.get().copied()
}

/// Logs and crash reports, newest first: (kind, file name, size, modified).
pub fn list() -> serde_json::Value {
    let entry = |p: &Path| -> Option<serde_json::Value> {
        let m = std::fs::metadata(p).ok()?;
        let modified = m.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_secs();
        Some(serde_json::json!({"name": p.file_name()?.to_string_lossy(), "size": m.len(), "modified": modified}))
    };
    let files = |d: &Path, pick: &dyn Fn(&str) -> bool| -> Vec<serde_json::Value> {
        let mut v: Vec<serde_json::Value> = std::fs::read_dir(d)
            .map(|r| r.flatten().map(|e| e.path()).filter(|p| p.is_file() && pick(&p.file_name().unwrap_or_default().to_string_lossy())).filter_map(|p| entry(&p)).collect())
            .unwrap_or_default();
        v.sort_by(|a, b| b["modified"].as_u64().cmp(&a["modified"].as_u64()));
        v
    };
    let crashes: Vec<serde_json::Value> = files(&crash_dir(), &|n| n.ends_with(".txt"))
        .into_iter()
        .map(|mut c| {
            let name = c["name"].as_str().unwrap_or("").to_string();
            // "<date>-<time>-session-<id>.txt"
            if let Some(i) = name.find("-session-") {
                c["session"] = name[i + 9..].trim_end_matches(".txt").into();
            }
            c["summary"] = crash_summary(&crash_dir().join(&name)).into();
            c["reason"] = crash_reason(&crash_dir().join(&name)).into();
            c
        })
        .collect();
    serde_json::json!({
        "dir": dir(),
        "logs": files(&dir(), &|n| n.ends_with(".log") || n.ends_with(".log.1")),
        "crashes": crashes,
    })
}

/// One line about a crash report: what happened.
pub fn crash_summary(p: &Path) -> String {
    let text = std::fs::read_to_string(p).unwrap_or_default();
    let field = |k: &str| text.lines().find_map(|l| l.strip_prefix(k)).map(str::trim).map(str::to_string);
    let mut s = field("What: ").unwrap_or_else(|| "crash".into());
    if let Some(m) = field("Message: ") {
        s = format!("{s}: {m}");
    }
    if let Some(how) = text.lines().find(|l| l.starts_with("The session process ")) {
        s = format!("{s}: it {}", how.trim_start_matches("The session process ").trim_end_matches('.'));
    }
    s
}

/// Why it crashed, as a sentence ("It was killed by signal 6 (SIGABRT,
/// aborted)." or the panic's message).
pub fn crash_reason(p: &Path) -> String {
    let text = std::fs::read_to_string(p).unwrap_or_default();
    // A panic's message says more than the exit code that followed it.
    if let Some(m) = text.lines().find_map(|l| l.strip_prefix("Message: ")) {
        return format!("It crashed: {m}");
    }
    text.lines().find_map(|l| l.strip_prefix("The session process ")).map(|how| format!("It {how}")).unwrap_or_default()
}

/// A log or crash report by its file name (as `list` gives it). Names with
/// path parts are refused.
pub fn read(name: &str, crash: bool) -> Option<String> {
    if name.is_empty() || name.contains(['/', '\\']) || name.starts_with('.') {
        return None;
    }
    let p = if crash { crash_dir().join(name) } else { dir().join(name) };
    if !p.is_file() {
        return None;
    }
    let len = std::fs::metadata(&p).ok()?.len();
    // Big logs: the end is what matters.
    if len > 4 << 20 {
        return Some(format!("(showing the end of a {} MB file)\n{}", len >> 20, tail(&p, 20_000)));
    }
    std::fs::read_to_string(&p).ok().or_else(|| std::fs::read(&p).ok().map(|b| String::from_utf8_lossy(&b).into_owned()))
}

/// Settings as TOML with anything secret-looking left out.
fn redacted_config(c: &crate::config::Config) -> String {
    fn walk(v: &mut toml::Value) {
        match v {
            toml::Value::Table(t) => {
                for (k, v) in t.iter_mut() {
                    let k = k.to_ascii_lowercase();
                    if ["password", "secret", "token"].iter().any(|s| k.contains(s)) {
                        *v = toml::Value::String("(hidden)".into());
                    } else {
                        walk(v);
                    }
                }
            }
            toml::Value::Array(a) => a.iter_mut().for_each(walk),
            _ => {}
        }
    }
    let Ok(mut v) = toml::Value::try_from(c) else { return "(unavailable)".into() };
    walk(&mut v);
    toml::to_string_pretty(&v).unwrap_or_default()
}

fn read_trim(p: &str) -> Option<String> {
    std::fs::read_to_string(p).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

/// The system, briefly: OS, kernel, CPU, memory, GPUs.
fn system_info() -> String {
    let mut out = String::new();
    let os = std::fs::read_to_string("/etc/os-release")
        .ok()
        .and_then(|t| t.lines().find_map(|l| l.strip_prefix("PRETTY_NAME=").map(|v| v.trim_matches('"').to_string())));
    out += &format!("OS: {}\n", os.unwrap_or_else(|| "unknown".into()));
    out += &format!("Kernel: {}\n", read_trim("/proc/sys/kernel/osrelease").unwrap_or_default());
    let cpu = std::fs::read_to_string("/proc/cpuinfo")
        .ok()
        .and_then(|t| t.lines().find_map(|l| l.strip_prefix("model name").map(|v| v.trim_start_matches([' ', '\t', ':']).to_string())));
    out += &format!("CPU: {} ({} threads)\n", cpu.unwrap_or_default(), std::thread::available_parallelism().map(|n| n.get()).unwrap_or(0));
    let mem = std::fs::read_to_string("/proc/meminfo")
        .ok()
        .and_then(|t| t.lines().find_map(|l| l.strip_prefix("MemTotal:").map(|v| v.trim().to_string())));
    out += &format!("Memory: {}\n", mem.unwrap_or_default());
    let mut gpus = Vec::new();
    if let Ok(entries) = std::fs::read_dir("/sys/class/drm") {
        let mut names: Vec<String> = entries.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).filter(|n| n.starts_with("renderD")).collect();
        names.sort();
        for n in names {
            let dev = format!("/sys/class/drm/{n}/device");
            let driver = std::fs::read_link(format!("{dev}/driver")).ok().and_then(|p| p.file_name().map(|f| f.to_string_lossy().into_owned()));
            let ids = format!("{}:{}", read_trim(&format!("{dev}/vendor")).unwrap_or_default(), read_trim(&format!("{dev}/device")).unwrap_or_default());
            gpus.push(format!("{n} ({}, {ids})", driver.unwrap_or_else(|| "?".into())));
        }
    }
    out += &format!("GPUs: {}\n", if gpus.is_empty() { "none found".into() } else { gpus.join("; ") });
    for var in ["XDG_CURRENT_DESKTOP", "XDG_SESSION_TYPE", "WEBDE_LOGIN_SESSION"] {
        if let Ok(v) = std::env::var(var) {
            out += &format!("{var}={v}\n");
        }
    }
    out
}

/// A bug report: everything useful in one text, to attach to an issue.
/// `client` is what the browser said about itself, if it asked.
pub fn report(config: &crate::config::Config, runtime_dir: &Path, client: Option<&str>) -> String {
    let mut out = String::new();
    out += "WebDE bug report\n";
    out += "Check it before sharing: it includes paths, app names and window titles from the logs.\n\n";
    out += &format!("Created: {} UTC\nBuild: {}\n", utc(now()), crate::sessions::BUILD_TEXT);
    if let Some(c) = client {
        out += &format!("Browser: {c}\n");
    }
    out += "\n## System\n";
    out += &system_info();
    if let Some((open, limit)) = open_files() {
        out += &format!("Open files (this process): {open} of {limit}\n");
    }
    out += "\n## Sessions\n";
    let sessions = crate::sessions::list(runtime_dir);
    if sessions.is_empty() {
        out += "(none running)\n";
    }
    for s in &sessions {
        let build = s.run.as_ref().map(|r| r.build.as_str()).unwrap_or("");
        let pid = s.run.as_ref().map(|r| r.pid).unwrap_or(0);
        let fds = std::fs::read_dir(format!("/proc/{pid}/fd")).map(|r| r.count().to_string()).unwrap_or_else(|_| "?".into());
        out += &format!("{} \"{}\" {}, build {build}, pid {pid}, {fds} open files\n", s.meta.id, s.meta.name, s.state);
    }
    out += "\n## Settings\n";
    out += &redacted_config(config);
    out += "\n## Crash reports (newest first)\n";
    let list = list();
    let crashes = list["crashes"].as_array().cloned().unwrap_or_default();
    if crashes.is_empty() {
        out += "(none)\n";
    }
    for (i, c) in crashes.iter().enumerate() {
        let name = c["name"].as_str().unwrap_or("");
        if i < 3 {
            out += &format!("\n### {name}\n{}\n", read(name, true).unwrap_or_default());
        } else {
            out += &format!("- {name}: {}\n", c["summary"].as_str().unwrap_or(""));
        }
    }
    out += &format!("\n## Server log (last 300 lines of {})\n{}\n", server_log().display(), tail(&server_log(), 300));
    for s in &sessions {
        let id = &s.meta.id;
        out += &format!("\n## Session {id} log (last 200 lines)\n{}\n", tail(&session_log(id), 200));
        out += &format!("\n## Session {id} apps' output (last 60 lines)\n{}\n", tail(&apps_log(id), 60));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates() {
        assert_eq!(utc(0), "1970-01-01 00:00:00");
        assert_eq!(utc(951_782_400), "2000-02-29 00:00:00");
        assert_eq!(utc(1_796_823_845), "2026-12-09 13:44:05");
    }

    #[test]
    fn rotation() {
        let d = std::env::temp_dir().join(format!("webde-log-test-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let p = d.join("x.log");
        let mut f = open_append(&p).unwrap();
        use std::io::Write;
        f.write_all(&[b'a'; 100]).unwrap();
        rotate_if_big(&p, 50);
        f.write_all(b"new").unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), b"new");
        assert_eq!(std::fs::read(rotated(&p)).unwrap().len(), 100);
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn panic_report() {
        let d = std::env::temp_dir().join(format!("webde-panic-test-{}", std::process::id()));
        // SAFETY: the only test that touches the environment.
        unsafe { std::env::set_var("WEBDE_LOG_DIR", &d) };
        let _ = WHO.set("session-test".into());
        let _ = OWN_LOG.set(session_log("test"));
        install_panic_hook();
        let _ = std::thread::Builder::new().name("worker".into()).spawn(|| panic!("boom")).unwrap().join();
        let _ = std::panic::take_hook();
        let found = session_crash("test").expect("a crash report");
        let text = std::fs::read_to_string(&found).unwrap();
        assert!(text.contains("Message: boom") && text.contains("\"worker\"") && text.contains("Backtrace:"), "{text}");
        assert_eq!(crash_summary(&found), "panic in thread \"worker\": boom");
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn names_are_checked() {
        assert!(read("../x", false).is_none());
        assert!(read("", true).is_none());
    }
}
