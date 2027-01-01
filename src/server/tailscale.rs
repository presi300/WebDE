//! Tailscale, where it's installed: the machine's name on the tailnet, a
//! real certificate for that name, and who each browser on the tailnet is.
//!
//! Everything goes through the `tailscale` command and its JSON output,
//! so whatever tailscaled the machine runs is used as it is, and nothing
//! of Tailscale's is built in. Its state is read every `CHECK_EVERY`; the
//! certificate is fetched with `tailscale cert` (Let's Encrypt, through
//! Tailscale) when the tailnet has HTTPS certificates on, kept in the TLS
//! folder, and served to browsers that open the `.ts.net` name (tls.rs's
//! `Certs`). The self-signed certificate stays for every other name.
//!
//! With `tailnet_users` set, browsers coming over the tailnet are only let
//! in (to the login page too) when `tailscale whois` says they're one of
//! those users: on top of logging in, never instead of it (a device isn't
//! the person). It fails closed: unknown, or Tailscale off, is refused.
//! And for each browser, whether Tailscale connects it directly or
//! through one of its relays (slower), from `tailscale status`.
//!
//! `tailscale cert` needs tailscaled's permission: WebDE's user has to be
//! its operator (`tailscale set --operator=USER`) or root.

use std::collections::HashMap;
use std::io::Read;
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;

use super::Server;
use super::listen::Served;
use super::tls::Certs;

/// The command (found on PATH).
const COMMAND: &str = "tailscale";
/// How often Tailscale's state is read: a login, or HTTPS turned on in the
/// admin console, shows within this.
const CHECK_EVERY: Duration = Duration::from_secs(15);
/// A `tailscale` command taking longer is given up on (tailscaled stuck),
/// so that a stuck one holds nothing up for long.
const RUN_TIMEOUT: Duration = Duration::from_secs(10);
/// Getting a certificate: Let's Encrypt's DNS challenge, through
/// Tailscale's servers, takes up to a minute or two.
const CERT_TIMEOUT: Duration = Duration::from_secs(300);
/// How often `tailscale cert` runs again. It hands back the certificate it
/// has until a third of its 90 days is left, then gets a new one: daily
/// renews in good time.
const CERT_EVERY: Duration = Duration::from_secs(24 * 3600);
/// After a failure (no permission, Let's Encrypt's limits): try again
/// after this, not every check.
const CERT_RETRY: Duration = Duration::from_secs(3600);
/// Allowing WebDE to manage Tailscale waits this long for the password
/// to be given (in the page's prompt).
const ALLOW_TIMEOUT: Duration = Duration::from_secs(300);
/// `tailscale login` waits for the login in the browser this long.
const LOGIN_TIMEOUT: Duration = Duration::from_secs(600);
/// For Tailscale's login page's address, after starting a login.
const LOGIN_URL_WAIT: Duration = Duration::from_secs(15);
/// Checking a browser against `tailnet_users` waits this long for
/// `tailscale whois` (the request waits too).
const WHOIS_WAIT: Duration = Duration::from_secs(3);
/// A refused address is logged once in this long, not at each request.
const REFUSED_LOG_EVERY: Duration = Duration::from_secs(600);
/// Who an address belongs to is asked again after this (a device can
/// change hands, rarely).
const WHOIS_FOR: Duration = Duration::from_secs(600);
/// And after this, if the answer was that it isn't known.
const WHOIS_AGAIN: Duration = Duration::from_secs(5);

/// Tailscale's state, as the Settings page shows it.
#[derive(Clone, Debug, Default, Serialize)]
pub struct Status {
    /// `off` (WebDE's `tailscale` setting), `missing` (not installed),
    /// `down` (tailscaled not running), or tailscaled's own state,
    /// lowercased: `running`, `needslogin`, `needsmachineauth`,
    /// `stopped`, `starting`.
    pub state: String,
    pub version: String,
    /// The machine's MagicDNS name, without the final dot.
    pub name: String,
    pub addrs: Vec<IpAddr>,
    /// The tailnet's name.
    pub tailnet: String,
    pub magic_dns: bool,
    /// HTTPS certificates are on in the tailnet (for this name).
    pub https: bool,
    /// Where to log in, while tailscaled waits for that.
    pub login_url: String,
    /// tailscaled lets WebDE's user change it: root, or its operator.
    pub operator: bool,
    /// WebDE's user (for the instructions).
    pub user: String,
    /// The certificate: `none`, `getting`, `ok` or `failed`.
    pub cert: String,
    pub cert_error: String,
    /// What went wrong reading the state.
    pub error: String,
    /// How each peer is connected, by its addresses: through which of
    /// Tailscale's relays (a region, like `fra`), or `""` directly.
    #[serde(skip)]
    pub paths: HashMap<IpAddr, String>,
}

