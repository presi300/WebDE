//! VPN connections through NetworkManager (`nmcli`): WireGuard, and the
//! VPN plugins' (OpenVPN and the like). Listed, connected and
//! disconnected, removed, and WireGuard ones imported from a `.conf` file,
//! for Settings → Remote access. WebDE keeps nothing of its own about
//! them: NetworkManager has them, and whether WebDE is served on one is
//! the `networks` setting (listen.rs).
//!
//! Whether WebDE's user may change connections is NetworkManager's
//! polkit policy: usually yes in a local session; otherwise polkit asks,
//! and the prompt comes to the page (polkit.rs).

use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::Serialize;

/// The command (found on PATH).
const COMMAND: &str = "nmcli";
/// Listing, or anything else that should be quick: given up on after
/// this (NetworkManager stuck).
const QUICK: Duration = Duration::from_secs(10);
/// Connecting waits for the VPN's handshake, or a password prompt.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(120);
/// A WireGuard file is a few lines; anything this big isn't one.
pub const MAX_CONF: usize = 64 << 10;
/// Linux's longest interface name (IFNAMSIZ - 1): an imported WireGuard
/// connection's interface is named after its file.
const MAX_IFNAME: usize = 15;

/// One VPN connection.
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct Vpn {
    pub name: String,
    pub uuid: String,
    /// `wireguard`, or `vpn` (a VPN plugin's).
    pub kind: String,
    /// Its network interface while connected (or, for WireGuard, the one
    /// it will have): what `networks` names.
    pub interface: String,
    /// `activated`, `activating`, `deactivating`, or empty when it isn't
    /// connected.
    pub state: String,
}

/// The VPN connections, or why there are none to show (NetworkManager not
/// installed or not running).
pub fn list() -> Result<Vec<Vpn>, String> {
    let out = run(&["-t", "-f", "NAME,UUID,TYPE,DEVICE,STATE", "connection", "show"], QUICK)?;
    let mut vpns: Vec<Vpn> = String::from_utf8_lossy(&out)
        .lines()
        .filter_map(|line| {
            let f = fields(line);
            let [name, uuid, kind, device, state] = <[String; 5]>::try_from(f).ok()?;
            matches!(kind.as_str(), "wireguard" | "vpn").then_some(Vpn { name, uuid, kind, interface: device, state })
        })
        .collect();
    // Not connected: WireGuard's interface is in its settings.
    for v in vpns.iter_mut().filter(|v| v.interface.is_empty() && v.kind == "wireguard") {
        if let Ok(out) = run(&["-g", "connection.interface-name", "connection", "show", "uuid", &v.uuid], QUICK) {
            v.interface = String::from_utf8_lossy(&out).trim().to_string();
        }
    }
    vpns.sort_by_key(|v| v.name.to_lowercase());
    Ok(vpns)
}

/// Connect or disconnect one.
pub fn set_up(uuid: &str, up: bool) -> Result<(), String> {
    let uuid = checked(uuid)?;
    run(&["connection", if up { "up" } else { "down" }, "uuid", uuid], if up { CONNECT_TIMEOUT } else { QUICK }).map(|_| ())
}

/// Remove one from NetworkManager.
pub fn remove(uuid: &str) -> Result<(), String> {
    run(&["connection", "delete", "uuid", checked(uuid)?], QUICK).map(|_| ())
}

/// Import a WireGuard `.conf` as a connection named (and with an
/// interface named) `name`, not connected and not connecting by itself:
/// a VPN that takes all of the server's traffic could cut off the browser
/// importing it, so connecting is its own step. `dir`: a private folder
/// for the file meanwhile. Its UUID.
pub fn import(dir: &Path, name: &str, conf: &str) -> Result<String, String> {
    let name = interface_name(name)?;
    if conf.len() > MAX_CONF || !conf.contains("[Interface]") {
        return Err("This isn’t a WireGuard file: it has no [Interface] section.".into());
    }
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let _ = std::fs::set_permissions(dir, std::os::unix::fs::PermissionsExt::from_mode(0o700));
    let file = dir.join(format!("{name}.conf"));
    // The private key's in it: readable by us only, and gone after.
    crate::login::access::write_private(&file, conf.as_bytes()).map_err(|e| e.to_string())?;
    let r = run(&["connection", "import", "type", "wireguard", "file", &file.to_string_lossy()], QUICK);
    let _ = std::fs::remove_file(&file);
    let out = String::from_utf8_lossy(&r?).into_owned();
    // "Connection 'wg0' (UUID) successfully added."
    let uuid = out.split(['(', ')']).nth(1).filter(|u| checked(u).is_ok()).ok_or_else(|| format!("NetworkManager said: {}", out.trim()))?.to_string();
    // Imported, it connects at once: undo that.
    let _ = run(&["connection", "modify", "uuid", &uuid, "connection.autoconnect", "no"], QUICK);
    let _ = run(&["connection", "down", "uuid", &uuid], QUICK);
    Ok(uuid)
}

/// A connection's name from a file's: an interface name (letters, digits,
/// `-` and `_`, up to 15, not starting with `-`).
fn interface_name(name: &str) -> Result<String, String> {
    let name = name.trim().trim_end_matches(".conf");
    let ok = !name.is_empty() && name.len() <= MAX_IFNAME && !name.starts_with('-') && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if ok { Ok(name.to_string()) } else { Err(format!("The name can have up to {MAX_IFNAME} letters, digits, hyphens and underscores, for example “wg-home”.")) }
}

/// A UUID as NetworkManager gives them (never an option to nmcli).
fn checked(uuid: &str) -> Result<&str, String> {
    let ok = uuid.len() == 36 && uuid.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-');
    if ok { Ok(uuid) } else { Err("This connection no longer exists.".into()) }
}

/// `nmcli -t`'s fields: `:` separates them, `\` escapes `:` and `\`.
fn fields(line: &str) -> Vec<String> {
    let mut out = vec![String::new()];
    let mut chars = line.chars();
    while let Some(c) = chars.next() {
        match c {
            '\\' => out.last_mut().unwrap().extend(chars.next()),
            ':' => out.push(String::new()),
            c => out.last_mut().unwrap().push(c),
        }
    }
    out
}

/// Run `nmcli ARGS`: its output, or what went wrong, in its own words.
fn run(args: &[&str], timeout: Duration) -> Result<Vec<u8>, String> {
    let mut child = match Command::new(COMMAND).args(args).env("LC_ALL", "C").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn() {
        Ok(c) => c,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err("NetworkManager isn’t installed on the server".into()),
        Err(e) => return Err(e.to_string()),
    };
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if started.elapsed() > timeout => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("NetworkManager didn’t respond within {} seconds", timeout.as_secs()));
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(20)),
            Err(e) => return Err(e.to_string()),
        }
    }
    // Small outputs: they fit the pipes while it runs.
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(out.stdout)
    } else {
        let said = String::from_utf8_lossy(&out.stderr).trim().trim_start_matches("Error: ").to_string();
        Err(if said.is_empty() { format!("NetworkManager reported an error ({})", out.status) } else { said })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn terse_fields() {
        assert_eq!(fields(r"My\: VPN:abc:wireguard::"), ["My: VPN", "abc", "wireguard", "", ""]);
        assert_eq!(fields(r"a\\b:c"), [r"a\b", "c"]);
    }

    #[test]
    fn names() {
        assert_eq!(interface_name("wg-home.conf").unwrap(), "wg-home");
        assert!(interface_name("-x").is_err() && interface_name("a name").is_err() && interface_name("much-too-long-name").is_err());
        assert!(checked("--help").is_err());
    }
}
