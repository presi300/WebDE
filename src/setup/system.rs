//! What the set-up menu finds on this computer, and the commands that change
//! it. Finding out changes nothing; the commands are shown before they run
//! (mod.rs), and those that need root go through sudo.

use std::io::Write;
use std::net::{IpAddr, TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

use crate::server::tailscale::{self, find};
use crate::server::{link, listen, polkit};

/// The Chromium-based browsers contrib/webde-session knows, in its order.
const BROWSERS: &[&str] = &["chromium", "google-chrome-stable", "google-chrome", "brave-browser", "microsoft-edge-stable", "vivaldi-stable"];
/// Where the setting that keeps scrolling smooth is written.
const SYSCTL_FILE: &str = "/etc/sysctl.d/60-webde.conf";
/// Whether something listens on WebDE's port shows at once on this computer.
const CONNECT_TIMEOUT: Duration = Duration::from_millis(300);

/// How WebDE starts.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    /// By hand, or from the login screen: nothing starts it by itself.
    Manual,
    /// With the user's other services, next to their desktop (webde.service).
    Alongside,
    /// From boot, in a login of its own (webde@USER.service).
    Service,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Firewall {
    Ufw,
    Firewalld,
}

/// Something to do on the system, once, when saving.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Action {
    OpenPort,
    SmoothScrolling,
    Tailscale,
    Controllers,
    Linger,
}

/// A command to run.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Step {
    pub root: bool,
    pub args: Vec<String>,
}

impl Step {
    fn new(root: bool, args: &[&str]) -> Step {
        Step { root, args: args.iter().map(|a| a.to_string()).collect() }
    }

    /// The command with what makes it root's, if there's a way.
    fn whole(&self, sudo: Option<&str>) -> Vec<String> {
        self.root.then(|| sudo.unwrap_or("sudo").to_string()).into_iter().chain(self.args.iter().cloned()).collect()
    }

    /// As it would be typed.
    pub fn text(&self, sudo: Option<&str>) -> String {
        let plain = |a: &str| !a.is_empty() && a.chars().all(|c| c.is_alphanumeric() || "-_./:=@%+,".contains(c));
        self.whole(sudo).iter().map(|a| if plain(a) { a.clone() } else { format!("'{}'", a.replace('\'', r"'\''")) }).collect::<Vec<_>>().join(" ")
    }

    /// Run it in this terminal: it may ask for a password, or show a link.
    pub fn run(&self, sudo: Option<&str>) -> Result<(), String> {
        if self.root && sudo.is_none() {
            return Err("this needs root, and neither sudo nor doas is installed: run it as root yourself".into());
        }
        let whole = self.whole(sudo);
        let _ = std::io::stdout().flush();
        match Command::new(&whole[0]).args(&whole[1..]).status() {
            Ok(s) if s.success() => Ok(()),
            Ok(s) => Err(format!("it failed ({s})")),
            Err(e) => Err(e.to_string()),
        }
    }
}

/// This computer, as the menu needs to know it.
#[derive(Clone, Debug)]
pub struct System {
    pub user: String,
    /// The module sets the system up there, and a rebuild would undo this.
    pub nixos: bool,
    /// `sudo` or `doas`.
    pub sudo: Option<String>,
    pub mode: Mode,
    /// Why a service can't be chosen, if it can't.
    pub no_alongside: Option<String>,
    pub no_service: Option<String>,
    /// The chosen service runs now.
    pub active: bool,
    /// The user's services go on without a login.
    pub linger: bool,
    /// What the login screen's session still needs (None: it's there).
    pub no_login_screen: Option<String>,
    pub browsers: Vec<String>,
    pub firewall: Option<Firewall>,
    pub interfaces: Vec<(String, Vec<IpAddr>)>,
    /// Scrolling from afar starts slowly (docs/guide/install.md).
    pub slow_start: bool,
    pub tailscale: tailscale::Status,
    pub gpus: Vec<String>,
    /// WebDE may make game controllers, however it's started.
    pub controllers: bool,
    /// What of the portals is missing.
    pub no_portals: Option<String>,
}

/// What a command printed, whether or not it succeeded ("disabled" is a failure).
fn said(program: &str, args: &[&str]) -> String {
    let out = Command::new(program).args(args).stdin(Stdio::null()).stderr(Stdio::null()).output();
    out.map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).unwrap_or_default()
}