/// A tailnet address's owner.
#[derive(Clone, Debug, Serialize)]
pub struct Owner {
    /// The person (their login, e.g. `name@github`).
    pub user: String,
    /// The device's name on the tailnet.
    pub device: String,
    /// Connected through a relay of Tailscale's (its region, like `fra`;
    /// `peer relay` for one of the tailnet's own devices), not directly.
    pub relay: Option<String>,
}

struct Asked {
    at: Instant,
    /// `None` while being asked, or when it isn't known.
    owner: Option<Owner>,
    /// Asked (and answered, or not).
    done: bool,
}

impl Asked {
    /// Not to be asked again yet. Not knowing is soon asked about again: it
    /// mostly passes (Tailscale was starting), and keeps its owner out.
    fn recent(&self) -> bool {
        self.at.elapsed() < if self.done && self.owner.is_none() { WHOIS_AGAIN } else { WHOIS_FOR }
    }
}

/// The certificate's progress.
#[derive(Default)]
struct Cert {
    name: String,
    /// When `tailscale cert` last ran, and whether it worked.
    tried: Option<(Instant, bool)>,
}

pub struct Tailscale {
    status: Mutex<Status>,
    /// The server's certificates (`None`: HTTPS is off).
    certs: Option<Arc<Certs>>,
    /// Where certificates are kept (the TLS folder).
    dir: PathBuf,
    cert: Mutex<Cert>,
    whois: Arc<Mutex<HashMap<IpAddr, Asked>>>,
    /// Each device's last address on the tailnet.
    seen: Mutex<HashMap<String, IpAddr>>,
    /// Set to check again at once (after a change from the page).
    woken: (Mutex<bool>, Condvar),
    /// Addresses refused (`admits`), when last logged.
    refused: Mutex<HashMap<IpAddr, Instant>>,
}

impl Tailscale {
    /// Whether a browser asking for `name` gets Tailscale's certificate.
    pub fn certified(&self, name: &str) -> bool {
        self.certs.as_ref().is_some_and(|c| c.has(name))
    }

    pub fn new(certs: Option<Arc<Certs>>, dir: PathBuf) -> Tailscale {
        Tailscale { status: Mutex::default(), certs, dir, cert: Mutex::default(), whois: Arc::default(), seen: Mutex::default(), woken: Default::default(), refused: Mutex::default() }
    }

    pub fn status(&self) -> Status {
        let mut s = self.status.lock().unwrap().clone();
        s.user = super::polkit::current_user();
        s
    }

    /// The names that reach the server with a real certificate: the
    /// MagicDNS name, when it's served and its certificate is in.
    pub fn names(&self, served: &Served) -> Vec<String> {
        let s = self.status.lock().unwrap();
        let reached = served.any || s.addrs.iter().any(|a| served.addrs.contains(a));
        let certified = self.certs.as_ref().is_some_and(|c| c.has(&s.name));
        if s.state == "running" && !s.name.is_empty() && reached && certified { vec![s.name.clone()] } else { Vec::new() }
    }

    /// A logged-in device's request came from `peer`: on the tailnet, find
    /// out (in the background) whose device it is.
    pub fn note(&self, device: &str, peer: IpAddr) {
        let peer = peer.to_canonical();
        if !on_tailnet(peer) || self.status.lock().unwrap().state == "off" {
            return;
        }
        self.seen.lock().unwrap().insert(device.to_string(), peer);
        let mut whois = self.whois.lock().unwrap();
        if whois.get(&peer).is_some_and(Asked::recent) {
            return;
        }
        whois.insert(peer, Asked { at: Instant::now(), owner: None, done: false });
        let whois = self.whois.clone();
        std::thread::spawn(move || {
            let owner = run(&["whois", "--json", &peer.to_string()], RUN_TIMEOUT).ok().and_then(|out| parse_whois(&out));
            if owner.is_none() {
                tracing::debug!("tailscale whois {peer}: not known");
            }
            whois.lock().unwrap().insert(peer, Asked { at: Instant::now(), owner, done: true });
        });
    }

