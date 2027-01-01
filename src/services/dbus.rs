//! A private D-Bus session bus for each session.
//!
//! Without one, apps share the bus of the desktop WebDE was started from.
//! Anything started through that bus then appears on the host desktop
//! instead of in WebDE: D-Bus-activated services and apps (file managers,
//! `xdg-open` via portals, notification daemons), and single-instance apps
//! that hand their command line to a copy already running on the host.
//!
//! The bus daemon gets the session's app environment, so the services it
//! activates connect to this session's Wayland and X displays.
//!
//! Some per-user services must not run twice: the keyring, and the document
//! portal (its FUSE mount point is the host's). Started again on the
//! private bus, they fail to take their name and everything asking for them
//! hangs for D-Bus's 25 s activation timeout (GTK apps took 25 s to open,
//! waiting for the portal, which waited for the keyring). Those the host
//! runs are forwarded to the host's bus (see [`forward`]); the rest can't
//! be started on the private bus (a service file that fails at once, in a
//! service directory that takes precedence).
//!
//! Snaps need two things more, given only where snap is installed. `snap run`
//! asks the bus for systemd, to put the app in a scope of its own, and gives up
//! without it: that one request is forwarded (see [`is_snaps_scope`]). And their
//! AppArmor profile only lets them connect to the addresses buses usually have:
//! the bus listens at such a one (see [`address`]).

use std::os::fd::AsRawFd;
use std::os::linux::net::SocketAddrExt;
use std::os::unix::net::{SocketAddr, UnixStream};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use crate::logging::OrLog;

/// How long the bus daemon has to answer.
const START_TIMEOUT: Duration = Duration::from_secs(3);
const START_POLL: Duration = Duration::from_millis(10);

/// What starts snaps' scopes.
const SYSTEMD: &str = "org.freedesktop.systemd1";

pub struct Bus {
    child: Child,
    path: PathBuf,
    /// Our config file and service directory.
    extra: Vec<PathBuf>,
    pub address: String,
}

/// Whether apps here may be snaps.
fn has_snap() -> bool {
    std::env::var_os("PATH").is_some_and(|p| std::env::split_paths(&p).any(|d| d.join("snap").is_file()))
}

fn socket_path(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{id}.bus"))
}

/// The abstract socket (one without a file) the bus has where there are snaps. AppArmor's
/// `dbus-session-strict`, which their profiles include, allows `@/tmp/dbus-*`. Other users can
/// reach it, but dbus-daemon only lets this one in.
fn abstract_name(id: &str) -> String {
    format!("/tmp/dbus-webde-{id}")
}

fn address(dir: &Path, id: &str, snaps: bool) -> String {
    if snaps { format!("unix:abstract={}", abstract_name(id)) } else { format!("unix:path={}", socket_path(dir, id).display()) }
}

/// What the environment of a session's apps says of its bus: one of these. (Both, as snap may
/// have been installed since the session started.)
pub fn env_marks(dir: &Path, id: &str) -> [String; 2] {
    [false, true].map(|snaps| format!("DBUS_SESSION_BUS_ADDRESS={}", address(dir, id, snaps)))
}

/// Whether the bus answers, and is ours: anyone could have taken an abstract name before it.
fn answers(path: &Path, id: &str, snaps: bool) -> bool {
    let stream = if snaps {
        SocketAddr::from_abstract_name(abstract_name(id)).and_then(|a| UnixStream::connect_addr(&a))
    } else {
        UnixStream::connect(path)
    };
    let Ok(stream) = stream else { return false };
    let mut peer = libc::ucred { pid: 0, uid: libc::uid_t::MAX, gid: 0 };
    let mut len = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
    // SAFETY: `peer` and `len` are ours and match what SO_PEERCRED writes; getuid can't fail.
    unsafe {
        libc::getsockopt(stream.as_raw_fd(), libc::SOL_SOCKET, libc::SO_PEERCRED, (&raw mut peer).cast(), &raw mut len) == 0
            && peer.uid == libc::getuid()
    }
}

/// Call a method and wait for its answer. For WebDE's own threads: inside a method WebDE serves
/// itself, zbus panics (`block_on` would wait for the thread it runs on).
pub(crate) fn call<B>(conn: &zbus::Connection, bus: &str, path: &str, interface: &str, method: &str, body: &B) -> zbus::Result<zbus::Message>
where
    B: serde::Serialize + zbus::DynamicType,
{
    zbus::block_on(conn.call_method(Some(bus), path, Some(interface), method, body))
}

