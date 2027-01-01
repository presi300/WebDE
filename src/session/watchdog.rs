//! Noticing a session that stopped responding.
//!
//! The session's main loop notes the time on every pass (`tick`). A thread
//! of its own checks it every second: if the loop has been stuck for
//! HANG_AFTER, it logs what the main thread is doing (from /proc: running
//! or waiting, and on what), and again once it's back. It also writes the
//! heartbeat file `<id>.alive` (when the loop last ran), which the server
//! reads to mark the session "not responding" (see sessions.rs): also when
//! the whole process is frozen, as the file then goes stale.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::LazyLock;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// The main loop counts as stuck after this long without a pass.
pub const HANG_AFTER: Duration = Duration::from_secs(5);
/// How often the watchdog checks and writes the heartbeat.
const CHECK_EVERY: Duration = Duration::from_secs(1);
/// The heartbeat file counts as stale (the process is frozen) after this.
pub const ALIVE_STALE: Duration = Duration::from_secs(10);

/// When the main loop last ran (ms since STARTED). Not by the clock on the
/// wall: that jumps when the computer was suspended or its clock is set, and
/// an idle loop, which may not run again for a while, would look stuck.
static LAST_LOOP: AtomicU64 = AtomicU64::new(0);
static STARTED: LazyLock<Instant> = LazyLock::new(Instant::now);

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

/// A pass of the main loop.
pub fn tick() {
    LAST_LOOP.store(STARTED.elapsed().as_millis() as u64, Ordering::Relaxed);
}

/// How long ago the main loop last ran.
fn age() -> Duration {
    STARTED.elapsed().saturating_sub(Duration::from_millis(LAST_LOOP.load(Ordering::Relaxed)))
}

pub fn alive_path(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{id}.alive"))
}

/// What the heartbeat file holds.
#[derive(serde::Serialize, serde::Deserialize)]
pub struct Alive {
    /// When the main loop last ran (Unix time, ms).
    pub main_loop: u64,
}

fn write_alive(path: &Path, age: Duration) {
    let last = now_ms().saturating_sub(age.as_millis() as u64);
    let tmp = path.with_extension("alive.tmp");
    if std::fs::write(&tmp, serde_json::to_vec(&Alive { main_loop: last }).unwrap_or_default()).is_ok() {
        let _ = std::fs::rename(&tmp, path);
    }
}

/// Start watching. Call from the main loop's thread (it's the one watched),
/// before the session reports itself running: the server reads a running
/// session without a heartbeat file as an older build's.
pub fn start(dir: &Path, id: &str) {
    tick();
    // SAFETY: gettid can't fail.
    let main_tid = unsafe { libc::gettid() };
    let path = alive_path(dir, id);
    write_alive(&path, age());
    let spawned = std::thread::Builder::new().name("watchdog".into()).spawn(move || {
        let mut stuck = Stuck::default();
        loop {
            std::thread::sleep(CHECK_EVERY);
            let age = age();
            write_alive(&path, age);
            match stuck.update(age) {
                Some(Change::Stuck) => tracing::warn!(
                    "the session's main loop has been stuck for {}s: its thread {}",
                    age.as_secs(),
                    describe(main_tid)
                ),
                Some(Change::Back(for_how_long)) => tracing::warn!("the session's main loop is running again after being stuck for {}s", for_how_long.as_secs()),
                None => {}
            }
        }
    });
    if let Err(e) = spawned {
        tracing::warn!("no watchdog for the session ({e})");
    }
}

#[derive(Debug, PartialEq)]
enum Change {
    Stuck,
    /// Running again, after being stuck for at least this long.
    Back(Duration),
}

/// Whether the loop is stuck, reported once per hang.
#[derive(Default)]
struct Stuck {
    longest: Option<Duration>,
}

impl Stuck {
    fn update(&mut self, age: Duration) -> Option<Change> {
        match (self.longest, age >= HANG_AFTER) {
            (None, true) => {
                self.longest = Some(age);
                Some(Change::Stuck)
            }
            (Some(l), true) => {
                self.longest = Some(l.max(age));
                None
            }
            (Some(l), false) => {
                self.longest = None;
                Some(Change::Back(l))
            }
            (None, false) => None,
        }
    }
}

/// What a thread of this process is doing, from /proc: its state, and
/// what it's waiting in (a lock, a pipe, a poll…) or that it's running.
fn describe(tid: i32) -> String {
    let task = format!("/proc/self/task/{tid}");
    let read = |f: &str| std::fs::read_to_string(format!("{task}/{f}")).map(|s| s.trim().to_string()).unwrap_or_default();
    let stat = read("stat");
    // "tid (comm) S ppid …": the state is the field after the name.
    let state = stat.rsplit_once(") ").and_then(|(_, rest)| rest.split(' ').next()).unwrap_or("?");
    let state = match state {
        "R" => "is running (busy: a loop?)",
        "S" => "is sleeping",
        "D" => "is in uninterruptible sleep (disk, a driver?)",
        "T" | "t" => "is stopped",
        "Z" => "is a zombie",
        _ => "is in an unknown state",
    };
    let wchan = read("wchan");
    let syscall = read("syscall");
    let syscall = syscall.split(' ').next().unwrap_or("");
    let waiting = if wchan.is_empty() || wchan == "0" { String::new() } else { format!(", waiting in {wchan}") };
    let call = match syscall {
        "" => String::new(),
        "running" | "-1" => ", not in a system call".into(),
        n => format!(", in system call {n}"),
    };
    format!("{tid} {state}{waiting}{call}")
}

/// Whether a session is responding, from its heartbeat file.
pub fn responding(dir: &Path, id: &str) -> bool {
    let path = alive_path(dir, id);
    let Ok(meta) = std::fs::metadata(&path) else { return true }; // an older build: no watchdog
    let fresh = meta.modified().ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age < ALIVE_STALE);
    let alive: Option<Alive> = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok());
    let looping = alive.is_some_and(|a| now_ms().saturating_sub(a.main_loop) < HANG_AFTER.as_millis() as u64);
    fresh && looping
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_hang_is_reported_once_then_its_end() {
        let mut s = Stuck::default();
        assert_eq!(s.update(Duration::from_millis(100)), None);
        assert_eq!(s.update(HANG_AFTER), Some(Change::Stuck));
        assert_eq!(s.update(HANG_AFTER * 3), None);
        assert_eq!(s.update(Duration::from_millis(5)), Some(Change::Back(HANG_AFTER * 3)));
        assert_eq!(s.update(Duration::from_millis(5)), None);
    }

    #[test]
    fn the_server_reads_how_long_ago_the_loop_ran() {
        let dir = std::env::temp_dir().join(format!("webde-watchdog-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = alive_path(&dir, "s");
        write_alive(&path, Duration::from_millis(300));
        assert!(responding(&dir, "s"));
        write_alive(&path, HANG_AFTER * 2);
        assert!(!responding(&dir, "s"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn describes_a_thread() {
        // SAFETY: gettid can't fail.
        let me = unsafe { libc::gettid() };
        let d = describe(me);
        assert!(d.starts_with(&me.to_string()) && d.contains("is running"), "{d}");
    }
}