    /// Whose a tailnet address is, asking now (briefly) if it isn't known.
    fn whois_now(&self, peer: IpAddr) -> Option<Owner> {
        if let Some(a) = self.whois.lock().unwrap().get(&peer).filter(|a| a.done && a.recent()) {
            return a.owner.clone();
        }
        let owner = run(&["whois", "--json", &peer.to_string()], WHOIS_WAIT).ok().and_then(|out| parse_whois(&out));
        self.whois.lock().unwrap().insert(peer, Asked { at: Instant::now(), owner: owner.clone(), done: true });
        owner
    }

    /// Whether a browser at `peer` may come in, when only `users` may
    /// (empty: anyone). Off the tailnet: yes, it's not for this to say.
    pub fn admits(&self, peer: IpAddr, users: &[String]) -> Result<(), String> {
        let peer = peer.to_canonical();
        if users.is_empty() || !on_tailnet(peer) {
            return Ok(());
        }
        let r = if self.status.lock().unwrap().state == "off" {
            Err("WebDE’s use of Tailscale is turned off, so WebDE can’t identify this device".to_string())
        } else {
            match self.whois_now(peer) {
                Some(o) if users.iter().any(|u| u.trim().eq_ignore_ascii_case(&o.user)) => Ok(()),
                Some(o) => Err(format!("{} isn’t one of the tailnet users allowed here", o.user)),
                None => Err("Tailscale couldn’t identify the owner of this device".to_string()),
            }
        };
        if let Err(e) = &r {
            let mut logged = self.refused.lock().unwrap();
            if logged.get(&peer).is_none_or(|t| t.elapsed() > REFUSED_LOG_EVERY) {
                logged.insert(peer, Instant::now());
                tracing::warn!("refused {peer} on the tailnet: {e}");
            }
        }
        r
    }

    /// Whose device a logged-in device is, on the tailnet.
    pub fn owner(&self, device: &str) -> Option<Owner> {
        let peer = *self.seen.lock().unwrap().get(device)?;
        let mut owner = self.whois.lock().unwrap().get(&peer)?.owner.clone()?;
        owner.relay = self.status.lock().unwrap().paths.get(&peer).filter(|r| !r.is_empty()).cloned();
        Some(owner)
    }

    /// Check again now, not at the next `CHECK_EVERY`.
    pub fn wake(&self) {
        *self.woken.0.lock().unwrap() = true;
        self.woken.1.notify_all();
    }

    fn sleep(&self) {
        let woken = self.woken.0.lock().unwrap();
        let (mut woken, _) = self.woken.1.wait_timeout_while(woken, CHECK_EVERY, |w| !*w).unwrap();
        *woken = false;
    }

    /// Make WebDE's user tailscaled's operator, so it can log in and get
    /// certificates: `tailscale set --operator` as root, through pkexec
    /// (its password prompt comes to the page, WebDE being the polkit
    /// agent of its login session).
    pub fn allow(&self) -> Result<(), String> {
        let tailscale = find(COMMAND).ok_or("Tailscale isn't installed")?;
        let user = super::polkit::current_user();
        let r = run_program("pkexec", &[&tailscale.to_string_lossy(), "set", &format!("--operator={user}")], ALLOW_TIMEOUT);
        self.wake();
        r.map(|_| ())
    }

    /// Start logging the server in to Tailscale: the address of
    /// Tailscale's login page, to open in the browser.
    pub fn log_in(&self) -> Result<String, String> {
        let url = read_status().login_url;
        if !url.is_empty() {
            return Ok(url);
        }
        // Runs until the login is done (or given up): in the background.
        std::thread::spawn(|| {
            if let Err(e) = run(&["login"], LOGIN_TIMEOUT) {
                tracing::info!("tailscale login: {e}");
            }
        });
        let started = Instant::now();
        while started.elapsed() < LOGIN_URL_WAIT {
            std::thread::sleep(Duration::from_millis(300));
            let s = read_status();
            if !s.login_url.is_empty() {
                self.wake();
                return Ok(s.login_url);
            }
            if s.state == "running" {
                self.wake();
                return Ok(String::new());
            }
        }
        Err("Tailscale didn’t provide a login page. Try again, or run “tailscale login” on the server.".into())
    }

