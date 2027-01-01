//! Authentication prompts: WebDE is a polkit authentication agent, so
//! "authentication required" questions from the session's apps (pkexec,
//! mounting disks, gamemode, package managers…) appear in the page.
//!
//! polkit sends a request to the agent of the login session the asking
//! process belongs to. A process outside any login session (as WebDE's are
//! when it's started from a desktop's terminal or a systemd user service)
//! counts as part of the user's graphical session, whose desktop normally
//! has an agent already: the prompts then appear *there*, and WebDE can't
//! register (one agent per session). Started in a login session of its own
//! (a system service with `PAMName=login`, see docs/reference/polkit.md), WebDE is that
//! session's agent and gets its apps' prompts.
//!
//! The server registers the agent; prompts reach pages through a
//! long-polling API (`/api/auth`). Passwords are checked by polkit's helper
//! (`/run/polkit/agent-helper.socket`, or the setuid
//! `polkit-agent-helper-1`), which reports the result to polkit itself.

use std::collections::HashMap;
use std::future::Future;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::{Arc, Condvar, Mutex};
use std::task::{Context, Poll, Waker};
use std::time::Duration;

use serde_json::{Value as Json, json};
use zbus::{OwnedVariant, Variant};

use crate::services::dbus::call;

/// How often the agent's registration is checked (and retried).
const REGISTER_CHECK_EVERY: Duration = Duration::from_secs(30);
/// Before trying again after a wrong password: like a console login's
/// pause, without making a typo costly.
const RETRY_PAUSE: Duration = Duration::from_millis(300);
/// How often a running helper is checked for having exited.
const HELPER_POLL: Duration = Duration::from_millis(500);

const AGENT_PATH: &str = "/org/webde/PolicyKit1/AuthenticationAgent";
const HELPER_SOCKET: &str = "/run/polkit/agent-helper.socket";
const HELPERS: &[&str] = &[
    "/run/wrappers/bin/polkit-agent-helper-1",
    "/usr/lib/polkit-1/polkit-agent-helper-1",
    "/usr/libexec/polkit-agent-helper-1",
    "/usr/lib/policykit-1/polkit-agent-helper-1",
];

#[derive(Debug, zbus::DBusError)]
#[zbus(prefix = "org.freedesktop.PolicyKit1.Error")]
enum PkError {
    #[zbus(error)]
    ZBus(zbus::Error),
    Cancelled(String),
    Failed(String),
}

/// A one-shot value an async D-Bus method can wait for.
pub(crate) struct Slot<T> {
    v: Mutex<(Option<T>, Option<Waker>)>,
}

impl<T> Slot<T> {
    pub(crate) fn new() -> Self {
        Slot { v: Mutex::new((None, None)) }
    }

    pub(crate) fn put(&self, v: T) {
        let mut g = self.v.lock().unwrap();
        if g.0.is_none() {
            g.0 = Some(v);
            if let Some(w) = g.1.take() {
                w.wake();
            }
        }
    }
}

pub(crate) struct Wait<T>(pub(crate) Arc<Slot<T>>);

impl<T> Future for Wait<T> {
    type Output = T;
    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<T> {
        let mut g = self.0.v.lock().unwrap();
        match g.0.take() {
            Some(v) => Poll::Ready(v),
            None => {
                g.1 = Some(cx.waker().clone());
                Poll::Pending
            }
        }
    }
}

/// How the helper conversation ends.
enum Outcome {
    Done,
    Cancelled,
}

struct Request {
    id: u64,
    cookie: String,
    action: String,
    message: String,
    icon: String,
    /// pkexec's command line, if it's pkexec asking.
    command: String,
    users: Vec<String>,
    user: String,
    /// WebDE session of the asking process, if it's one of ours.
    session: Option<String>,
    /// What the helper asks (PAM prompt) and whether to show the typing.
    prompt: Option<(String, bool)>,
    /// How many prompts there were: the page may miss that there was none in
    /// between, and the next usually has the same words.
    asked: u32,
    error: String,
    info: String,
    /// Answers to the helper go here.
    writer: Option<Box<dyn Write + Send>>,
    /// Ends the current helper conversation (closing it).
    stop: Option<Box<dyn FnOnce() + Send>>,
    /// The last attempt ended without asking for anything (the account is
    /// locked, say), so another would too: not tried again by itself.
    given_up: bool,
    done: Arc<Slot<Outcome>>,
}