/// The os-release file (with a variable for the tests, which run on NixOS too).
fn is_nixos() -> bool {
    let file = std::env::var("WEBDE_OS_RELEASE").unwrap_or_else(|_| "/etc/os-release".into());
    std::fs::read_to_string(file).is_ok_and(|t| t.lines().any(|l| l.trim_matches('"') == "ID=nixos"))
}

fn in_data_dirs(file: &str) -> bool {
    let dirs = std::env::var("XDG_DATA_DIRS").unwrap_or_default();
    dirs.split(':').filter(|d| !d.is_empty()).chain(["/usr/local/share", "/usr/share"]).any(|d| Path::new(d).join(file).exists())
}

/// "a, b and c".
fn and(names: &[&str]) -> String {
    match names {
        [] => String::new(),
        [one] => one.to_string(),
        [most @ .., last] => format!("{} and {last}", most.join(", ")),
    }
}

fn in_group(user: &str, group: &str) -> bool {
    let groups = std::fs::read_to_string("/etc/group").unwrap_or_default();
    groups.lines().filter_map(|l| l.strip_prefix(group)?.strip_prefix(':')).any(|l| l.rsplit(':').next().is_some_and(|m| m.split(',').any(|m| m == user)))
}

/// `systemctl is-enabled`: enabled?, and why the unit can't be used.
fn unit(scope: &[&str], name: &str) -> (bool, Option<String>) {
    if find("systemctl").is_none() {
        return (false, Some("This system doesn’t use systemd.".into()));
    }
    let args: Vec<&str> = scope.iter().copied().chain(["is-enabled", name]).collect();
    match said("systemctl", &args).as_str() {
        "enabled" => (true, None),
        "not-found" => (false, Some("The service isn’t installed. WebDE’s packages include it.".into())),
        "" => (false, Some(if scope.is_empty() { "The service isn’t installed. WebDE’s packages include it." } else { "Your user’s services can’t be reached from this terminal, or WebDE’s isn’t installed." }.into())),
        _ => (false, None),
    }
}

