//! The front server: serves the web client and its API, and connects tabs
//! to sessions.
//!
//! - `GET /...`: the web client (embedded in the binary).
//! - `/api/...`: sessions, settings, the shell's layout, installed apps and
//!   their icons (JSON).
//! - WebSocket `/s/<session id>`: proxied byte for byte to the session's
//!   unix socket, where the session's compositor speaks the desktop
//!   protocol. (`/` connects to the oldest session, creating one if there
//!   is none.)
//! - WebSocket `/share`: a page that shares its device (sharing.rs).
//! - WebSocket `/chat`: a page that shows the chat (chat/).
//!
//! The server holds no desktop state: sessions keep running when it exits,
//! and it finds them again when it restarts.
//!
//! Where things are:
//! - this file: starting up, accepting connections, routing a request
//!   (`handle`), and whether its device may do anything (`lock_now`,
//!   `sweep`);
//! - listen.rs: where it listens (`listen`, and the networks chosen);
//! - http.rs: connections, requests and responses, the embedded client;
//! - parse.rs: reading requests, queries, cookies and origins (fuzzed);
//! - login.rs: `/login`, `/handoff`, the login service's calls, passwords;
//! - proxy.rs: a tab's WebSocket to its session;
//! - sharing.rs: devices that share their microphone and speakers;
//! - chat/: conversations with an agent program on this machine;
//! - tls.rs: HTTPS, and which certificate a name gets;
//! - tailscale.rs: Tailscale's name, certificate, and who's connecting;
//! - vpn.rs: VPN connections through NetworkManager;
//! - api/: the JSON API, by area.