impl Request {
    fn json(&self) -> Json {
        json!({
            "id": self.id, "action": self.action, "message": self.message, "icon": self.icon,
            "command": self.command, "users": self.users, "user": self.user, "session": self.session,
            "prompt": self.prompt.as_ref().map(|p| &p.0), "echo": self.prompt.as_ref().is_some_and(|p| p.1),
            "asked": self.asked, "error": self.error, "info": self.info,
        })
    }
}

#[derive(Default)]
struct Inner {
    version: u64,
    next: u64,
    requests: Vec<Request>,
    /// Whether prompts come here, and why not.
    status: String,
    registered: bool,
}

/// The agent's state, shared with the HTTP API.
pub struct Auth {
    inner: Mutex<Inner>,
    cv: Condvar,
    /// The runtime directory (to tell which session a process is in).
    dir: PathBuf,
}

impl Auth {
    pub fn start(dir: PathBuf) -> Arc<Auth> {
        let auth = Arc::new(Auth { inner: Mutex::new(Inner { status: "starting".into(), ..Default::default() }), cv: Condvar::new(), dir });
        let a = auth.clone();
        std::thread::Builder::new()
            .name("polkit".into())
            .spawn(move || a.register_loop())
            .ok();
        auth
    }

    fn changed(&self, g: &mut Inner) {
        g.version += 1;
        self.cv.notify_all();
    }

    fn set_status(&self, registered: bool, status: String) {
        let mut g = self.inner.lock().unwrap();
        if g.status != status || g.registered != registered {
            g.status = status;
            g.registered = registered;
            self.changed(&mut g);
        }
    }

    /// Register, and keep trying while another agent has the session (it
    /// may go away) or polkit isn't there.
    fn register_loop(self: Arc<Self>) {
        let conn = zbus::connection::Builder::system()
            .serve_at(AGENT_PATH, Agent { auth: self.clone() })
            .build();
        let conn = match zbus::block_on(conn) {
            Ok(c) => c,
            Err(e) => {
                tracing::warn!("authentication prompts unavailable (no system bus): {e}");
                self.set_status(false, format!("The system’s message bus (D-Bus) isn’t available: {e}"));
                return;
            }
        };
        let mut said = String::new();
        loop {
            if !self.inner.lock().unwrap().registered {
                let (ok, status) = register(&conn);
                if status != said {
                    if ok {
                        tracing::info!("authentication agent: {status}");
                    } else {
                        // (As usual where a desktop runs already. Settings says it too.)
                        tracing::info!("authentication prompts won't come to WebDE: {status}");
                    }
                    said = status.clone();
                }
                self.set_status(ok, status);
            }
            std::thread::sleep(REGISTER_CHECK_EVERY);
        }
    }

    /// Wait (up to `timeout`) for something newer than `since`.
    pub fn wait(&self, since: u64, timeout: Duration) -> Json {
        let g = self.inner.lock().unwrap();
        let (g, _) = self.cv.wait_timeout_while(g, timeout, |g| g.version <= since).unwrap();
        json!({
            "version": g.version, "registered": g.registered, "status": g.status,
            "requests": g.requests.iter().map(Request::json).collect::<Vec<_>>(),
        })
    }

    /// The page's answer: a response to the prompt, another user, or cancel.
    pub fn answer(self: &Arc<Self>, id: u64, response: Option<String>, user: Option<String>, cancel: bool) -> bool {
        let mut g = self.inner.lock().unwrap();
        let Some(i) = g.requests.iter().position(|r| r.id == id) else { return false };
        if cancel {
            let r = g.requests.remove(i);
            if let Some(stop) = r.stop {
                stop();
            }
            r.done.put(Outcome::Cancelled);
            self.changed(&mut g);
            return true;
        }
        if let Some(u) = user.filter(|u| *u != g.requests[i].user && g.requests[i].users.contains(u)) {
            let r = &mut g.requests[i];
            r.user = u;
            r.prompt = None;
            r.error.clear();
            if let Some(stop) = r.stop.take() {
                stop(); // its end starts the next attempt, as the new user
            }
            let start = std::mem::take(&mut r.given_up);
            self.changed(&mut g);
            drop(g);
            if start {
                self.attempt(id);
            }
            return true;
        }
        if let Some(text) = response {
            let r = &mut g.requests[i];
            if r.prompt.take().is_some() {
                r.error.clear();
                if let Some(w) = r.writer.as_mut() {
                    let _ = w.write_all(format!("{}\n", text.replace('\n', " ")).as_bytes());
                    let _ = w.flush();
                }
            }
            self.changed(&mut g);
        }
        true
    }