    /// Read the state again, and get or renew the certificate when due.
    fn update(&self, on: bool) {
        if !on {
            *self.status.lock().unwrap() = Status { state: "off".into(), cert: "none".into(), ..Status::default() };
            return;
        }
        let mut status = read_status();
        let cert_name = self.cert.lock().unwrap().name.clone();
        if cert_name != status.name && !cert_name.is_empty() {
            // The machine was renamed, or left the tailnet.
            if let Some(c) = &self.certs {
                c.set(&cert_name, None);
            }
            *self.cert.lock().unwrap() = Cert::default();
        }
        // (Without the operator's permission `tailscale cert` is refused.)
        let wanted = status.state == "running" && status.https && status.operator && !status.name.is_empty() && self.certs.is_some();
        if wanted && self.cert.lock().unwrap().name.is_empty() {
            // Kept from before: in at once, renewed below.
            self.cert.lock().unwrap().name = status.name.clone();
            self.install(&status.name);
        }
        let due = wanted && self.cert.lock().unwrap().tried.is_none_or(|(at, ok)| at.elapsed() > if ok { CERT_EVERY } else { CERT_RETRY });
        status.cert = self.cert_state(&status.name);
        if due {
            status.cert = "getting".into();
        }
        let previous = std::mem::replace(&mut *self.status.lock().unwrap(), status.clone());
        if previous.state != status.state || previous.name != status.name {
            tracing::info!("tailscale: {}{}", status.state, if status.name.is_empty() { String::new() } else { format!(" as {}", status.name) });
        }
        if due {
            self.fetch(&status.name);
        }
    }

    fn cert_state(&self, name: &str) -> String {
        let installed = self.certs.as_ref().is_some_and(|c| !name.is_empty() && c.has(name));
        match self.cert.lock().unwrap().tried {
            _ if installed => "ok",
            Some((_, false)) => "failed",
            _ => "none",
        }
        .into()
    }

    /// Run `tailscale cert`, and serve what it gives.
    fn fetch(&self, name: &str) {
        let (cert, key) = files(&self.dir, name);
        let _ = std::fs::create_dir_all(&self.dir);
        let r = run(&["cert", "--cert-file", &cert.to_string_lossy(), "--key-file", &key.to_string_lossy(), name], CERT_TIMEOUT);
        let ok = match r {
            Ok(_) => self.install(name),
            Err(e) => {
                tracing::warn!("tailscale cert {name}: {e}");
                self.status.lock().unwrap().cert_error = e;
                false
            }
        };
        self.cert.lock().unwrap().tried = Some((Instant::now(), ok));
        let state = self.cert_state(name);
        let mut s = self.status.lock().unwrap();
        s.cert = state;
        if ok {
            s.cert_error.clear();
        }
    }

    /// Serve the certificate kept for `name`, if there is one.
    fn install(&self, name: &str) -> bool {
        let (cert, key) = files(&self.dir, name);
        if !cert.is_file() || !key.is_file() {
            return false;
        }
        let Some(certs) = &self.certs else { return false };
        match super::tls::load(&cert, &key) {
            Ok(c) => {
                if !certs.has(name) {
                    tracing::info!("serving Tailscale's certificate for {name}");
                }
                certs.set(name, Some(c));
                true
            }
            Err(e) => {
                tracing::warn!("Tailscale's certificate for {name}: {e}");
                self.status.lock().unwrap().cert_error = e;
                false
            }
        }
    }
}

/// Follow Tailscale for as long as the server runs.
pub(super) fn follow(server: Arc<Server>) {
    loop {
        // (Settings unreadable: as they last were.)
        let on = super::current_config(&server).tailscale;
        let before = server.tailscale.names(&server.listening.served());
        server.tailscale.update(on);
        if server.tailscale.names(&server.listening.served()) != before {
            super::listen::write_state(&server);
        }
        server.tailscale.sleep();
    }
}

/// A program's path, from PATH.
pub fn find(program: &str) -> Option<PathBuf> {
    std::env::var_os("PATH").and_then(|path| std::env::split_paths(&path).map(|d| d.join(program)).find(|p| p.is_file()))
}

/// Where the certificate for `name` is kept.
fn files(dir: &Path, name: &str) -> (PathBuf, PathBuf) {
    (dir.join(format!("{name}.crt")), dir.join(format!("{name}.key")))
}

