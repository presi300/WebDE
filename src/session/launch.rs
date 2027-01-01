//! Starting apps in a session, and the environment they get.

use std::io::Read;
use std::path::{Path, PathBuf};

use serde_json::json;

use crate::session::state::State;

/// The environment apps get: this session's displays, audio devices and
/// bus, and none of the host desktop's launch identity.
pub fn app_env(state: &State) -> Vec<(String, String)> {
    let mut env: Vec<(String, String)> = vec![
        ("WAYLAND_DISPLAY".into(), state.socket_name.clone()),
        ("XDG_SESSION_TYPE".into(), "wayland".into()),
        ("GDK_BACKEND".into(), "wayland".into()),
        ("QT_QPA_PLATFORM".into(), "wayland".into()),
    ];
    if let Some(a) = &state.audio {
        env.extend(a.env().iter().map(|(k, v)| (k.to_string(), v.to_string())));
    }
    // X11 apps go to our Xwayland (never the host's real X display).
    if let Some(n) = state.xdisplay {
        env.push(("DISPLAY".into(), format!(":{n}")));
        // Qt 5 would make 1.5× 2×.
        if state.config.session.sharp_x11 {
            env.push(("QT_SCALE_FACTOR_ROUNDING_POLICY".into(), "PassThrough".into()));
        }
    }
    if let Some(bus) = &state.bus {
        env.push(("DBUS_SESSION_BUS_ADDRESS".into(), bus.address.clone()));
    }
    // Toolkits with phone layouts: Qt Quick Controls and Kirigami (KDE)
    // switch to them. GTK 4 / libadwaita apps adapt to the narrow window
    // by themselves.
    env.extend(state.portal_env.iter().cloned());
    env.extend(state.cursor_env.iter().cloned());
    if state.mobile {
        env.push(("QT_QUICK_CONTROLS_MOBILE".into(), "1".into()));
        env.push(("PLASMA_PLATFORM".into(), "phone:handset".into()));
    }
    env
}

/// Variables removed from apps' environment. DISPLAY is set again when
/// Xwayland runs. PIPEWIRE_NODE would send their video to a sound device
/// (see sound/audio.rs; an outer WebDE of before may have set it). The rest is launch identity meant for us, not for our
/// apps: started from VS Code, CHROME_DESKTOP=code.desktop made Chromium
/// call itself VS Code (and get its icon); GIO/startup ids would point at
/// the wrong launcher.
const ENV_REMOVE: &[&str] = &[
    "DISPLAY", "PIPEWIRE_NODE", "CHROME_DESKTOP", "GIO_LAUNCHED_DESKTOP_FILE", "GIO_LAUNCHED_DESKTOP_FILE_PID",
    "DESKTOP_STARTUP_ID", "XDG_ACTIVATION_TOKEN", "BAMF_DESKTOP_FILE_HINT", "DBUS_SESSION_BUS_PID",
];

/// All that's removed: those above, and what points at drivers of WebDE's own.
pub fn env_remove() -> Vec<&'static str> {
    ENV_REMOVE.iter().copied().chain(crate::drivers::not_for_apps()).collect()
}

/// Browsers built on Chromium, by their program or Flatpak id.
const CHROMIUMS: &[&str] = &[
    "chromium", "chromium-browser", "google-chrome", "google-chrome-stable", "google-chrome-beta", "google-chrome-unstable", "chrome",
    "brave", "brave-browser", "vivaldi", "vivaldi-stable", "microsoft-edge", "microsoft-edge-stable", "opera", "ungoogled-chromium", "helium",
    "org.chromium.Chromium", "com.google.Chrome", "com.brave.Browser", "com.vivaldi.Vivaldi", "com.microsoft.Edge", "com.opera.Opera",
    "io.github.ungoogled_software.ungoogled_chromium",
];

/// Whether an app is built on Electron (Discord, Element, Fluxer…), told by
/// the file that holds an Electron app's code. `word` is its Flatpak id, or
/// its program as in a command.
fn is_electron(word: &str, flatpak: bool) -> bool {
    const CODE: &str = "resources/app.asar";
    if flatpak {
        let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default();
        let data = std::env::var_os("XDG_DATA_HOME").map_or_else(|| home.join(".local/share"), PathBuf::from);
        let user = std::env::var_os("FLATPAK_USER_DIR").map_or_else(|| data.join("flatpak"), PathBuf::from);
        // (An id is one name, never a path.)
        return !word.is_empty() && !word.contains('/') && [user, "/var/lib/flatpak".into()].iter().any(|d| flatpak_is_electron(&d.join("app").join(word)));
    }
    let program = if word.contains('/') {
        Some(PathBuf::from(word))
    } else {
        std::env::var_os("PATH").and_then(|p| std::env::split_paths(&p).map(|d| d.join(word)).find(|f| f.is_file()))
    };
    let Some(program) = program.and_then(|p| p.canonicalize().ok()).filter(|p| p.is_file()) else { return false };
    if program.parent().is_some_and(|d| d.join(CODE).exists()) {
        return true;
    }
    // A script that starts Electron with the app's code (NixOS, Arch).
    let mut text = Vec::new();
    let read = std::fs::File::open(&program).and_then(|f| f.take(32 * 1024).read_to_end(&mut text));
    read.is_ok() && text.starts_with(b"#!") && String::from_utf8_lossy(&text).contains("app.asar")
}