    fn begin(self: &Arc<Self>, action: String, message: String, icon: String, details: HashMap<String, String>, cookie: String, users: Vec<String>) -> Arc<Slot<Outcome>> {
        let pid = ["polkit.subject-pid", "polkit.caller-pid"].iter().find_map(|k| details.get(*k)?.parse::<i32>().ok());
        let session = pid.and_then(|p| session_of(&self.dir, p));
        let me = current_user();
        let user = if users.contains(&me) { me } else { users.first().cloned().unwrap_or(me) };
        let command = details.get("command_line").cloned().unwrap_or_default();
        let done = Arc::new(Slot { v: Mutex::new((None, None)) });
        let id = {
            let mut g = self.inner.lock().unwrap();
            g.next += 1;
            let id = g.next;
            tracing::info!("authentication asked for {action} ({}), as {user}", session.as_deref().unwrap_or("not a WebDE session"));
            g.requests.push(Request {
                id, cookie, action, message, icon, command, users, user, session, prompt: None,
                asked: 0, error: String::new(), info: String::new(), writer: None, stop: None, given_up: false, done: done.clone(),
            });
            self.changed(&mut g);
            id
        };
        self.attempt(id);
        done
    }

    fn cancel_cookie(&self, cookie: &str) {
        let mut g = self.inner.lock().unwrap();
        if let Some(i) = g.requests.iter().position(|r| r.cookie == cookie) {
            let r = g.requests.remove(i);
            if let Some(stop) = r.stop {
                stop();
            }
            r.done.put(Outcome::Cancelled);
            self.changed(&mut g);
        }
    }

    /// Start a conversation with polkit's helper for request `id`.
    fn attempt(self: &Arc<Self>, id: u64) {
        let (user, cookie) = {
            let g = self.inner.lock().unwrap();
            let Some(r) = g.requests.iter().find(|r| r.id == id) else { return };
            (r.user.clone(), r.cookie.clone())
        };
        let started = helper(&user, &cookie);
        let (reader, writer, stop) = match started {
            Ok(x) => x,
            Err(e) => {
                tracing::warn!("polkit helper: {e}");
                let mut g = self.inner.lock().unwrap();
                if let Some(i) = g.requests.iter().position(|r| r.id == id) {
                    let r = g.requests.remove(i);
                    r.done.put(Outcome::Cancelled);
                    self.changed(&mut g);
                }
                return;
            }
        };
        {
            let mut g = self.inner.lock().unwrap();
            let Some(r) = g.requests.iter_mut().find(|r| r.id == id) else {
                stop();
                return;
            };
            r.writer = Some(writer);
            r.stop = Some(stop);
        }
        let auth = self.clone();
        std::thread::spawn(move || {
            if auth.converse(id, reader) {
                std::thread::sleep(RETRY_PAUSE);
                auth.attempt(id);
            }
        });
    }

