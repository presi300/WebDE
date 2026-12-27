//! An agent program and the Agent Client Protocol spoken with it
//! (https://agentclientprotocol.com): JSON-RPC over its stdin and stdout, a
//! message per line, asked from both sides. What is said is mod.rs's.

use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, mpsc};
use std::thread;
use std::time::Duration;

use serde_json::{Value, json};

/// The protocol's version spoken here.
const VERSION: u64 = 1;
/// How long a program has to answer that it's there: the first start of one
/// may still unpack itself.
const STARTS: Duration = Duration::from_secs(60);
/// The longest message taken from it. Pictures come along in them.
const MOST_LINE: u64 = 64 << 20;
/// How many of the last lines it wrote to stderr are kept, for telling why it
/// ended, and how much of each (characters).
const LAST_WORDS: usize = 5;
const WORDS: usize = 400;
/// After it was told to end, it's killed this much later.
const ENDS: Duration = Duration::from_secs(3);

const NO_METHOD: i64 = -32601;
/// The protocol's own error: it has to be logged in to first.
const NOT_LOGGED_IN: i64 = -32000;

/// What the program says by itself.
pub(super) enum Heard {
    /// `session/update`'s params.
    Update(Value),
    /// It wants the user's permission: the request's id and params.
    Asks(Value, Value),
    /// It's gone.
    Ended,
}

#[derive(Debug, PartialEq)]
pub(super) enum Failed {
    Ended,
    TookTooLong,
    NotLoggedIn,
    /// The program's own words.
    Said(String),
}

type Reply = Result<Value, Failed>;

pub(super) struct Agent {
    /// Which one this is, of all started.
    pub number: u64,
    pub command: String,
    /// What it can do (`initialize`'s answer).
    about: OnceLock<Value>,
    to: Mutex<Option<ChildStdin>>,
    waiting: Mutex<HashMap<u64, mpsc::Sender<Reply>>>,
    asked: AtomicU64,
    last_words: Mutex<VecDeque<String>>,
    ended: AtomicBool,
    /// Ended, and all of its last words are in `last_words`.
    heard_out: AtomicBool,
    group: i32,
}

impl Agent {
    /// Start it and agree on the protocol. `heard` is called on the thread
    /// that reads what it says: it mustn't wait for an answer there.
    pub fn start(command: &str, folder: &Path, heard: impl Fn(&Arc<Agent>, Heard) + Send + 'static) -> Result<Arc<Agent>, String> {
        static NUMBER: AtomicU64 = AtomicU64::new(1);
        let mut cmd = Command::new("sh");
        cmd.arg("-c").arg(command).current_dir(folder).env("PATH", super::known::path());
        cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        // What it starts itself mustn't open on this machine's own screen:
        // for windows it has WebDE's sessions.
        for var in crate::session::launch::env_remove().into_iter().chain(["WAYLAND_DISPLAY"]) {
            cmd.env_remove(var);
        }
        // Its own process session: Ctrl+C in the server's terminal isn't
        // for it, and it's ended together with what it started. The usual
        // open-file limit, not the server's raised one.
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
        let mut child = cmd.spawn().map_err(|e| format!("It can’t be started in {}: {e}.", folder.display()))?;
        let (out, err) = (child.stdout.take(), child.stderr.take());
        let agent = Arc::new(Agent {
            number: NUMBER.fetch_add(1, Ordering::Relaxed),
            command: command.into(),
            about: OnceLock::new(),
            to: Mutex::new(child.stdin.take()),
            waiting: Mutex::default(),
            asked: AtomicU64::new(1),
            last_words: Mutex::default(),
            ended: AtomicBool::new(false),
            heard_out: AtomicBool::new(false),
            group: child.id() as i32,
        });
        tracing::info!("chat: started {command:?} ({})", child.id());
        let errors = {
            let agent = agent.clone();
            thread::spawn(move || err.into_iter().for_each(|e| agent.read_errors(e)))
        };
        {
            let agent = agent.clone();
            thread::spawn(move || {
                if let Some(out) = out {
                    agent.read(out, &heard);
                }
                agent.end(child, errors);
                heard(&agent, Heard::Ended);
            });
        }
        let hello = json!({
            "protocolVersion": VERSION,
            "clientCapabilities": {"fs": {"readTextFile": false, "writeTextFile": false}, "terminal": false},
            "clientInfo": {"name": "webde", "title": "WebDE", "version": env!("CARGO_PKG_VERSION")},
        });
        let about = match agent.ask("initialize", hello, STARTS) {
            Ok(a) if a["protocolVersion"] == VERSION => a,
            Ok(a) => {
                agent.stop();
                return Err(format!("It uses version {} of the Agent Client Protocol, but WebDE supports version {VERSION}.", a["protocolVersion"]));
            }
            Err(e) => {
                agent.stop();
                return Err(match e {
                    Failed::Ended => {
                        // (Known as soon as it can't be written to: maybe before it was read.)
                        wait_for(2 * ENDS, &|| agent.heard_out.load(Ordering::Acquire));
                        agent.why_ended()
                    }
                    Failed::TookTooLong => "It started, but doesn’t respond over the Agent Client Protocol.".into(),
                    Failed::NotLoggedIn => "It isn’t logged in.".into(),
                    Failed::Said(s) => s,
                });
            }
        };
        let _ = agent.about.set(about);
        Ok(agent)
    }