use std::borrow::Cow;
use std::collections::HashMap;
use std::io::{ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use crate::config::{self, Cli, Config};
use crate::settings::{self, Layers};
use crate::{icons, sessions, web};

/// How often locked devices lose their connections and active ones are
/// marked as used (see `sweep`).
const SWEEP_EVERY: Duration = Duration::from_secs(15);
/// A new connection has this long to send its first byte.
const FIRST_BYTE_TIMEOUT: Duration = Duration::from_secs(30);
/// Open connections allowed from one address (not loopback), and from
/// all together. A tab holds a few (the page's requests, a WebSocket per
/// session shown): this is dozens of tabs, while one host can't use up
/// the server's threads.
const MAX_CONNS_PER_ADDR: usize = 256;
const MAX_CONNS: usize = 2048;
/// Refused connections are logged at most this often.
const LIMIT_WARN_EVERY: Duration = Duration::from_secs(60);

mod api;
mod chat;
pub mod cursors;
pub mod fonts;
pub mod hostapps;
mod http;
pub mod link;
pub mod kiosk;
pub mod listen;
mod mcp;
mod shaders;
mod shell;
pub use shell::licences;
pub mod tailscale;
pub mod tls;
pub mod vpn;
mod login;
pub mod monitor;
pub(crate) mod parse;
pub mod polkit;
mod proxy;
pub mod sharing;
mod wallpapers;
mod zip;

use self::http::*;
use self::shell::ShellFiles;
use self::parse::*;
use self::login::*;
pub use self::login::link_urls;
use self::proxy::*;
use self::api::serve_api;

struct Server {
    /// The WebDE password (see password.rs).
    password: crate::login::password::Password,
    /// Recent wrong passwords on devices other than the kiosk (all of them
    /// together, against guessing with several stolen devices).
    unlock_failures: Mutex<std::collections::VecDeque<u64>>,
    /// Held while a password is tried (see `try_password`).
    trying_password: Mutex<()>,
    cli: Cli,
    /// The settings as last readable, and what's wrong with them since (see
    /// `current_config`).
    last_config: Mutex<(Config, String)>,
    config_path: PathBuf,
    dir: PathBuf,
    /// Where it listens (listen.rs).
    listening: listen::Listening,
    /// HTTPS (see tls.rs); `None` when off or unavailable.
    tls: Option<Arc<rustls::ServerConfig>>,
    /// Tailscale, where it's installed (tailscale.rs).
    tailscale: tailscale::Tailscale,
    /// Tell browsers to use only HTTPS here (HSTS): with a certificate of
    /// the user's own (browsers ignore it from a self-signed one anyway).
    hsts: bool,
    /// Open connections per address (see `Slot`).
    addr_conns: Mutex<HashMap<std::net::IpAddr, usize>>,
    /// Open connections (tabs) per session, and whose.
    attached: Mutex<HashMap<String, Vec<Viewer>>>,
    /// Each session's still, as a page last showed it (in memory only).
    previews: Mutex<HashMap<String, Preview>>,
    /// Serializes session creation (so two tabs opening at once don't
    /// both create "the first" session).
    creating: Mutex<()>,
    /// Authentication prompts (the polkit agent).
    auth: Arc<crate::server::polkit::Auth>,
    /// Bytes streamed per session (for the system monitor).
    traffic: crate::server::monitor::Counters,
    started: Instant,
    /// Different each time the server starts: a tab that finds it changed
    /// shows the session picker instead of the sessions it had open.
    start_id: String,
    /// Logged-in browsers (see access.rs).
    access: crate::login::access::Access,
    /// AI assistants and their keys.
    assistants: crate::login::assistants::Assistants,
    /// Paired login services (see trust.rs).
    trust: crate::login::trust::Trust,
    port: u16,
    /// The web page: the built-in shell or one from a folder.
    shell: ShellFiles,
    /// Open session connections per device, to cut them off when the
    /// device is logged out.
    conns: Mutex<HashMap<String, Vec<(u64, Conn)>>>,
    /// Devices sharing their microphone and speakers.
    sharing: sharing::Sharing,
    /// Conversations with an agent program.
    chat: Arc<chat::Chat>,
}

pub fn run(cli: Cli, config: Config) -> Result<(), Box<dyn std::error::Error>> {
    // The kiosk's sway (the login session's) includes this; written before
    // it starts.
    kiosk::write(&config.kiosk);
    crate::logging::raise_file_limit();
    let shell = match ShellFiles::open(config.shell_dir.as_deref()) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("webde: {e}");
            std::process::exit(1);
        }
    };
    let dir = cli.runtime_dir.clone().unwrap_or_else(sessions::default_dir);
    sessions::ensure_dir(&dir)?;
    let listener = match TcpListener::bind(&config.listen) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("webde: can't listen on {}: {e}", config.listen);
            std::process::exit(1);
        }
    };
    let main = listener.local_addr()?;
    let port = main.port();
    let tls_dir = cli.config_path().parent().map(|p| p.join("tls")).unwrap_or_else(|| PathBuf::from("tls"));
    let (tls, certs) = if config.tls {
        match crate::server::tls::server_config(config.tls_cert.as_deref(), config.tls_key.as_deref(), &tls_dir) {
            Ok((c, certs)) => (Some(c), Some(certs)),
            Err(e) => {
                tracing::warn!("HTTPS unavailable: {e}");
                (None, None)
            }
        }
    } else {
        (None, None)
    };
    crate::logging::spawn_watcher(vec![crate::logging::server_log()], None);
    crate::logging::prune_sessions(&sessions::list(&dir).into_iter().map(|s| s.meta.id).collect::<Vec<_>>());
    let dir_for_auth = dir.clone();
    let config_dir = cli.config_path().parent().map(PathBuf::from).unwrap_or_default();
    let access = crate::login::access::Access::open(&config_dir, &dir, port);
    let trust = crate::login::trust::Trust::open(&config_dir, &dir);
    let password = crate::login::password::Password::open(&config_dir);
    let start_id = sessions::new_id();
    let server = Arc::new(Server {
        sharing: sharing::Sharing::new(start_id.clone()),
        chat: chat::Chat::open(port),
        password,
        unlock_failures: Mutex::default(),
        trying_password: Mutex::default(),
        last_config: Mutex::new((config.clone(), String::new())),
        access,
        assistants: crate::login::assistants::Assistants::open(&config_dir),
        trust,
        port,
        shell,
        conns: Mutex::default(),
        hsts: tls.is_some() && config.tls_cert.is_some(),
        tls,
        tailscale: tailscale::Tailscale::new(certs, tls_dir),
        addr_conns: Mutex::default(),
        config_path: cli.config_path(),
        cli,
        dir,
        listening: listen::Listening::new(main),
        attached: Mutex::default(),
        previews: Mutex::default(),
        creating: Mutex::default(),
        auth: crate::server::polkit::Auth::start(dir_for_auth),
        traffic: Default::default(),
        started: Instant::now(),
        start_id,
    });

    if login_session().is_none() {
        crate::server::polkit::check_logout();
    }
    let running = sessions::list(&server.dir);
    if running.iter().all(|s| s.meta.assistant.is_some()) {
        // Which session a tab shows is chosen there (the page's picker):
        // one started now would just be one more to choose from. Apps to
        // start need one, and saved sessions to restore come back.
        let started = if config.apps.is_empty() { Ok(sessions::restore_saved(&server.dir, &config)) } else { sessions::start_first(&server.dir, &config) };
        match started {
            Ok(started) => started.iter().for_each(print_session),
            Err(e) => tracing::error!("can't start a session: {e}"),
        }
    } else {
        for s in &running {
            print_session(s);
        }
        if !config.apps.is_empty() {
            tracing::warn!("sessions are already running, so {:?} weren't started (launch them from a session)", config.apps);
        }
    }
    tracing::info!("serving {}", server.shell.describe());
    link::check_system();
    if server.tls.is_some() {
        tracing::info!("web client at https://{0} (and http://{0}; other devices are sent to https)", config.listen);
    } else {
        tracing::info!("web client at http://{}", config.listen);
    }
    std::thread::spawn(icons::warm);
    // Devices that locked while connected lose their connections; open
    // sessions keep the others in use.
    {
        let server = server.clone();
        thread::spawn(move || loop {
            thread::sleep(SWEEP_EVERY);
            sweep(&server);
            server.chat.rest();
        });
    }

    listen::write_state(&server);
    {
        let server = server.clone();
        thread::spawn(move || listen::follow(server));
    }
    {
        let server = server.clone();
        thread::spawn(move || tailscale::follow(server));
    }
    // Run from a terminal: which build this is, and a link to log in with,
    // as the page needs one.
    if std::io::IsTerminal::is_terminal(&std::io::stderr()) && login_session().is_none() {
        eprintln!("webde {}\nLog: {}", sessions::BUILD_TEXT, crate::logging::server_log().display());
        match crate::login::access::new_link(&server.dir, "", crate::login::access::Kind::Local) {
            Ok(t) => eprintln!("\nOpen this link in a browser on this computer:\n\n  http://127.0.0.1:{port}/login?t={t}\n\nIt works once, for 10 minutes. `webde --login-link` makes another.\n"),
            Err(e) => tracing::warn!("can't make a login link: {e}"),
        }
    }
    listen::serve(&server, &listener, &Arc::default());
    Ok(())
}