    /// Follow the helper's conversation to its end. Whether to try again.
    fn converse(&self, id: u64, reader: impl std::io::Read) -> bool {
        let (mut success, mut asked, mut said) = (false, false, false);
        for line in BufReader::new(reader).lines() {
            let Ok(line) = line else { break };
            let line = unescape(&line);
            let mut g = self.inner.lock().unwrap();
            let Some(r) = g.requests.iter_mut().find(|r| r.id == id) else { return false };
            if let Some(t) = line.strip_prefix("PAM_PROMPT_ECHO_OFF ") {
                r.prompt = Some((t.to_string(), false));
                r.asked += 1;
                asked = true;
            } else if let Some(t) = line.strip_prefix("PAM_PROMPT_ECHO_ON ") {
                r.prompt = Some((t.to_string(), true));
                r.asked += 1;
                asked = true;
            } else if let Some(t) = line.strip_prefix("PAM_ERROR_MSG ") {
                r.error = t.to_string();
                said = true;
            } else if let Some(t) = line.strip_prefix("PAM_TEXT_INFO ") {
                r.info = t.to_string();
            } else if line.starts_with("SUCCESS") {
                success = true;
                break;
            } else if line.starts_with("FAILURE") {
                break;
            }
            self.changed(&mut g);
        }
        let mut g = self.inner.lock().unwrap();
        let Some(i) = g.requests.iter().position(|r| r.id == id) else { return false };
        if success {
            let r = g.requests.remove(i);
            tracing::info!("authenticated for {}", r.action);
            r.done.put(Outcome::Done);
            self.changed(&mut g);
            return false;
        }
        // Wrong password (or another user picked, which took `stop`): ask
        // again. Not if nothing was asked: that would go on forever.
        let r = &mut g.requests[i];
        r.given_up = !asked && r.stop.is_some();
        r.writer = None;
        r.stop = None;
        r.prompt = None;
        if r.given_up {
            tracing::warn!("authenticating {} for {} ended without a question", r.user, r.action);
            if !said {
                r.error = if r.users.len() > 1 { "This user can’t be authenticated now. Choose another user, or cancel." } else { "This user can’t be authenticated now." }.into();
            }
        } else if r.error.is_empty() {
            r.error = "Authentication failed. Try again.".into();
        }
        let again = !r.given_up;
        self.changed(&mut g);
        again
    }
}

type Helper = (Box<dyn std::io::Read + Send>, Box<dyn Write + Send>, Box<dyn FnOnce() + Send>);

/// Open a conversation with polkit's helper: the socket-activated one if
/// the system has it, else the setuid program.
fn helper(user: &str, cookie: &str) -> Result<Helper, String> {
    if std::path::Path::new(HELPER_SOCKET).exists() {
        match std::os::unix::net::UnixStream::connect(HELPER_SOCKET) {
            Ok(s) => {
                let mut w = s.try_clone().map_err(|e| e.to_string())?;
                w.write_all(format!("{user}\n{cookie}\n").as_bytes()).map_err(|e| e.to_string())?;
                let closer = s.try_clone().map_err(|e| e.to_string())?;
                return Ok((Box::new(s), Box::new(w), Box::new(move || {
                    let _ = closer.shutdown(std::net::Shutdown::Both);
                })));
            }
            Err(e) => tracing::warn!("{HELPER_SOCKET}: {e}; trying the setuid helper"),
        }
    }
    let path = HELPERS.iter().find(|p| std::path::Path::new(p).exists()).ok_or("polkit-agent-helper-1 not found")?;
    let mut child = std::process::Command::new(path)
        .arg(user)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| format!("{path}: {e}"))?;
    let mut stdin = child.stdin.take().unwrap();
    stdin.write_all(format!("{cookie}\n").as_bytes()).map_err(|e| e.to_string())?;
    let stdout = child.stdout.take().unwrap();
    let child = Arc::new(Mutex::new(child));
    let c = child.clone();
    std::thread::spawn(move || {
        // Reap it once it's done.
        loop {
            if let Ok(Some(_)) = c.lock().unwrap().try_wait() {
                return;
            }
            std::thread::sleep(HELPER_POLL);
        }
    });
    Ok((Box::new(stdout), Box::new(stdin), Box::new(move || {
        let _ = child.lock().unwrap().kill();
    })))
}

/// The helper escapes its lines like C strings.
fn unescape(s: &str) -> String {
    let mut out = String::new();
    let mut it = s.chars();
    while let Some(c) = it.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        match it.next() {
            Some('n') => out.push('\n'),
            Some('t') => out.push('\t'),
            Some('r') => out.push('\r'),
            Some(o) => out.push(o),
            None => {}
        }
    }
    out
}