    /// What it can do, by the name of the capability ("/loadSession").
    pub fn can(&self, what: &str) -> bool {
        let v = self.about.get().and_then(|a| a["agentCapabilities"].pointer(what));
        v.is_some_and(|v| !v.is_null() && *v != false)
    }

    pub fn has_ended(&self) -> bool {
        self.ended.load(Ordering::Acquire)
    }

    /// Why it ended, in a sentence or two.
    pub fn why_ended(&self) -> String {
        let words = self.last_words.lock().unwrap();
        match words.iter().rfind(|w| !w.trim().is_empty()) {
            Some(w) => format!("The program stopped. Its last message was: {w}"),
            None => "The program stopped without giving a reason.".into(),
        }
    }

    fn send(&self, msg: &Value) -> bool {
        let mut line = msg.to_string();
        line.push('\n');
        self.to.lock().unwrap().as_mut().is_some_and(|to| to.write_all(line.as_bytes()).and_then(|()| to.flush()).is_ok())
    }

    /// Ask it something; the answer comes to the receiver.
    pub fn begin(&self, method: &str, params: Value) -> mpsc::Receiver<Reply> {
        let (tx, rx) = mpsc::channel();
        let id = self.asked.fetch_add(1, Ordering::Relaxed);
        self.waiting.lock().unwrap().insert(id, tx);
        // (Ended meanwhile: nobody would take it out any more.)
        if !self.send(&json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params})) || self.has_ended() {
            self.waiting.lock().unwrap().remove(&id);
        }
        rx
    }

    pub fn ask(&self, method: &str, params: Value, within: Duration) -> Reply {
        self.begin(method, params).recv_timeout(within).unwrap_or_else(|e| {
            Err(if e == mpsc::RecvTimeoutError::Timeout { Failed::TookTooLong } else { Failed::Ended })
        })
    }

    pub fn tell(&self, method: &str, params: Value) {
        self.send(&json!({"jsonrpc": "2.0", "method": method, "params": params}));
    }

    /// Answer a question of its.
    pub fn answer(&self, id: &Value, result: Value) {
        self.send(&json!({"jsonrpc": "2.0", "id": id, "result": result}));
    }

    fn read(self: &Arc<Agent>, out: impl Read, heard: &impl Fn(&Arc<Agent>, Heard)) {
        let mut out = BufReader::new(out);
        let mut line = Vec::new();
        loop {
            line.clear();
            match (&mut out).take(MOST_LINE).read_until(b'\n', &mut line) {
                Ok(n) if n > 0 && line.ends_with(b"\n") => {}
                Ok(n) if n as u64 == MOST_LINE => return tracing::warn!("chat: {:?} sent more than fits in a message", self.command),
                _ => return,
            }
            let Ok(msg) = serde_json::from_slice::<Value>(&line) else {
                // (Some write a greeting there.)
                tracing::debug!("chat: not a message: {}", String::from_utf8_lossy(&line).trim_end());
                continue;
            };
            let id = &msg["id"];
            match msg["method"].as_str() {
                Some("session/update") => heard(self, Heard::Update(msg["params"].clone())),
                Some("session/request_permission") if !id.is_null() => heard(self, Heard::Asks(id.clone(), msg["params"].clone())),
                Some(method) if !id.is_null() => {
                    self.send(&json!({"jsonrpc": "2.0", "id": id, "error": {"code": NO_METHOD, "message": format!("WebDE has no {method}")}}));
                }
                Some(_) => {}
                None => {
                    let waits = id.as_u64().and_then(|id| self.waiting.lock().unwrap().remove(&id));
                    if let Some(tx) = waits {
                        let _ = tx.send(if msg["error"].is_object() { Err(failed(&msg["error"])) } else { Ok(msg["result"].clone()) });
                    }
                }
            }
        }
    }

    fn read_errors(&self, err: impl Read) {
        let mut err = BufReader::new(err);
        let mut line = Vec::new();
        while (&mut err).take(MOST_LINE).read_until(b'\n', &mut line).is_ok_and(|n| n > 0) {
            let text: String = String::from_utf8_lossy(&line).trim_end().chars().take(WORDS).collect();
            line.clear();
            tracing::debug!("chat: {text}");
            let mut words = self.last_words.lock().unwrap();
            words.push_back(text);
            if words.len() > LAST_WORDS {
                words.pop_front();
            }
        }
    }

    /// It closed its stdout: end what's left of it, and whoever waits.
    fn end(self: &Arc<Agent>, mut child: Child, errors: thread::JoinHandle<()>) {
        self.stop();
        // (Looked at without reaping it: until then its group's number is its.)
        wait_for(ENDS, &|| {
            // SAFETY: waitid writes into a siginfo of ours; zeroed is valid.
            unsafe {
                let mut info: libc::siginfo_t = std::mem::zeroed();
                libc::waitid(libc::P_PID, self.group as libc::id_t, &mut info, libc::WEXITED | libc::WNOHANG | libc::WNOWAIT) != 0 || info.si_pid() != 0
            }
        });
        self.signal(libc::SIGKILL);
        self.ended.store(true, Ordering::Release);
        let status = child.wait();
        // Its last words are in there. (Something that left its group may
        // hold that open.)
        wait_for(ENDS, &|| errors.is_finished());
        self.heard_out.store(true, Ordering::Release);
        tracing::info!("chat: {:?} ended ({})", self.command, status.map_or_else(|e| e.to_string(), |s| s.to_string()));
        self.waiting.lock().unwrap().clear();
    }

    fn signal(&self, signal: i32) {
        // SAFETY: plain kill(2) on the process group we made, not yet reaped.
        if !self.has_ended() {
            unsafe { libc::kill(-self.group, signal) };
        }
    }

    /// End it, and what it started.
    pub fn stop(self: &Arc<Agent>) {
        self.signal(libc::SIGTERM);
        // (Locked: it's being told something it doesn't read.)
        if let Ok(mut to) = self.to.try_lock() {
            *to = None;
        }
        let agent = self.clone();
        thread::spawn(move || {
            thread::sleep(ENDS);
            agent.signal(libc::SIGKILL);
        });
    }
}