/// The messages of a stream, for a thread to loop over. Ends when the connection does. Read it
/// without long pauses: once its queue is full, the connection waits for it.
pub(crate) fn messages(mut stream: zbus::MessageStream) -> impl Iterator<Item = zbus::Message> + Send {
    // The trait as zbus passes it on to its macros, which saves a dependency for one method.
    use zbus::export::futures_core::Stream;
    std::iter::from_fn(move || zbus::block_on(std::future::poll_fn(|cx| std::pin::Pin::new(&mut stream).poll_next(cx)))).flatten()
}

/// Which of `names` to forward to the host (it runs them) and which to keep
/// from starting on the private bus.
pub fn plan(names: &[String]) -> (Vec<String>, Vec<String>) {
    let Ok(host) = zbus::block_on(zbus::Connection::session()) else {
        // No host bus: nothing runs twice, everything may start here.
        return (Vec::new(), Vec::new());
    };
    let running = |name: &str| -> bool {
        call(&host, "org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "NameHasOwner", &(name,))
            .and_then(|r| r.body().deserialize())
            .unwrap_or(false)
    };
    let (mut forward, mut block): (Vec<String>, Vec<String>) = names.iter().cloned().partition(|n| running(n));
    // The document portal is one per user (its FUSE mount is
    // $XDG_RUNTIME_DIR/doc): a second can't start. Flatpak apps need it
    // (they wait for it, then lack file access): use the host's, and the
    // permission store it keeps its grants in.
    for name in ["org.freedesktop.portal.Documents", "org.freedesktop.impl.portal.PermissionStore"] {
        if running(name) && !forward.iter().any(|n| n == name) {
            forward.push(name.into());
            // Until the forwarder has the name, asking must fail at once:
            // a private copy can't mount and leaves callers hanging.
            block.push(name.into());
        }
    }
    if has_snap() && running(SYSTEMD) && !forward.iter().any(|n| n == SYSTEMD) {
        forward.push(SYSTEMD.into());
    }
    (forward, block)
}

/// The standard session bus configuration: the one that came with the `dbus-daemon` we run.
/// `--session` isn't enough: Nix's looks in /etc/dbus-1, which other distributions don't have.
fn session_conf() -> Option<PathBuf> {
    let exe = std::env::var_os("PATH")
        .and_then(|p| std::env::split_paths(&p).map(|d| d.join("dbus-daemon")).find(|p| p.is_file()))
        .and_then(|p| std::fs::canonicalize(p).ok());
    let mut candidates: Vec<PathBuf> = exe.and_then(|e| Some(e.parent()?.parent()?.join("share/dbus-1/session.conf"))).into_iter().collect();
    candidates.extend(["/usr/share/dbus-1/session.conf", "/etc/dbus-1/session.conf"].map(PathBuf::from));
    candidates.into_iter().find(|p| p.is_file())
}

impl Bus {
    /// Start `dbus-daemon` listening at `<dir>/<id>.bus` (or see [`address`]).
    /// `env` is the environment activated services should get.
    pub fn start(dir: &Path, id: &str, env: &[(String, String)], remove: &[&str], block: &[String]) -> Option<Bus> {
        let path = socket_path(dir, id);
        let _ = std::fs::remove_file(&path);
        let snaps = has_snap();
        let address = address(dir, id, snaps);
        let mut cmd = Command::new("dbus-daemon");
        let mut extra = Vec::new();
        match session_conf() {
            Some(standard) if block.is_empty() => {
                cmd.arg(format!("--config-file={}", standard.display()));
            }
            Some(standard) => {
                let services = dir.join(format!("{id}.services"));
                let conf = dir.join(format!("{id}.bus.conf"));
                std::fs::create_dir_all(&services).or_warn("D-Bus: creating the services folder");
                for name in block {
                    std::fs::write(
                        services.join(format!("{name}.service")),
                        format!("[D-BUS Service]\nName={name}\nExec=/bin/sh -c 'exit 1'\n"),
                    )
                    .or_warn("D-Bus: writing a blocked service");
                }
                let xml = |p: &Path| p.display().to_string().replace('&', "&amp;").replace('<', "&lt;");
                std::fs::write(
                    &conf,
                    format!(
                        "<!DOCTYPE busconfig PUBLIC \"-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN\" \
                         \"http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd\">\n\
                         <busconfig>\n  <servicedir>{}</servicedir>\n  <include>{}</include>\n</busconfig>\n",
                        xml(&services),
                        xml(&standard)
                    ),
                )
                .or_warn("D-Bus: writing the bus config");
                cmd.arg(format!("--config-file={}", conf.display()));
                extra = vec![conf, services];
            }
            None => {
                cmd.arg("--session");
            }
        }
        cmd.args(["--nofork", "--nopidfile", "--nosyslog"])
            .arg(format!("--address={address}"))
            // (The apps it starts are in the same folder.)
            .current_dir(crate::session::launch::start_folder())
            .stdin(Stdio::null())
            .stdout(Stdio::null());
        for var in remove {
            cmd.env_remove(var);
        }
        cmd.envs(env.iter().map(|(k, v)| (k, v)))
            .env("DBUS_SESSION_BUS_ADDRESS", &address);
        // SAFETY: prctl is async-signal-safe. The bus goes away with the
        // session, however the session ends.
        unsafe {
            cmd.pre_exec(|| {
                libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM);
                Ok(())
            });
        }
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                tracing::warn!("no private D-Bus session bus (dbus-daemon: {e}); apps share the host's");
                return None;
            }
        };
        let deadline = Instant::now() + START_TIMEOUT;
        // Connecting, not only looking for the socket: its file is there a moment before the bus
        // listens, and a connection refused then left the session without tray and portal.
        while !answers(&path, id, snaps) {
            if Instant::now() > deadline || matches!(child.try_wait(), Ok(Some(_))) {
                tracing::warn!("dbus-daemon didn't start; apps share the host's session bus");
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
            std::thread::sleep(START_POLL);
        }
        tracing::info!("private session bus: {address}");
        Some(Bus { child, path, extra, address })
    }

    pub fn pid(&self) -> u32 {
        self.child.id()
    }

    /// dbus-daemon has exited.
    pub fn exited(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(Some(_)))
    }

    /// Add variables to what activated services get (e.g. DISPLAY once
    /// Xwayland is up).
    pub fn update_env(&self, vars: &[(&str, String)]) {
        let mut cmd = Command::new("dbus-update-activation-environment");
        cmd.args(vars.iter().map(|(k, v)| format!("{k}={v}")))
            .env("DBUS_SESSION_BUS_ADDRESS", &self.address)
            .stdin(Stdio::null())
            .stdout(Stdio::null());
        match cmd.spawn() {
            Ok(mut c) => {
                std::thread::spawn(move || c.wait());
            }
            Err(e) => tracing::warn!("dbus-update-activation-environment: {e}"),
        }
    }
}