/// Register with polkit for the login session WebDE's processes count as.
fn register(conn: &zbus::Connection) -> (bool, String) {
    let locale = std::env::var("LC_ALL").or_else(|_| std::env::var("LC_MESSAGES")).or_else(|_| std::env::var("LANG")).unwrap_or_else(|_| "C".into());
    let (subject, what): ((&str, HashMap<&str, Variant>), String) = if let Some(pid) = std::env::var("WEBDE_POLKIT_TEST_PID").ok().and_then(|p| p.parse::<u32>().ok()) {
        // For testing: one process's requests only.
        let start = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok().and_then(|s| s.rsplit(')').next()?.split_whitespace().nth(19)?.parse::<u64>().ok()).unwrap_or(0);
        (("unix-process", HashMap::from([("pid", Variant::U32(pid)), ("start-time", Variant::U64(start))])), format!("process {pid}"))
    } else {
        match login_session(conn) {
            Some((id, own)) => (
                ("unix-session", HashMap::from([("session-id", Variant::from(id.clone()))])),
                if own { format!("login session {id}") } else { format!("login session {id} (the server’s graphical session)") },
            ),
            None => return (false, "WebDE isn’t running in a login session, so it can’t receive password prompts. Start it in a login session, as described under Password prompts in the documentation.".into()),
        }
    };
    let r = call(conn, "org.freedesktop.PolicyKit1", "/org/freedesktop/PolicyKit1/Authority", "org.freedesktop.PolicyKit1.Authority", "RegisterAuthenticationAgent", &(subject, locale, AGENT_PATH));
    match r {
        Ok(_) => (true, format!("Password prompts for {what} appear in WebDE.")),
        Err(e) if e.to_string().contains("already exists") => (
            false,
            format!("Password prompts for {what} appear in the desktop that’s running on the server, not in WebDE. To get them here, start WebDE in a login session of its own, as described under Password prompts in the documentation."),
        ),
        Err(e) => (false, format!("The system’s authorization service (polkit) refused: {e}")),
    }
}

/// The login session polkit puts WebDE's processes in: its own, or (when
/// it has none) the user's graphical session. `true`: its own.
fn login_session(conn: &zbus::Connection) -> Option<(String, bool)> {
    let pid = std::process::id();
    if let Ok(r) = call(conn, "org.freedesktop.login1", "/org/freedesktop/login1", "org.freedesktop.login1.Manager", "GetSessionByPID", &(pid,))
        && let Ok(path) = r.body().deserialize::<zbus::OwnedObjectPath>()
        && let Some(id) = get_prop(conn, path.as_str(), "org.freedesktop.login1.Session", "Id").and_then(|v| String::try_from(v).ok())
    {
        return Some((id, true));
    }
    // SAFETY: getuid has no preconditions.
    let uid = unsafe { libc::getuid() };
    let r = call(conn, "org.freedesktop.login1", "/org/freedesktop/login1", "org.freedesktop.login1.Manager", "GetUser", &(uid,)).ok()?;
    let user: zbus::OwnedObjectPath = r.body().deserialize().ok()?;
    let display = get_prop(conn, user.as_str(), "org.freedesktop.login1.User", "Display")?;
    let (id, _): (String, zbus::OwnedObjectPath) = display.try_into().ok()?;
    (!id.is_empty()).then_some((id, false))
}

/// Logging out of the machine can end WebDE and its sessions; say so at
/// start-up (a thread: the system bus may be slow). Not for the login's
/// own WebDE (`WEBDE_LOGIN_SESSION`), which is meant to end with it.
pub fn check_logout() {
    std::thread::spawn(|| {
        let Ok(conn) = zbus::block_on(zbus::Connection::system()) else { return };
        let kills = get_prop(&conn, "/org/freedesktop/login1", "org.freedesktop.login1.Manager", "KillUserProcesses").and_then(|v| bool::try_from(v).ok()).unwrap_or(false);
        // SAFETY: getuid has no preconditions.
        let uid = unsafe { libc::getuid() };
        let linger = call(&conn, "org.freedesktop.login1", "/org/freedesktop/login1", "org.freedesktop.login1.Manager", "GetUser", &(uid,))
            .ok()
            .and_then(|r| r.body().deserialize::<zbus::OwnedObjectPath>().ok())
            .and_then(|user| get_prop(&conn, user.as_str(), "org.freedesktop.login1.User", "Linger"))
            .and_then(|v| bool::try_from(v).ok())
            .unwrap_or(false);
        // Our cgroup: a login's (session-N.scope) or the user's service
        // manager's (user@UID.service).
        let cgroup = std::fs::read_to_string("/proc/self/cgroup").unwrap_or_default();
        let scope = cgroup.lines().filter_map(|l| l.rsplit('/').next()).find(|u| u.starts_with("session-") && u.ends_with(".scope")).map(String::from);
        let service = cgroup.contains("/user@");
        match logout_risk(kills, linger, scope.as_deref(), service) {
            Some(Logout::WithLogin(scope)) => tracing::warn!(
                "WebDE runs in your login ({scope}), and logind ends a login's processes when it logs out (KillUserProcesses): \
                 its sessions and their apps will end when you log out. To keep them, run WebDE as a systemd user service \
                 (the NixOS module's mode = \"user\") with `loginctl enable-linger` (see docs/guide/sessions.md)"
            ),
            Some(Logout::WithLastLogin) => tracing::info!(
                "WebDE stops when you log out of your last login (logind then stops your user services); \
                 `loginctl enable-linger` keeps it running"
            ),
            None => {}
        }
    });
}

