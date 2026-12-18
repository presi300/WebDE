//! The kiosk: WebDE on this machine's own screen (the login screen's WebDE
//! session runs a browser on sway). Its settings (`[kiosk]` in the config
//! file) become a sway config snippet that the session's sway includes;
//! changes are applied by reloading sway over its IPC socket.
//!
//! Both live at fixed places in `$XDG_RUNTIME_DIR` (`webde-kiosk.sock`,
//! `webde-kiosk.conf`; `WEBDE_KIOSK_DIR` overrides it). Only a WebDE the
//! login session started (`WEBDE_LOGIN_SESSION`) manages the kiosk, so
//! another one for the same user can't change it.

use std::io::{Read, Write};
use std::os::unix::fs::DirBuilderExt;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use crate::config::{Kiosk, Pointer};

/// sway answers at once; this only stops a hung sway from hanging us.
const IPC_TIMEOUT: Duration = Duration::from_secs(3);

fn runtime_dir() -> PathBuf {
    std::env::var_os("WEBDE_KIOSK_DIR").or_else(|| std::env::var_os("XDG_RUNTIME_DIR")).map(PathBuf::from).unwrap_or_else(std::env::temp_dir)
}

/// This WebDE is the login session's (whose screen the kiosk is).
fn managed() -> bool {
    std::env::var_os("WEBDE_LOGIN_SESSION").is_some()
}

pub fn socket() -> PathBuf {
    runtime_dir().join("webde-kiosk.sock")
}

pub fn conf_path() -> PathBuf {
    runtime_dir().join("webde-kiosk.conf")
}

const RUN_COMMAND: u32 = 0;
const GET_OUTPUTS: u32 = 3;
const GET_INPUTS: u32 = 100;

/// One sway IPC request.
fn ipc(kind: u32, payload: &str) -> std::io::Result<Value> {
    let mut s = UnixStream::connect(socket())?;
    s.set_read_timeout(Some(IPC_TIMEOUT))?;
    s.set_write_timeout(Some(IPC_TIMEOUT))?;
    let mut msg = b"i3-ipc".to_vec();
    msg.extend_from_slice(&(payload.len() as u32).to_ne_bytes());
    msg.extend_from_slice(&kind.to_ne_bytes());
    msg.extend_from_slice(payload.as_bytes());
    s.write_all(&msg)?;
    let mut head = [0u8; 14];
    s.read_exact(&mut head)?;
    if &head[..6] != b"i3-ipc" {
        return Err(std::io::Error::other("not sway"));
    }
    let len = u32::from_ne_bytes(head[6..10].try_into().unwrap()) as usize;
    let mut body = vec![0u8; len];
    s.read_exact(&mut body)?;
    serde_json::from_slice(&body).map_err(std::io::Error::other)
}

/// The kiosk is running (its sway answers).
pub fn available() -> bool {
    managed() && ipc(GET_OUTPUTS, "").is_ok()
}

/// A value for sway's config: quoted if it needs to be.
fn quote(v: &str) -> String {
    if !v.is_empty() && v.chars().all(|c| c.is_ascii_alphanumeric() || "-_.,:+@/".contains(c)) {
        v.to_string()
    } else {
        format!("\"{}\"", v.replace('\\', "\\\\").replace('"', "\\\""))
    }
}

fn pointer(kind: &str, p: &Pointer, touchpad: bool, out: &mut String) {
    let on = |b: bool| if b { "enabled" } else { "disabled" };
    let profile = if p.accel_profile == "flat" { "flat" } else { "adaptive" };
    out.push_str(&format!("input type:{kind} {{\n"));
    out.push_str(&format!("    accel_profile {profile}\n    pointer_accel {:.2}\n", p.speed.clamp(-1.0, 1.0)));
    out.push_str(&format!("    natural_scroll {}\n    left_handed {}\n", on(p.natural_scroll), on(p.left_handed)));
    out.push_str(&format!("    scroll_factor {:.2}\n", p.scroll_factor.clamp(0.1, 10.0)));
    if touchpad {
        out.push_str(&format!("    tap {}\n    dwt {}\n", on(p.tap), on(p.disable_while_typing)));
    }
    out.push_str("}\n");
}