/// One open connection, counted against its address's limit while it
/// lasts. Loopback isn't limited: the kiosk, and proxies and tunnels
/// (whose users all come from there), connect from it.
/// A still of a session's desktop, made by the page that showed it, for
/// the Sessions list's preview.
struct Preview {
    image: Vec<u8>,
    ctype: &'static str,
    /// When it was made (seconds since 1970).
    at: u64,
}

struct Slot {
    server: Arc<Server>,
    addr: Option<std::net::IpAddr>,
}

impl Slot {
    fn take(server: &Arc<Server>, stream: &TcpStream) -> Option<Slot> {
        let addr = stream.peer_addr().ok().map(|a| a.ip().to_canonical()).filter(|a| !a.is_loopback());
        let mut conns = server.addr_conns.lock().unwrap();
        let total: usize = conns.values().sum();
        if let Some(a) = addr {
            let n = conns.entry(a).or_default();
            if *n >= MAX_CONNS_PER_ADDR || total >= MAX_CONNS {
                static WARNED: Mutex<Option<Instant>> = Mutex::new(None);
                let mut w = WARNED.lock().unwrap();
                if w.is_none_or(|t| t.elapsed() > LIMIT_WARN_EVERY) {
                    *w = Some(Instant::now());
                    tracing::warn!("refusing connections from {a}: {n} open ({total} in all)");
                }
                return None;
            }
            *n += 1;
        }
        Some(Slot { server: server.clone(), addr })
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        let Some(a) = self.addr else { return };
        let mut conns = self.server.addr_conns.lock().unwrap();
        if let Some(n) = conns.get_mut(&a) {
            *n -= 1;
            if *n == 0 {
                conns.remove(&a);
            }
        }
    }
}

