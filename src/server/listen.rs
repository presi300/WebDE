//! Where the server listens: `listen`, bound at start, and the addresses of
//! the network interfaces named in `networks` (Tailscale's `tailscale0`,
//! WireGuard's `wg0`, or `*` for every network), followed as they come and
//! go. A VPN that starts after WebDE, or restarts with new addresses, is
//! served again within a few seconds, and a change to `networks` (from
//! Settings) needs no restart.
//!
//! Each address gets a socket of its own: Linux won't bind `0.0.0.0` at a
//! port where `127.0.0.1` already listens, and only what's bound can be
//! reached, so a network that isn't chosen never gets as far as WebDE.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr, TcpListener};
use std::os::fd::AsRawFd;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::json;

use super::Server;

/// How often the networks and their addresses are looked at again: how
/// long a VPN that comes up waits to be served. Cheap (the list of
/// addresses, and the settings file).
const CHECK_EVERY: Duration = Duration::from_secs(3);

/// In `networks`: every network.
pub const EVERY: &str = "*";

/// The machine's addresses, with the interface each is on. IPv6 link-local
/// ones are left out: browsers can't open them (they need a zone).
pub fn addresses() -> Vec<(String, IpAddr)> {
    let mut found = Vec::new();
    // SAFETY: getifaddrs fills a list we walk and then free; the names are
    // NUL-terminated strings in it.
    unsafe {
        let mut list: *mut libc::ifaddrs = std::ptr::null_mut();
        if libc::getifaddrs(&mut list) != 0 {
            return found;
        }
        let mut p = list;
        while !p.is_null() {
            let a = (*p).ifa_addr;
            if !a.is_null() {
                let ip: Option<IpAddr> = match (*a).sa_family as i32 {
                    libc::AF_INET => {
                        let sin = &*(a as *const libc::sockaddr_in);
                        Some(std::net::Ipv4Addr::from(u32::from_be(sin.sin_addr.s_addr)).into())
                    }
                    libc::AF_INET6 => {
                        let sin = &*(a as *const libc::sockaddr_in6);
                        let ip = std::net::Ipv6Addr::from(sin.sin6_addr.s6_addr);
                        (ip.segments()[0] & 0xffc0 != 0xfe80).then_some(ip.into())
                    }
                    _ => None,
                };
                if let Some(ip) = ip {
                    let name = std::ffi::CStr::from_ptr((*p).ifa_name).to_string_lossy().into_owned();
                    found.push((name, ip));
                }
            }
            p = (*p).ifa_next;
        }
        libc::freeifaddrs(list);
    }
    found
}

/// The addresses `networks` asks for, at `port`. `*` leaves out loopback
/// (`listen` is there for this machine); a network named outright is taken
/// whole.
pub fn wanted(networks: &[String], port: u16) -> Vec<SocketAddr> {
    let every = networks.iter().any(|n| n == EVERY);
    let mut addrs: Vec<SocketAddr> = addresses()
        .into_iter()
        .filter(|(name, ip)| networks.contains(name) || (every && !ip.is_loopback()))
        .map(|(_, ip)| SocketAddr::new(ip, port))
        .collect();
    addrs.sort();
    addrs.dedup();
    addrs
}

/// What other devices can reach.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Served {
    /// Every address the machine has (`listen` on `0.0.0.0`, or `*`): its
    /// names too, then.
    pub any: bool,
    /// The addresses served, but for loopback.
    pub addrs: Vec<IpAddr>,
    /// Names that reach it with a real certificate (Tailscale's), best
    /// first.
    pub names: Vec<String>,
}

impl Served {
    /// Whether other devices can reach WebDE at all.
    pub fn reachable(&self) -> bool {
        self.any || !self.addrs.is_empty()
    }
}

/// A socket of `networks`', and its own thread taking connections.
struct Extra {
    listener: Arc<TcpListener>,
    stopped: Arc<AtomicBool>,
}

impl Extra {
    fn stop(&self) {
        self.stopped.store(true, Ordering::SeqCst);
        // Wakes the thread from `accept` (with an error), which then ends.
        // SAFETY: the socket is still open: we hold a reference to it.
        unsafe { libc::shutdown(self.listener.as_raw_fd(), libc::SHUT_RDWR) };
    }
}