/// The same for an installed Flatpak: its code is in a folder of its files,
/// or one further down (`files/lib/app/resources`).
fn flatpak_is_electron(app: &Path) -> bool {
    let folders = |d: &Path| std::fs::read_dir(d).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect::<Vec<_>>();
    let has = |d: &PathBuf| d.join("resources/app.asar").exists();
    let top = folders(&app.join("current/active/files"));
    top.iter().any(has) || top.iter().any(|d| folders(d).iter().any(has))
}

/// Chromium, and so Electron, finds PipeWire's cameras, and so the
/// session's, only when told to (as of version 158). Firefox has a setting
/// for it, on by itself where the distribution chose so.
fn with_camera(cmd: &str, nixos_wayland: bool, electron: impl Fn(&str, bool) -> bool) -> String {
    const FEATURE: &str = "WebRtcPipeWireCamera";
    const SWITCH: &str = "--enable-features=";
    // Where a program's name ends, if it's built on Chromium. `first`: the next
    // word is a program (not one of its arguments, as in `man chromium`).
    let (mut start, mut first, mut flatpak) = (0, true, false);
    let program = cmd.split_inclusive(char::is_whitespace).find_map(|part| {
        let word = part.trim_end();
        let end = start + word.len();
        start += part.len();
        let path = word.trim_matches(['"', '\'']);
        let name = path.rsplit('/').next().unwrap_or_default();
        if first && !name.is_empty() && (CHROMIUMS.contains(&name) || electron(path, flatpak)) {
            return Some(end);
        }
        flatpak = (flatpak && first) || (first && name == "flatpak");
        first = matches!(word, "&&" | "||" | ";" | "") && (first || !word.is_empty())
            || first && (flatpak && (name == "flatpak" || word == "run" || word.starts_with('-')) || matches!(name, "env" | "exec") || (word.contains('=') && !word.starts_with('-')));
        None
    });
    let Some(end) = program.filter(|_| !cmd.contains(FEATURE)) else { return cmd.into() };
    // Only the last such switch counts.
    if let Some(i) = cmd.rfind(SWITCH).filter(|i| *i > end) {
        let at = i + SWITCH.len();
        let quote = cmd[at..].chars().next().filter(|c| matches!(c, '"' | '\'')).map_or(0, char::len_utf8);
        return format!("{}{FEATURE},{}", &cmd[..at + quote], &cmd[at + quote..]);
    }
    // NixOS's wrapper gives one of its own, which ours would replace.
    let more = if nixos_wayland { ",WaylandWindowDecorations" } else { "" };
    format!("{} {SWITCH}{FEATURE}{more}{}", &cmd[..end], &cmd[end..])
}

/// Where apps start, as in any desktop: the home folder. (WebDE itself may be
/// anywhere: a system service is in `/`.)
pub fn start_folder() -> PathBuf {
    std::env::var_os("HOME").map(PathBuf::from).filter(|h| h.is_dir()).unwrap_or_else(|| "/".into())
}