/// Plain HTTP, or TLS (a handshake starts with 0x16). `stopped`: WebDE no
/// longer listens where it came in.
fn accept(server: &Arc<Server>, stream: TcpStream, stopped: &Arc<AtomicBool>) -> Result<(), Box<dyn std::error::Error>> {
    keepalive(&stream);
    let peer = stream.peer_addr().ok().map(|a| a.ip());
    // Come to a loopback address: only loopback host names (against DNS
    // rebinding).
    let to_loopback = stream.local_addr().is_ok_and(|a| a.ip().to_canonical().is_loopback());
    let mut first = [0u8; 1];
    stream.set_read_timeout(Some(FIRST_BYTE_TIMEOUT))?;
    let n = stream.peek(&mut first)?;
    stream.set_read_timeout(None)?;
    match (&server.tls, n == 1 && first[0] == 0x16) {
        (Some(config), true) => {
            let (outer, inner) = std::os::unix::net::UnixStream::pair()?;
            let (server2, tcp, stopped) = (server.clone(), Arc::new(stream.try_clone()?), stopped.clone());
            let handler = thread::spawn(move || {
                if let Err(e) = converse(&server2, Way::Tls(inner, tcp).into(), true, peer, to_loopback, &stopped) {
                    tracing::debug!("connection ended: {e}");
                }
            });
            let r = crate::server::tls::relay(stream, outer, config.clone());
            let _ = handler.join();
            r.map_err(Into::into)
        }
        _ => {
            // (Else an answer could wait for the browser to confirm the last.)
            let _ = stream.set_nodelay(true);
            converse(server, Way::Tcp(stream).into(), false, peer, to_loopback, stopped)
        }
    }
}

/// Answer a connection's requests, one after the other. Each is checked by
/// itself, as if it had come on a connection of its own.
fn converse(server: &Server, mut stream: Conn, secure: bool, peer: Option<std::net::IpAddr>, to_loopback: bool, stopped: &AtomicBool) -> Result<(), Box<dyn std::error::Error>> {
    loop {
        handle(server, &mut stream, secure, peer, to_loopback)?;
        // (A network that's no longer served: nor on connections it still has.)
        if !stream.next()? || stopped.load(Ordering::SeqCst) {
            return Ok(());
        }
    }
}

fn print_session(s: &sessions::Info) {
    let displays = match &s.run {
        Some(r) => format!(
            "WAYLAND_DISPLAY={}{}",
            r.wayland_display,
            r.x_display.map(|n| format!(" DISPLAY=:{n}")).unwrap_or_default()
        ),
        None => "starting".into(),
    };
    tracing::info!("session {} {:?}: {displays}  (log: {})", s.meta.id, s.meta.name, crate::logging::session_log(&s.meta.id).display());
}