impl Drop for Bus {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_file(&self.path);
        for p in &self.extra {
            let _ = if p.is_dir() { std::fs::remove_dir_all(p) } else { std::fs::remove_file(p) };
        }
    }
}

/// Forwards some names from the private bus to the host's session bus.
///
/// Per-user services that must not run twice live there: the keyring
/// (`org.freedesktop.secrets`, KWallet). Started again on the private bus,
/// gnome-keyring finds the host's instance and never takes the name, so
/// every app asking for it hangs for D-Bus's 25 s activation timeout.
/// Forwarded, apps in the session use the user's real keyring.
///
/// Method calls to a forwarded name are re-sent to the same name on the
/// host bus, byte for byte (file descriptors included), and the replies
/// sent back; the service's signals are re-emitted on the private bus.
pub fn forward(private: &str, names: &[String]) {
    if names.is_empty() {
        return;
    }
    if let Err(e) = forward_inner(private, names) {
        tracing::warn!("D-Bus forwarding unavailable: {e}");
    }
}

fn forward_inner(private: &str, names: &[String]) -> zbus::Result<()> {
    let mut forwarded = Vec::new();
    for name in names {
        match forward_one(private, name) {
            Ok(true) => forwarded.push(name.as_str()),
            Ok(false) => {}
            Err(e) => tracing::warn!("can't forward {name}: {e}"),
        }
    }
    if !forwarded.is_empty() {
        tracing::info!("forwarding to the host's session bus: {}", forwarded.join(", "));
    }
    Ok(())
}

/// Whether a call to systemd is the one that's forwarded: a scope for a snap. The user's systemd
/// isn't the session's apps' to use otherwise: Chromium and Flatpak would move their
/// processes out of the login session WebDE runs in.
fn is_snaps_scope(msg: &zbus::Message) -> bool {
    use zbus::OwnedVariant;
    type Properties = Vec<(String, OwnedVariant)>;
    let h = msg.header();
    h.interface().is_some_and(|i| i.as_str() == "org.freedesktop.systemd1.Manager")
        && h.member().is_some_and(|m| m.as_str() == "StartTransientUnit")
        && msg
            .body()
            .deserialize::<(String, String, Properties, Vec<(String, Properties)>)>()
            .is_ok_and(|(unit, ..)| unit.starts_with("snap.") && unit.ends_with(".scope"))
}