/// The sway config snippet for these settings.
pub fn sway_config(k: &Kiosk) -> String {
    let mut out = String::from("# Written by WebDE from its kiosk settings ([kiosk] in config.toml); changes here are overwritten.\n");
    pointer("pointer", &k.mouse, false, &mut out);
    pointer("touchpad", &k.touchpad, true, &mut out);
    let kb = &k.keyboard;
    out.push_str("input type:keyboard {\n");
    for (key, v) in [("xkb_layout", &kb.layout), ("xkb_variant", &kb.variant), ("xkb_options", &kb.options)] {
        if !v.trim().is_empty() {
            out.push_str(&format!("    {key} {}\n", quote(v.trim())));
        }
    }
    out.push_str(&format!("    repeat_delay {}\n    repeat_rate {}\n}}\n", kb.repeat_delay.clamp(100, 2000), kb.repeat_rate.clamp(1, 100)));
    for o in &k.outputs {
        if o.name.is_empty() || o.name.contains(['"', '\n']) {
            continue;
        }
        let mut line = format!("output {}", quote(&o.name));
        if !o.enabled {
            line.push_str(" disable");
        } else {
            if !o.mode.trim().is_empty() {
                line.push_str(&format!(" mode {}", quote(o.mode.trim())));
            }
            if o.scale > 0.0 {
                line.push_str(&format!(" scale {}", o.scale.clamp(0.5, 4.0)));
            }
            line.push_str(&format!(" adaptive_sync {}", if o.adaptive_sync { "on" } else { "off" }));
        }
        out.push_str(&line);
        out.push('\n');
    }
    for s in &k.shortcuts {
        let keys = s.keys.trim();
        if keys.is_empty() || !keys.chars().all(|c| c.is_ascii_alphanumeric() || "+_-".contains(c)) {
            continue;
        }
        let cmd = match s.action.as_str() {
            "logout" => "exit".to_string(),
            "screen_off" => "output * power toggle".to_string(),
            "command" if !s.command.trim().is_empty() => format!("exec {}", s.command.trim().replace('\n', " ")),
            _ => continue,
        };
        // --inhibited: also while the browser holds the keyboard (full
        // screen with keyboard lock passes every other key to apps).
        out.push_str(&format!("bindsym --inhibited {keys} {cmd}\n"));
    }
    out
}

/// Write the snippet (at startup, so a kiosk starting later uses it).
pub fn write(k: &Kiosk) {
    if !managed() {
        return;
    }
    let path = conf_path();
    let tmp = path.with_extension("conf.tmp");
    if let Err(e) = std::fs::write(&tmp, sway_config(k)).and_then(|_| std::fs::rename(&tmp, &path)) {
        tracing::warn!("kiosk: can't write {}: {e}", path.display());
    }
}

/// Write the snippet and have the kiosk's sway reload its config.
pub fn apply(k: &Kiosk) -> Result<(), String> {
    if !managed() {
        return Err("this WebDE wasn't started by the login session: it doesn't manage the kiosk".into());
    }
    write(k);
    if !socket().exists() {
        return Ok(());
    }
    let r = ipc(RUN_COMMAND, "reload").map_err(|e| format!("kiosk: {e}"))?;
    match r.as_array().and_then(|a| a.first()) {
        Some(x) if x["success"] == false => Err(format!("sway: {}", x["error"].as_str().unwrap_or("reload failed"))),
        _ => Ok(()),
    }
}

/// How long a picture of the screen may take: some 100 ms for 2560×1440,
/// but a busy machine's big screen needs longer.
const SHOT_TIMEOUT: Duration = Duration::from_secs(5);
/// How often to look whether it's there.
const SHOT_POLL: Duration = Duration::from_millis(5);

/// What can go into the screenshot's command as it is: sway splits commands
/// at `;` and `,`, and the shell has its own characters.
fn plain(v: &str) -> bool {
    !v.is_empty() && v.chars().all(|c| c.is_ascii_alphanumeric() || "-_.:+@/".contains(c))
}

/// The command that has sway run grim on a screen: the picture appears in
/// `dir` as `shot.png` once it's whole, or else `failed` does (why is in
/// `error`).
fn shot_command(output: &str, dir: &str) -> Option<String> {
    (plain(output) && plain(dir)).then(|| {
        // -l 1: little compression. The picture only goes to the browser on
        // this machine, and it's waited for.
        format!("exec grim -l 1 -o '{output}' '{dir}/part' 2>'{dir}/error' && mv '{dir}/part' '{dir}/shot.png' || touch '{dir}/failed'")
    })
}

/// A picture (PNG) of the screen the kiosk's browser is on, as it looks now,
/// without the pointer. sway's own child takes it: that has the kiosk's
/// display, which WebDE (started before sway) doesn't.
pub fn screenshot() -> Result<Vec<u8>, String> {
    if !managed() {
        return Err("this WebDE wasn't started by the login session: it has no kiosk".into());
    }
    let outputs = ipc(GET_OUTPUTS, "").map_err(|e| format!("kiosk: {e}"))?;
    let outputs = outputs.as_array().cloned().unwrap_or_default();
    // The browser is the only window, so the focused screen is its own.
    let output = outputs.iter().find(|o| o["focused"] == true).or_else(|| outputs.iter().find(|o| o["active"] == true));
    let output = output.and_then(|o| o["name"].as_str()).ok_or("the kiosk has no screen that's on")?;
    let dir = runtime_dir().join(format!("webde-shot-{}", crate::login::access::random_hex(8)));
    std::fs::DirBuilder::new().mode(0o700).create(&dir).map_err(|e| format!("can't make {}: {e}", dir.display()))?;
    let taken = take_shot(output, &dir);
    let _ = std::fs::remove_dir_all(&dir);
    taken
}