fn handle(server: &Server, stream: &mut Conn, secure: bool, peer: Option<std::net::IpAddr>, to_loopback: bool) -> Result<(), Box<dyn std::error::Error>> {
    // A connection that never sends a request (browsers open spare ones)
    // or stops reading its answer mustn't hold a thread for ever.
    stream.set_read_timeout(Some(REQUEST_TIMEOUT))?;
    stream.set_write_timeout(Some(REQUEST_TIMEOUT))?;
    let req = peek_head(stream)?;
    stream.begin(&req);
    if !host_ok(to_loopback, &req) {
        tracing::warn!("rejected request for host {:?}", req.header("host"));
        consume(stream, req.head_len)?;
        return respond(stream, "403 Forbidden", "text/plain", b"bad host", &[]);
    }
    if !path_ok(&req.path) {
        consume(stream, req.head_len)?;
        return respond(stream, "400 Bad Request", "text/plain", b"bad path", &[]);
    }
    // Another device opening the page over plain HTTP: browsers withhold
    // video decoding, sound and the clipboard from it, so send it to HTTPS.
    // (localhost counts as secure anyway.)
    if !secure && server.tls.is_some() && req.method == "GET" && !req.path.starts_with("/api/") && !is_loopback_host(req.header("host"))
        && let Some(host) = req.header("host") {
        let query = if req.query.is_empty() { String::new() } else { format!("?{}", req.query) };
        let location = format!("https://{host}{}{query}", req.path);
        consume(stream, req.head_len)?;
        return respond(stream, "307 Temporary Redirect", "text/plain", b"use https", &[("Location", &location)]);
    }
    // Over the tailnet, with only some of its users allowed: others don't
    // even get the login page.
    if let Some(p) = peer.filter(|p| tailscale::on_tailnet(*p)) {
        let users = current_config(server).tailnet_users;
        if let Err(e) = server.tailscale.admits(p, &users) {
            consume(stream, req.head_len)?;
            let msg = e.replace('&', "&amp;").replace('<', "&lt;");
            let page = format!(
                "<!DOCTYPE html><meta charset=utf-8><meta name=viewport content=\"width=device-width\"><title>WebDE</title>\
                 <body style=\"font:16px system-ui;max-width:32em;margin:15vh auto;padding:0 1em\"><h2>Access denied</h2><p>{msg}.</p>\
                 <p>Only certain users of the tailnet can use WebDE on this server. They’re listed under Remote access in Settings.</p>"
            );
            return respond(stream, "403 Forbidden", "text/html; charset=utf-8", page.as_bytes(), &[]);
        }
    }
    let local = is_local(peer, &req);
    if req.path == "/login" {
        consume(stream, req.head_len)?;
        return login(server, stream, &req, peer, local, secure);
    }
    // Is WebDE up? (The login session's start script asks.) Nothing else.
    if req.path == "/api/ping" {
        consume(stream, req.head_len)?;
        return json_response(stream, "200 OK", &json!({"ok": true, "protocol": web::PROTOCOL}));
    }
    // AI assistants, by their own keys.
    if req.path == "/mcp" {
        consume(stream, req.head_len)?;
        return mcp::serve(server, stream, &req, peer, secure);
    }
    // From a login service, server to server: checked by the pairing code
    // or the service's signature, not a cookie.
    if req.method == "POST" && (req.path == "/api/pair" || req.path == "/api/auth/drop") {
        consume(stream, req.head_len)?;
        return from_login_service(server, stream, &req);
    }
    if req.path == "/handoff" {
        consume(stream, req.head_len)?;
        return handoff(server, stream, &req, local);
    }
    // The page itself is public; everything it does needs a login, and
    // an unlocked device.
    let upgrade = req.header("upgrade").is_some_and(|u| u.eq_ignore_ascii_case("websocket"));
    let api = req.path.strip_prefix("/api/").map(String::from);
    if !upgrade && api.is_none() {
        consume(stream, req.head_len)?;
        return serve_static(stream, &req, &server.shell, secure && server.hsts);
    }
    if upgrade && !socket_path_ok(&req.path) {
        consume(stream, req.head_len)?;
        return respond(stream, "404 Not Found", "text/plain", b"not found", &[]);
    }
    let (config, status, lock) = lock_now(server);
    let found = server.access.check(req.header("cookie"), local, &lock);
    if let (Some((device, _)), Some(peer)) = (&found, peer) {
        server.tailscale.note(&device.id, peer);
    }
    if upgrade {
        let Some((device, crate::login::access::State::Ok)) = found else {
            consume(stream, req.head_len)?;
            return respond(stream, "401 Unauthorized", "text/plain", b"log in first", &[]);
        };
        if req.path == "/share" {
            return sharing::serve(server, stream.try_clone()?, &req, &device);
        }
        if req.path == "/chat" {
            return chat::serve(server, stream.try_clone()?, &req, &device);
        }
        return connect_session(server, stream.try_clone()?, &req, &device, peer);
    }
    consume(stream, req.head_len)?;
    let api = api.unwrap_or_default();
    let Some((device, state)) = found else {
        let origins = handoff_origins(server, &req, local, secure, &config);
        return json_response(stream, "401 Unauthorized", &json!({"error": "login", "local": local, "services": login_services(server), "origins": origins}));
    };
    // Locked, or no password yet: only what it takes to unlock or set one.
    // (And, locked, how the login screen looks: the wallpapers' and shaders'
    // routes check that it's that one.)
    let open = match state {
        crate::login::access::State::Ok => true,
        crate::login::access::State::Locked => {
            matches!(api.as_str(), "me" | "unlock" | "password" | "login-screen" | "wallpaper") || (req.method == "GET" && api.starts_with("shaders/"))
        }
        _ => matches!(api.as_str(), "me" | "unlock" | "password"),
    };
    if !open {
        return json_response(stream, "401 Unauthorized", &json!({"error": state}));
    }
    let ctx = Ctx { local, secure, peer, state, config, status, lock };
    serve_api(server, stream, &req, &api, &device, &ctx)
}