#[derive(Debug, PartialEq)]
enum Logout<'a> {
    /// Logging out of this login ends it.
    WithLogin(&'a str),
    /// Logging out of every login ends it.
    WithLastLogin,
}

fn logout_risk<'a>(kill_user_processes: bool, linger: bool, scope: Option<&'a str>, user_service: bool) -> Option<Logout<'a>> {
    match scope {
        Some(s) if kill_user_processes => Some(Logout::WithLogin(s)),
        None if user_service && !linger => Some(Logout::WithLastLogin),
        _ => None,
    }
}

fn get_prop(conn: &zbus::Connection, path: &str, iface: &str, name: &str) -> Option<OwnedVariant> {
    let r = call(conn, "org.freedesktop.login1", path, "org.freedesktop.DBus.Properties", "Get", &(iface, name)).ok()?;
    let v: OwnedVariant = r.body().deserialize().ok()?;
    // Get returns a variant: unwrap it.
    match &*v {
        Variant::Variant(inner) => OwnedVariant::try_from(inner.as_ref()).ok(),
        _ => Some(v),
    }
}

pub(crate) fn current_user() -> String {
    // SAFETY: getuid has no preconditions.
    user_name(unsafe { libc::getuid() }).unwrap_or_default()
}

fn user_name(uid: u32) -> Option<String> {
    // SAFETY: getpwuid returns static storage or null; we copy out at once.
    unsafe {
        let pw = libc::getpwuid(uid);
        if pw.is_null() {
            return None;
        }
        Some(std::ffi::CStr::from_ptr((*pw).pw_name).to_string_lossy().into_owned())
    }
}

/// The users a group's identity stands for (polkit's admin identities can
/// be groups, like wheel).
fn group_members(gid: u32) -> Vec<String> {
    let mut out = Vec::new();
    // SAFETY: getgrgid/getpwent return static storage; copied out at once.
    unsafe {
        let gr = libc::getgrgid(gid);
        if !gr.is_null() {
            let mut m = (*gr).gr_mem;
            while !m.is_null() && !(*m).is_null() {
                out.push(std::ffi::CStr::from_ptr(*m).to_string_lossy().into_owned());
                m = m.add(1);
            }
        }
        libc::setpwent();
        loop {
            let pw = libc::getpwent();
            if pw.is_null() {
                break;
            }
            if (*pw).pw_gid == gid {
                out.push(std::ffi::CStr::from_ptr((*pw).pw_name).to_string_lossy().into_owned());
            }
        }
        libc::endpwent();
    }
    out
}

/// Which WebDE session a process (or its parents) belongs to.
fn session_of(dir: &std::path::Path, mut pid: i32) -> Option<String> {
    let sessions = crate::sessions::list(dir);
    for _ in 0..32 {
        if let Ok(env) = std::fs::read(format!("/proc/{pid}/environ")) {
            for var in env.split(|&b| b == 0) {
                let var = String::from_utf8_lossy(var);
                for s in &sessions {
                    let Some(run) = &s.run else { continue };
                    let buses = crate::services::dbus::env_marks(dir, &s.meta.id);
                    if var == format!("WAYLAND_DISPLAY={}", run.wayland_display) || buses.iter().any(|b| *b == var) {
                        return Some(s.meta.id.clone());
                    }
                }
            }
        }
        let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
        let ppid: i32 = stat.rsplit(')').next()?.split_whitespace().nth(1)?.parse().ok()?;
        if ppid <= 1 {
            return None;
        }
        pid = ppid;
    }
    None
}