fn failed(error: &Value) -> Failed {
    if error["code"] == NOT_LOGGED_IN {
        return Failed::NotLoggedIn;
    }
    // (Some say only here what went wrong.)
    let details = error["data"].as_str().or(error["data"]["details"].as_str()).or(error["data"]["message"].as_str());
    let message = error["message"].as_str().unwrap_or("It failed without giving a reason.");
    Failed::Said(match details {
        Some(d) if !message.contains(d) => format!("{message}: {d}"),
        _ => message.into(),
    })
}

fn wait_for(within: Duration, is_done: &dyn Fn() -> bool) {
    let until = std::time::Instant::now() + within;
    while !is_done() && std::time::Instant::now() < until {
        thread::sleep(Duration::from_millis(20));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn errors_in_its_words() {
        assert_eq!(failed(&json!({"code": -32000, "message": "Authentication required"})), Failed::NotLoggedIn);
        assert_eq!(failed(&json!({"code": 1, "message": "Internal error", "data": {"details": "no credit"}})), Failed::Said("Internal error: no credit".into()));
    }

    #[test]
    fn a_program_that_isnt_one() {
        let start = |cmd: &str| Agent::start(cmd, Path::new("/"), |_, _| {}).err().unwrap();
        assert_eq!(start("echo no such key >&2; exit 1"), "The program stopped. Its last message was: no such key");
        assert_eq!(start("true"), "The program stopped without giving a reason.");
        assert!(Agent::start("true", Path::new("/nowhere"), |_, _| {}).is_err());
    }
}