/// Tailscale's addresses: 100.64.0.0/10 and fd7a:115c:a1e0::/48.
pub fn on_tailnet(ip: IpAddr) -> bool {
    match ip.to_canonical() {
        IpAddr::V4(v4) => v4.octets()[0] == 100 && (64..128).contains(&v4.octets()[1]),
        IpAddr::V6(v6) => v6.segments()[..3] == [0xfd7a, 0x115c, 0xa1e0],
    }
}

pub fn read_status() -> Status {
    let out = match run(&["status", "--json"], RUN_TIMEOUT) {
        Ok(out) => out,
        Err(e) if e == "not installed" => return Status { state: "missing".into(), cert: "none".into(), ..Status::default() },
        // tailscaled not running: `status` fails, saying so.
        Err(e) => return Status { state: "down".into(), cert: "none".into(), error: e, ..Status::default() },
    };
    let mut status = parse_status(&out);
    status.operator = run(&["debug", "prefs"], RUN_TIMEOUT).ok().is_some_and(|prefs| may_manage(&prefs));
    status
}

/// `tailscale status --json`.
fn parse_status(out: &[u8]) -> Status {
    let v: Value = serde_json::from_slice(out).unwrap_or_default();
    let text = |v: &Value| v.as_str().unwrap_or_default().to_string();
    let name = text(&v["Self"]["DNSName"]).trim_end_matches('.').to_string();
    let https = v["CertDomains"].as_array().is_some_and(|d| d.iter().any(|d| d.as_str().is_some_and(|d| d.trim_end_matches('.').eq_ignore_ascii_case(&name))));
    Status {
        state: text(&v["BackendState"]).to_ascii_lowercase(),
        version: text(&v["Version"]),
        addrs: v["Self"]["TailscaleIPs"].as_array().map(|a| a.iter().filter_map(|ip| ip.as_str()?.parse().ok()).collect()).unwrap_or_default(),
        tailnet: text(&v["CurrentTailnet"]["Name"]),
        magic_dns: v["CurrentTailnet"]["MagicDNSEnabled"].as_bool().unwrap_or(false),
        https,
        login_url: text(&v["AuthURL"]),
        name,
        cert: "none".into(),
        paths: paths(&v),
        ..Status::default()
    }
}

/// Each peer's path: through which relay, or `""` directly (it has a
/// current address of its own).
fn paths(status: &Value) -> HashMap<IpAddr, String> {
    let mut out = HashMap::new();
    for peer in status["Peer"].as_object().into_iter().flat_map(|m| m.values()) {
        let s = |k: &str| peer[k].as_str().unwrap_or_default();
        let path = if !s("CurAddr").is_empty() {
            String::new()
        } else if !s("PeerRelay").is_empty() {
            "peer relay".into()
        } else if !s("Relay").is_empty() {
            s("Relay").to_string()
        } else {
            continue;
        };
        for ip in peer["TailscaleIPs"].as_array().into_iter().flatten().filter_map(|ip| ip.as_str()?.parse::<IpAddr>().ok()) {
            out.insert(ip, path.clone());
        }
    }
    out
}

/// From `tailscale debug prefs`: whether WebDE's user may change
/// tailscaled's settings and get certificates.
fn may_manage(prefs: &[u8]) -> bool {
    // SAFETY: getuid has no preconditions.
    if unsafe { libc::getuid() } == 0 {
        return true;
    }
    let v: Value = serde_json::from_slice(prefs).unwrap_or_default();
    let operator = v["OperatorUser"].as_str().unwrap_or_default();
    !operator.is_empty() && operator == super::polkit::current_user()
}

/// `tailscale whois --json`.
fn parse_whois(out: &[u8]) -> Option<Owner> {
    let v: Value = serde_json::from_slice(out).ok()?;
    let user = v["UserProfile"]["LoginName"].as_str().filter(|u| !u.is_empty())?.to_string();
    let node = &v["Node"];
    let device = node["ComputedName"]
        .as_str()
        .filter(|n| !n.is_empty())
        .or_else(|| node["Name"].as_str()?.split('.').next())
        .unwrap_or_default()
        .to_string();
    Some(Owner { user, device, relay: None })
}

/// Run `tailscale ARGS`: its output, or what went wrong (its own words
/// when it says).
fn run(args: &[&str], timeout: Duration) -> Result<Vec<u8>, String> {
    run_program(COMMAND, args, timeout)
}