/// Start an app. `token`: for bringing its window to the front, if the user asked for it (a copy
/// that's running already gets it from the new one).
pub fn spawn_app(state: &State, cmd: &str, token: Option<String>) {
    tracing::info!("spawning {cmd:?}");
    let mut command = std::process::Command::new("sh");
    let nixos_wayland = std::env::var_os("NIXOS_OZONE_WL").is_some_and(|v| !v.is_empty());
    command.arg("-c").arg(if state.config.session.camera { with_camera(cmd, nixos_wayland, is_electron) } else { cmd.into() });
    command.current_dir(start_folder());
    for var in env_remove() {
        command.env_remove(var);
    }
    command.envs(app_env(state));
    if let Some(token) = token {
        // (The second is the older name, which GTK 3 goes by.)
        command.env("XDG_ACTIVATION_TOKEN", &token).env("DESKTOP_STARTUP_ID", token);
    }
    // Their output goes to the session's apps log, apart from WebDE's own.
    match crate::logging::open_append(&crate::logging::apps_log(&state.session.id)).and_then(|f| Ok((f.try_clone()?, f))) {
        Ok((out, err)) => {
            command.stdin(std::process::Stdio::null()).stdout(out).stderr(err);
        }
        Err(e) => tracing::warn!("can't open the apps log: {e}"),
    }
    let child = command.spawn();
    match child {
        Ok(mut c) => {
            let mut launched = state.launched.borrow_mut();
            // SAFETY: signal 0 only checks that the process exists.
            launched.retain(|&pid, _| unsafe { libc::kill(pid, 0) } == 0);
            launched.insert(c.id() as i32, cmd.to_string());
            drop(launched);
            // Exited at once: it may have handed over to a copy running
            // elsewhere (single-instance apps). The page checks.
            let (tx, cmd, at) = (state.to_page.clone(), cmd.to_string(), std::time::Instant::now());
            std::thread::spawn(move || {
                let status = c.wait();
                let secs = at.elapsed().as_secs_f64();
                if let Some(tx) = tx.filter(|_| secs < 15.0) {
                    let code = status.ok().and_then(|s| s.code());
                    let _ = tx.send(json!({"t": "spawn_exit", "cmd": cmd, "code": code, "secs": secs}));
                }
            });
        }
        Err(e) => {
            tracing::warn!("can't start {cmd:?}: {e}");
            state.error_to_page(format!("Couldn’t start “{cmd}”: {e}"));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{flatpak_is_electron, is_electron, with_camera};

    #[test]
    fn chromium_browsers_look_for_the_camera() {
        let f = |c: &str| with_camera(c, false, |_, _| false);
        assert_eq!(f("chromium"), "chromium --enable-features=WebRtcPipeWireCamera");
        assert_eq!(f("/opt/google/chrome/chrome --new-window https://a.b"), "/opt/google/chrome/chrome --enable-features=WebRtcPipeWireCamera --new-window https://a.b");
        assert_eq!(f("flatpak run --branch=stable com.google.Chrome @@u @@"), "flatpak run --branch=stable com.google.Chrome --enable-features=WebRtcPipeWireCamera @@u @@");
        assert_eq!(f("chromium --enable-features=A,B x"), "chromium --enable-features=WebRtcPipeWireCamera,A,B x");
        assert_eq!(f("chromium --enable-features='A B'"), "chromium --enable-features='WebRtcPipeWireCamera,A B'");
        assert_eq!(f("mkdir -p \"$HOME/x\" && A=b chromium --user-data-dir=x"), "mkdir -p \"$HOME/x\" && A=b chromium --enable-features=WebRtcPipeWireCamera --user-data-dir=x");
        assert_eq!(with_camera("brave", true, |_, _| false), "brave --enable-features=WebRtcPipeWireCamera,WaylandWindowDecorations");
        for other in ["firefox", "foot -e man chromium", "man chromium", "flatpak install com.google.Chrome", "chromium --enable-features=WebRtcPipeWireCamera", "", "  "] {
            assert_eq!(f(other), other);
        }
    }

    #[test]
    fn so_do_electron_apps() {
        let f = |c: &str| with_camera(c, false, |word, flatpak| if flatpak { word == "app.fluxer.Fluxer" } else { word == "/opt/Slack/slack" });
        assert_eq!(
            f("flatpak run --branch=stable --arch=x86_64 --command=app.fluxer.Fluxer --file-forwarding app.fluxer.Fluxer @@u @@"),
            "flatpak run --branch=stable --arch=x86_64 --command=app.fluxer.Fluxer --file-forwarding app.fluxer.Fluxer --enable-features=WebRtcPipeWireCamera @@u @@"
        );
        assert_eq!(f("/opt/Slack/slack -u"), "/opt/Slack/slack --enable-features=WebRtcPipeWireCamera -u");
        for other in ["app.fluxer.Fluxer", "flatpak run org.gnome.Maps", "ls /opt/Slack/slack"] {
            assert_eq!(f(other), other);
        }
    }

    #[test]
    fn electron_apps_are_told_by_their_code() {
        let dir = std::env::temp_dir().join(format!("webde-electron-{}", std::process::id()));
        let put = |path: &str, text: &str| {
            let file = dir.join(path);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(&file, text).unwrap();
            file.to_str().unwrap().to_string()
        };
        put("one/current/active/files/fluxer/resources/app.asar", "");
        put("two/current/active/files/lib/app/resources/app.asar", "");
        put("other/current/active/files/bin/app", "");
        assert!(flatpak_is_electron(&dir.join("one")) && flatpak_is_electron(&dir.join("two")));
        assert!(!flatpak_is_electron(&dir.join("other")) && !flatpak_is_electron(&dir.join("none")));
        put("slack/resources/app.asar", "");
        assert!(is_electron(&put("slack/slack", "\x7fELF"), false));
        assert!(is_electron(&put("bin/vesktop", "#!/bin/sh\nexec electron /lib/vesktop/app.asar \"$@\"\n"), false));
        assert!(!is_electron(&put("bin/plain", "#!/bin/sh\nexec foot\n"), false));
        assert!(!is_electron("/nonexistent/program", false) && !is_electron("", true) && !is_electron("../x", true));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