/// Forward one service, on connections of its own: callers (GDBus proxies)
/// often address the owner's unique name rather than the service's, which
/// then stands for this service alone.
fn forward_one(private: &str, name: &str) -> zbus::Result<bool> {
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};
    use zbus::{Connection, MessageStream, connection};
    use zbus::message::{Flags, Type};

    const DBUS: (&str, &str, &str) = ("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus");
    // The session process still has the host's DBUS_SESSION_BUS_ADDRESS.
    let host = zbus::block_on(Connection::session())?;
    let ours = zbus::block_on(connection::Builder::address(private).build())?;
    // Listening before taking the name: no call slips through between.
    let calls = messages(MessageStream::from(&ours));
    let answers = messages(MessageStream::from(&host));
    // RequestName by hand: zbus's own would start its object server,
    // which would answer the forwarded calls itself.
    let r: u32 = call(&ours, DBUS.0, DBUS.1, DBUS.2, "RequestName", &(name, 4u32))?.body().deserialize()?;
    if r != 1 {
        return Ok(false);
    }
    let rule = format!("type='signal',sender='{name}'");
    call(&host, DBUS.0, DBUS.1, DBUS.2, "AddMatch", &(rule,))?;
    let unique = ours.unique_name().map(|u| u.to_string()).unwrap_or_default();

    fn copy(msg: &zbus::Message, b: zbus::message::Builder<'_>) -> zbus::Result<zbus::Message> {
        let body = msg.body();
        let data = body.data();
        use std::os::fd::AsFd;
        let fds = data
            .fds()
            .iter()
            .map(|f| f.as_fd().try_clone_to_owned().map(zbus::OwnedFd::from))
            .collect::<std::io::Result<Vec<_>>>()
            .map_err(|e| zbus::Error::InputOutput(e.into()))?;
        // SAFETY: the bytes and signature come from a valid message.
        unsafe { b.build_raw_body(data.bytes(), body.signature().clone(), fds) }
    }

    // Host serial → the private-bus call it answers.
    let pending: Arc<Mutex<HashMap<u32, zbus::Message>>> = Default::default();

    // Calls from the session's apps.
    {
        let (host, refuse, pending, name) = (host.clone(), ours.clone(), pending.clone(), name.to_string());
        std::thread::Builder::new().name("dbus-forward-in".into()).spawn(move || {
            for msg in calls {
                let h = msg.header();
                if msg.message_type() != Type::MethodCall || !h.destination().is_some_and(|d| d.as_str() == name || d.as_str() == unique) {
                    continue;
                }
                let (Some(path), Some(member)) = (h.path(), h.member()) else { continue };
                if name == SYSTEMD && !is_snaps_scope(&msg) {
                    let refusal = zbus::Message::error(&h, "org.freedesktop.DBus.Error.AccessDenied")
                        .build(&("WebDE only forwards requests for snaps' scopes",));
                    if let Ok(refusal) = refusal {
                        let _ = zbus::block_on(refuse.send(&refusal));
                    }
                    continue;
                }
                let build = || -> zbus::Result<zbus::Message> {
                    let mut b = zbus::Message::method_call(path.clone(), member.clone()).destination(name.as_str());
                    if let Some(i) = h.interface() {
                        b = b.interface(i.clone());
                    }
                    if h.primary().flags().contains(Flags::NO_REPLY_EXPECTED) {
                        b = b.with_flags(Flags::NO_REPLY_EXPECTED);
                    }
                    copy(&msg, b)
                };
                match build() {
                    Ok(out) => {
                        if !h.primary().flags().contains(Flags::NO_REPLY_EXPECTED) {
                            pending.lock().unwrap().insert(out.primary_header().serial_num().get(), msg.clone());
                        }
                        let _ = zbus::block_on(host.send(&out));
                    }
                    Err(e) => tracing::debug!("forward: {e}"),
                }
            }
        })?;
    }
    // Replies and signals from the host.
    {
        std::thread::Builder::new().name("dbus-forward-out".into()).spawn(move || {
            for msg in answers {
                let h = msg.header();
                let out = match msg.message_type() {
                    Type::MethodReturn | Type::Error => {
                        let Some(serial) = h.reply_serial() else { continue };
                        let Some(call) = pending.lock().unwrap().remove(&serial.get()) else { continue };
                        let ch = call.header();
                        let b = if msg.message_type() == Type::Error {
                            h.error_name().map(|e| zbus::Message::error(&ch, e.clone()))
                        } else {
                            Some(zbus::Message::method_return(&ch))
                        };
                        b.map(|b| copy(&msg, b))
                    }
                    Type::Signal => {
                        // Only the forwarded service's signals are subscribed
                        // to (and the bus's own, which stay on the host).
                        let (Some(path), Some(iface), Some(member)) = (h.path(), h.interface(), h.member()) else { continue };
                        if h.sender().is_some_and(|s| s.as_str() == "org.freedesktop.DBus") {
                            continue;
                        }
                        Some(copy(&msg, zbus::Message::signal(path.clone(), iface.clone(), member.clone())))
                    }
                    _ => None,
                };
                if let Some(Ok(out)) = out {
                    let _ = zbus::block_on(ours.send(&out));
                }
            }
        })?;
    }
    Ok(true)
}