fn run_program(program: &str, args: &[&str], timeout: Duration) -> Result<Vec<u8>, String> {
    let mut child = match Command::new(program).args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn() {
        Ok(c) => c,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(if program == COMMAND { "not installed".into() } else { format!("{program} isn’t installed on the server") }),
        Err(e) => return Err(e.to_string()),
    };
    // Read while it runs: a full pipe would stop it.
    let reader = |mut pipe: Box<dyn Read + Send>| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = pipe.read_to_end(&mut buf);
            buf
        })
    };
    let stdout = reader(Box::new(child.stdout.take().expect("piped")));
    let stderr = reader(Box::new(child.stderr.take().expect("piped")));
    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break s,
            Ok(None) if started.elapsed() > timeout => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("“{program} {}” took longer than {} seconds", args[0], timeout.as_secs()));
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(20)),
            Err(e) => return Err(e.to_string()),
        }
    };
    let out = stdout.join().unwrap_or_default();
    let err = stderr.join().unwrap_or_default();
    if status.success() {
        Ok(out)
    } else {
        let said = String::from_utf8_lossy(&err).trim().to_string();
        Err(if said.is_empty() { format!("{program} {} failed ({status})", args[0]) } else { said })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn not_knowing_whose_an_address_is_is_asked_about_again_soon() {
        let before = |secs| Instant::now().checked_sub(Duration::from_secs(secs)).expect("the machine runs longer than that");
        let owner = Some(Owner { user: "a".into(), device: "b".into(), relay: None });
        let a = |secs, owner: &Option<Owner>, done| Asked { at: before(secs), owner: owner.clone(), done }.recent();
        assert!(a(60, &owner, true));
        assert!(!a(60, &None, true), "a failure is no answer for long");
        assert!(a(1, &None, true), "but isn't asked about at each request");
        assert!(a(60, &None, false), "one being asked isn't asked twice");
    }

    #[test]
    fn tailnet_addresses() {
        assert!(on_tailnet("100.101.102.103".parse().unwrap()));
        assert!(on_tailnet("::ffff:100.64.0.1".parse().unwrap()));
        assert!(on_tailnet("fd7a:115c:a1e0::1".parse().unwrap()));
        assert!(!on_tailnet("100.128.0.1".parse().unwrap()));
        assert!(!on_tailnet("192.168.1.2".parse().unwrap()));
        assert!(!on_tailnet("fd7a:115c:a1e1::1".parse().unwrap()));
    }

    #[test]
    fn status_and_whois() {
        let s = parse_status(
            br#"{"Version":"1.2.3","BackendState":"Running","AuthURL":"","Self":{"DNSName":"box.tail1.ts.net.","TailscaleIPs":["100.70.0.1","fd7a:115c:a1e0::1"]},
                "CertDomains":["box.tail1.ts.net"],"CurrentTailnet":{"Name":"me.github","MagicDNSEnabled":true}}"#,
        );
        assert_eq!((s.state.as_str(), s.name.as_str(), s.https, s.magic_dns, s.addrs.len()), ("running", "box.tail1.ts.net", true, true, 2));
        let off = parse_status(br#"{"BackendState":"NeedsLogin","AuthURL":"https://login.tailscale.com/a/x","Self":{"DNSName":""},"CertDomains":null}"#);
        assert_eq!((off.state.as_str(), off.https, off.login_url.as_str()), ("needslogin", false, "https://login.tailscale.com/a/x"));
        let o = parse_whois(br#"{"Node":{"Name":"phone.tail1.ts.net.","ComputedName":"phone"},"UserProfile":{"LoginName":"me@github"}}"#).unwrap();
        assert_eq!((o.user.as_str(), o.device.as_str()), ("me@github", "phone"));
        let p = parse_status(
            br#"{"BackendState":"Running","Peer":{"a":{"CurAddr":"","Relay":"fra","TailscaleIPs":["100.70.0.2"]},"b":{"CurAddr":"192.168.0.5:41641","Relay":"waw","TailscaleIPs":["100.70.0.3"]},
                "c":{"CurAddr":"","Relay":"waw","PeerRelay":"100.70.0.9:7777","TailscaleIPs":["100.70.0.4"]}}}"#,
        );
        let path = |ip: &str| p.paths.get(&ip.parse().unwrap()).cloned();
        assert_eq!((path("100.70.0.2"), path("100.70.0.3"), path("100.70.0.4")), (Some("fra".into()), Some(String::new()), Some("peer relay".into())));
    }
}