/// Every socket the server listens on.
pub struct Listening {
    main: SocketAddr,
    extra: Mutex<HashMap<SocketAddr, Extra>>,
    /// Addresses that couldn't be bound, so as to say so once.
    failed: Mutex<Vec<SocketAddr>>,
}

impl Listening {
    pub fn new(main: SocketAddr) -> Listening {
        Listening { main, extra: Mutex::default(), failed: Mutex::default() }
    }

    pub fn port(&self) -> u16 {
        self.main.port()
    }

    pub fn served(&self) -> Served {
        let extra = self.extra.lock().unwrap();
        let any = self.main.ip().is_unspecified();
        let mut addrs: Vec<IpAddr> = std::iter::once(self.main.ip()).chain(extra.keys().map(|a| a.ip())).filter(|ip| !ip.is_loopback() && !ip.is_unspecified()).collect();
        addrs.sort();
        addrs.dedup();
        Served { any, addrs, names: Vec::new() }
    }
}

/// Take connections on `listener` until it's stopped.
pub(super) fn serve(server: &Arc<Server>, listener: &TcpListener, stopped: &Arc<AtomicBool>) {
    loop {
        match listener.accept() {
            Ok((stream, _)) => {
                let Some(slot) = super::Slot::take(server, &stream) else { continue }; // dropped: closed
                let (server, stopped) = (server.clone(), stopped.clone());
                std::thread::spawn(move || {
                    let _slot = slot;
                    if let Err(e) = super::accept(&server, stream, &stopped) {
                        tracing::debug!("connection ended: {e}");
                    }
                });
            }
            Err(_) if stopped.load(Ordering::SeqCst) => return,
            // Out of file descriptors, say: it may pass.
            Err(e) => {
                tracing::debug!("accept: {e}");
                std::thread::sleep(Duration::from_millis(50));
            }
        }
    }
}

/// Follow `networks` and their addresses for as long as the server runs.
pub(super) fn follow(server: Arc<Server>) {
    loop {
        update(&server);
        std::thread::sleep(CHECK_EVERY);
    }
}

/// Listen on what `networks` asks for now, and on nothing else of it.
fn update(server: &Arc<Server>) {
    let listening = &server.listening;
    let networks = super::session_config(server).map(|c| c.networks).unwrap_or_default();
    // `listen` on every address already covers them all.
    let wanted: Vec<SocketAddr> = if listening.main.ip().is_unspecified() {
        Vec::new()
    } else {
        wanted(&networks, listening.port()).into_iter().filter(|a| *a != listening.main).collect()
    };
    let before = listening.served();
    {
        let mut extra = listening.extra.lock().unwrap();
        extra.retain(|addr, e| {
            let keep = wanted.contains(addr);
            if !keep {
                e.stop();
                tracing::info!("no longer listening on {addr}");
            }
            keep
        });
        let mut failed = listening.failed.lock().unwrap();
        failed.retain(|a| wanted.contains(a));
        for &addr in &wanted {
            if extra.contains_key(&addr) {
                continue;
            }
            match TcpListener::bind(addr) {
                Ok(l) => {
                    tracing::info!("listening on {addr} too");
                    failed.retain(|a| *a != addr);
                    let e = Extra { listener: Arc::new(l), stopped: Arc::default() };
                    let (server, listener, stopped) = (server.clone(), e.listener.clone(), e.stopped.clone());
                    std::thread::spawn(move || serve(&server, &listener, &stopped));
                    extra.insert(addr, e);
                }
                Err(err) if !failed.contains(&addr) => {
                    tracing::warn!("can't listen on {addr}: {err}");
                    failed.push(addr);
                }
                Err(_) => {}
            }
        }
    }
    let served = listening.served();
    if served != before {
        write_state(server);
    }
}

/// For `webde --login-link`, whose own settings may differ (a service sets
/// the address in its environment): where the running server is.
pub(super) fn write_state(server: &Server) {
    let served = server.served();
    let state = json!({
        "port": server.listening.port(),
        "tls": server.tls.is_some(),
        "loopback": !served.reachable(),
        "any": served.any,
        "addresses": served.addrs,
        "names": served.names,
    });
    let _ = std::fs::write(server.dir.join("server.json"), state.to_string());
}