struct Agent {
    auth: Arc<Auth>,
}

#[zbus::interface(name = "org.freedesktop.PolicyKit1.AuthenticationAgent")]
impl Agent {
    async fn begin_authentication(
        &self,
        action_id: String,
        message: String,
        icon_name: String,
        details: HashMap<String, String>,
        cookie: String,
        identities: Vec<(String, HashMap<String, OwnedVariant>)>,
    ) -> Result<(), PkError> {
        let mut users: Vec<String> = Vec::new();
        for (kind, d) in &identities {
            let id = |k: &str| d.get(k).and_then(|v| match &**v {
                Variant::U32(n) => Some(*n),
                Variant::I32(n) => Some(*n as u32),
                _ => None,
            });
            match kind.as_str() {
                "unix-user" => users.extend(id("uid").and_then(user_name)),
                "unix-group" => users.extend(id("gid").map(group_members).unwrap_or_default()),
                _ => {}
            }
        }
        let mut seen = std::collections::HashSet::new();
        users.retain(|u| seen.insert(u.clone()));
        if users.is_empty() {
            return Err(PkError::Failed("no user to authenticate as".into()));
        }
        let done = self.auth.begin(action_id, message, icon_name, details, cookie, users);
        match Wait(done).await {
            Outcome::Done => Ok(()),
            Outcome::Cancelled => Err(PkError::Cancelled("cancelled".into())),
        }
    }

    async fn cancel_authentication(&self, cookie: String) {
        self.auth.cancel_cookie(&cookie);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_conversation_without_a_question_is_not_repeated() {
        let auth = Auth { inner: Mutex::default(), cv: Condvar::new(), dir: PathBuf::new() };
        let ask = |stop: bool, said: &str| {
            let done = Arc::new(Slot::new());
            let mut g = auth.inner.lock().unwrap();
            g.requests = vec![Request {
                id: 1, cookie: String::new(), action: "test".into(), message: String::new(), icon: String::new(), command: String::new(),
                users: vec!["a".into()], user: "a".into(), session: None, prompt: None, asked: 0, error: String::new(), info: String::new(),
                writer: None, stop: stop.then(|| Box::new(|| ()) as Box<dyn FnOnce() + Send>), given_up: false, done,
            }];
            drop(g);
            let again = auth.converse(1, said.as_bytes());
            let g = auth.inner.lock().unwrap();
            (again, g.requests.first().map(|r| (r.given_up, r.error.clone())))
        };
        // A wrong password: asked again.
        assert_eq!(ask(true, "PAM_PROMPT_ECHO_OFF Password:\nFAILURE\n"), (true, Some((false, "Authentication failed. Try again.".into()))));
        // The account is locked: said, and left at that.
        assert_eq!(ask(true, "PAM_ERROR_MSG The account is locked.\nFAILURE\n"), (false, Some((true, "The account is locked.".into()))));
        assert_eq!(ask(true, ""), (false, Some((true, "This user can’t be authenticated now.".into()))));
        // Another user was picked before this one was asked anything.
        assert!(ask(false, "").0);
        assert_eq!(ask(true, "SUCCESS\n"), (false, None));
    }

    #[test]
    fn logging_out_ends_webde_when() {
        // Started in a login, with KillUserProcesses: with that login.
        assert_eq!(logout_risk(true, false, Some("session-3.scope"), false), Some(Logout::WithLogin("session-3.scope")));
        assert_eq!(logout_risk(true, true, Some("session-3.scope"), false), Some(Logout::WithLogin("session-3.scope")));
        // Without it (the default on NixOS), it outlives the login.
        assert_eq!(logout_risk(false, false, Some("session-3.scope"), false), None);
        // A user service: with the last login, unless lingering.
        assert_eq!(logout_risk(true, false, None, true), Some(Logout::WithLastLogin));
        assert_eq!(logout_risk(false, true, None, true), None);
        // A system service: neither.
        assert_eq!(logout_risk(true, false, None, false), None);
    }
}