fn take_shot(output: &str, dir: &Path) -> Result<Vec<u8>, String> {
    let command = dir.to_str().and_then(|d| shot_command(output, d)).ok_or("the kiosk's screen or runtime folder has an unusual name")?;
    ipc(RUN_COMMAND, &command).map_err(|e| format!("kiosk: {e}"))?;
    let start = Instant::now();
    while start.elapsed() < SHOT_TIMEOUT {
        if let Ok(png) = std::fs::read(dir.join("shot.png")) {
            return Ok(png);
        }
        if dir.join("failed").exists() {
            let why = std::fs::read_to_string(dir.join("error")).unwrap_or_default();
            return Err(format!("grim, which takes the kiosk's screenshots, failed: {}", why.trim()));
        }
        std::thread::sleep(SHOT_POLL);
    }
    Err("the kiosk took too long to take the screenshot".into())
}

/// The kiosk's screens and input devices, for the settings.
pub fn info() -> Value {
    if !managed() {
        return json!({"available": false});
    }
    let Ok(outputs) = ipc(GET_OUTPUTS, "") else { return json!({"available": false}) };
    let outputs: Vec<Value> = outputs.as_array().cloned().unwrap_or_default().iter().map(|o| {
        let mut modes: Vec<String> = o["modes"].as_array().cloned().unwrap_or_default().iter().filter_map(|m| {
            Some(format!("{}x{}@{:.3}Hz", m["width"].as_u64()?, m["height"].as_u64()?, m["refresh"].as_f64()? / 1000.0))
        }).collect();
        modes.dedup();
        let cur = &o["current_mode"];
        json!({
            "name": o["name"],
            "description": format!("{} {}", o["make"].as_str().unwrap_or(""), o["model"].as_str().unwrap_or("")).trim(),
            "active": o["active"],
            "scale": o["scale"],
            "adaptive_sync": o["adaptive_sync_status"] == "enabled",
            "current": cur["width"].as_u64().map(|w| format!("{}x{}@{:.3}Hz", w, cur["height"].as_u64().unwrap_or(0), cur["refresh"].as_f64().unwrap_or(0.0) / 1000.0)),
            "modes": modes,
        })
    }).collect();
    let inputs: Vec<Value> = ipc(GET_INPUTS, "").ok().and_then(|v| v.as_array().cloned()).unwrap_or_default().iter()
        .map(|i| json!({"name": i["name"], "type": i["type"]}))
        .collect();
    json!({"available": true, "outputs": outputs, "inputs": inputs})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn config_snippet() {
        let mut k = Kiosk::default();
        k.mouse.accel_profile = "flat".into();
        k.keyboard.layout = "us,bg".into();
        k.keyboard.options = "grp:alt_shift_toggle".into();
        k.outputs.push(crate::config::KioskOutput { name: "HDMI-A-1".into(), mode: "1920x1080@60Hz".into(), scale: 1.5, adaptive_sync: true, enabled: true });
        k.shortcuts.push(crate::config::KioskShortcut { keys: "Mod4+t".into(), action: "command".into(), command: "foot".into() });
        k.shortcuts.push(crate::config::KioskShortcut { keys: "bad key;exit".into(), action: "logout".into(), command: String::new() });
        let c = sway_config(&k);
        assert!(c.contains("input type:pointer {\n    accel_profile flat"));
        assert!(c.contains("xkb_layout us,bg"));
        assert!(c.contains("output HDMI-A-1 mode 1920x1080@60Hz scale 1.5 adaptive_sync on"));
        assert!(c.contains("bindsym --inhibited Ctrl+Alt+BackSpace exit"));
        assert!(c.contains("bindsym --inhibited Mod4+t exec foot"));
        assert!(!c.contains("bad key"));
    }

    #[test]
    fn screenshot_command() {
        let c = shot_command("DP-1", "/run/user/1000/webde-shot-x").unwrap();
        assert!(c.starts_with("exec grim -l 1 -o 'DP-1' '/run/user/1000/webde-shot-x/part'"));
        assert!(!c.contains([';', ',']), "sway would end the command there: {c}");
        assert!(shot_command("DP-1; exit", "/run").is_none());
        assert!(shot_command("DP-1", "/run/it's").is_none());
    }
}