impl System {
    pub fn probe() -> System {
        let user = polkit::current_user();
        let service = format!("webde@{user}");
        let (serves, no_service) = unit(&[], &service);
        let (alongside, no_alongside) = unit(&["--user"], "webde");
        let mode = if serves { Mode::Service } else if alongside { Mode::Alongside } else { Mode::Manual };
        let active = match mode {
            Mode::Service => said("systemctl", &["is-active", &service]) == "active",
            Mode::Alongside => said("systemctl", &["--user", "is-active", "webde"]) == "active",
            Mode::Manual => false,
        };
        let browsers: Vec<String> = BROWSERS.iter().filter(|b| find(b).is_some()).map(|b| b.to_string()).collect();
        let mut missing = Vec::new();
        if !in_data_dirs("wayland-sessions/webde.desktop") || find("webde-session").is_none() {
            missing.push("WebDE’s login session, which its packages include");
        }
        if find("sway").is_none() {
            missing.push("sway");
        }
        if browsers.is_empty() {
            missing.push("a Chromium-based browser");
        }
        let no_login_screen = (!missing.is_empty()).then(|| and(&missing));
        let mut missing = Vec::new();
        if !in_data_dirs("dbus-1/services/org.freedesktop.portal.Desktop.service") {
            missing.push("xdg-desktop-portal");
        }
        if !in_data_dirs("xdg-desktop-portal/portals/gtk.portal") {
            missing.push("xdg-desktop-portal-gtk");
        }
        let no_portals = (!missing.is_empty()).then(|| and(&missing));
        // (ufw's own `status` is for root only.)
        let ufw = std::fs::read_to_string("/etc/ufw/ufw.conf").is_ok_and(|t| t.lines().any(|l| l.trim().eq_ignore_ascii_case("enabled=yes")));
        let firewall = if ufw && find("ufw").is_some() {
            Some(Firewall::Ufw)
        } else {
            (said("systemctl", &["is-active", "firewalld"]) == "active").then_some(Firewall::Firewalld)
        };
        let mut interfaces: Vec<(String, Vec<IpAddr>)> = Vec::new();
        for (name, ip) in listen::addresses().into_iter().filter(|(_, ip)| !ip.is_loopback()) {
            match interfaces.iter_mut().find(|(n, _)| *n == name) {
                Some((_, ips)) => ips.push(ip),
                None => interfaces.push((name, vec![ip])),
            }
        }
        let mut gpus: Vec<PathBuf> = std::fs::read_dir("/dev/dri").into_iter().flatten().flatten().map(|e| e.path()).collect();
        gpus.retain(|p| p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("renderD")));
        gpus.sort();
        System {
            nixos: is_nixos(),
            sudo: ["sudo", "doas"].into_iter().find(|p| find(p).is_some()).map(String::from),
            mode,
            no_alongside,
            no_service,
            active,
            linger: Path::new("/var/lib/systemd/linger").join(&user).exists(),
            no_login_screen,
            browsers,
            firewall,
            interfaces,
            slow_start: std::fs::read_to_string(link::SLOW_START_AFTER_IDLE).is_ok_and(|s| s.trim() == "1"),
            tailscale: tailscale::read_status(),
            gpus: gpus.into_iter().map(|p| p.to_string_lossy().into_owned()).collect(),
            controllers: in_group(&user, "input"),
            no_portals,
            user,
        }
    }

    /// From one way of starting to another.
    pub fn change_mode(&self, to: Mode) -> Vec<Step> {
        let service = format!("webde@{}", self.user);
        let unit = |mode, verb: &str| match mode {
            Mode::Manual => None,
            Mode::Alongside => Some(Step::new(false, &["systemctl", "--user", verb, "--now", "webde"])),
            Mode::Service => Some(Step::new(true, &["systemctl", verb, "--now", &service])),
        };
        if to == self.mode {
            return Vec::new();
        }
        // The old one first: only one can have the port.
        unit(self.mode, "disable").into_iter().chain(unit(to, "enable")).collect()
    }

    /// For the settings to apply: the service that runs, started again.
    pub fn restart(&self) -> Option<Step> {
        let service = format!("webde@{}", self.user);
        match self.mode {
            _ if !self.active => None,
            Mode::Manual => None,
            Mode::Alongside => Some(Step::new(false, &["systemctl", "--user", "restart", "webde"])),
            Mode::Service => Some(Step::new(true, &["systemctl", "restart", &service])),
        }
    }

    pub fn steps(&self, action: Action, port: u16) -> Vec<Step> {
        match action {
            Action::OpenPort => match self.firewall {
                Some(Firewall::Ufw) => vec![Step::new(true, &["ufw", "allow", &format!("{port}/tcp")])],
                Some(Firewall::Firewalld) => vec![
                    Step::new(true, &["firewall-cmd", "--permanent", &format!("--add-port={port}/tcp")]),
                    Step::new(true, &["firewall-cmd", "--reload"]),
                ],
                None => Vec::new(),
            },
            Action::SmoothScrolling => {
                let write = format!("echo 'net.ipv4.tcp_slow_start_after_idle = 0' > {SYSCTL_FILE} && sysctl -q -p {SYSCTL_FILE}");
                vec![Step::new(true, &["sh", "-c", &write])]
            }
            Action::Tailscale => {
                let mut steps = Vec::new();
                if self.tailscale.state == "down" {
                    steps.push(Step::new(true, &["systemctl", "enable", "--now", "tailscaled"]));
                }
                if !self.tailscale.operator {
                    steps.push(Step::new(true, &["tailscale", "set", &format!("--operator={}", self.user)]));
                }
                match self.tailscale.state.as_str() {
                    "running" => {}
                    // Logged in, but turned off.
                    "stopped" => steps.push(Step::new(true, &["tailscale", "up"])),
                    _ => steps.push(Step::new(true, &["tailscale", "login"])),
                }
                steps
            }
            Action::Controllers => vec![Step::new(true, &["usermod", "-aG", "input", &self.user])],
            Action::Linger => vec![Step::new(false, &["loginctl", "enable-linger", &self.user])],
        }
    }
}

/// Whether something answers at WebDE's address on this computer.
pub fn port_taken(listen: &str) -> bool {
    let Some((host, port)) = listen.rsplit_once(':') else { return false };
    let host = match host.trim_matches(['[', ']']) {
        "0.0.0.0" | "::" | "" => "127.0.0.1",
        h => h,
    };
    let addrs = port.parse::<u16>().ok().and_then(|p| (host, p).to_socket_addrs().ok());
    addrs.into_iter().flatten().any(|a| TcpStream::connect_timeout(&a, CONNECT_TIMEOUT).is_ok())
}