impl Server {
    /// What other devices can reach, and by which certified names.
    fn served(&self) -> listen::Served {
        let mut served = self.listening.served();
        served.names = self.tailscale.names(&served);
        served
    }
}

/// What a request's device may do (see access.rs and password.rs).
struct Ctx {
    local: bool,
    /// Whether it came over HTTPS (to WebDE itself, not to a proxy).
    secure: bool,
    /// The browser's address (its own, not a proxy's).
    peer: Option<std::net::IpAddr>,
    state: crate::login::access::State,
    config: Config,
    status: crate::login::password::Status,
    lock: crate::login::access::Lock,
}

/// The settings, the password's state, and the lock times now.
fn lock_now(server: &Server) -> (Config, crate::login::password::Status, crate::login::access::Lock) {
    let config = current_config(server);
    let status = server.password.status(&config);
    if let Some(epoch) = status.epoch {
        server.access.lock_older(epoch);
    }
    let lock = crate::login::access::Lock {
        epoch: status.epoch,
        has_password: status.source != crate::login::password::Source::None,
        device_secs: config.lock_after_days as u64 * 86400,
        kiosk_secs: config.kiosk_lock_minutes as u64 * 60,
    };
    (config, status, lock)
}

/// Close the connections of devices that locked (or are gone); devices
/// with a session open stay in use.
fn sweep(server: &Server) {
    let (_, _, lock) = lock_now(server);
    let ids: Vec<String> = server.conns.lock().unwrap().keys().cloned().collect();
    let t = crate::login::access::now();
    for id in ids {
        match server.access.get(&id) {
            Some(d) if d.expired(t) => {
                tracing::info!("{}'s login has ended; closing its connections", d.name);
                drop_device(server, &id);
            }
            Some(d) if d.state(&lock, t) == crate::login::access::State::Ok => {
                if d.kind != crate::login::access::Kind::Kiosk {
                    server.access.touch(&id, &lock);
                }
            }
            Some(d) => {
                tracing::info!("{} locked; closing its connections", d.name);
                drop_device(server, &id);
            }
            None => drop_device(server, &id),
        }
    }
}

/// Cut off a logged-out device's open sessions.
fn drop_device(server: &Server, id: &str) {
    for (_, c) in server.conns.lock().unwrap().remove(id).unwrap_or_default() {
        let _ = c.shutdown(std::net::Shutdown::Both);
    }
}

/// Replace this process with a fresh start of the same program (the
/// executable as it is now on disk: a rebuilt WebDE takes over).
fn restart() {
    use std::os::unix::process::CommandExt;
    let exe = std::env::current_exe().ok().map(|p| {
        // A replaced binary shows as "… (deleted)".
        let s = p.to_string_lossy().into_owned();
        PathBuf::from(s.trim_end_matches(" (deleted)"))
    });
    let Some(exe) = exe else { return };
    let err = std::process::Command::new(&exe).args(std::env::args_os().skip(1)).exec();
    tracing::error!("restart failed: {err}");
}

/// The login session WebDE is the desktop of, if a display manager started
/// it (webde-session sets WEBDE_LOGIN_SESSION).
fn login_session() -> Option<String> {
    std::env::var("WEBDE_LOGIN_SESSION").ok().filter(|v| !v.is_empty()).and_then(|_| std::env::var("XDG_SESSION_ID").ok())
}

/// The settings as they are now, or, while config.toml can't be read, as
/// they last could: who may come in, which networks are served and the like
/// mustn't change because of a typing mistake in it.
fn current_config(server: &Server) -> Config {
    let read = session_config(server);
    let mut last = server.last_config.lock().unwrap();
    match read {
        Ok(c) => *last = (c, String::new()),
        Err(e) if e != last.1 => {
            tracing::error!("the settings can't be read, so the last ones that could stay in use: {e}");
            last.1 = e;
        }
        Err(_) => {}
    }
    last.0.clone()
}

/// Settings for a new session: every layer as it is now (config.toml may
/// have changed since the server started).
fn session_config(server: &Server) -> Result<Config, String> {
    crate::settings::Layers::load(&server.cli).and_then(|l| l.config())
}
