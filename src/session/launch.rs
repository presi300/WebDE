//! Starting apps in a session, and the environment they get.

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
pub const ENV_REMOVE: &[&str] = &[
    "DISPLAY", "PIPEWIRE_NODE", "CHROME_DESKTOP", "GIO_LAUNCHED_DESKTOP_FILE", "GIO_LAUNCHED_DESKTOP_FILE_PID",
    "DESKTOP_STARTUP_ID", "XDG_ACTIVATION_TOKEN", "BAMF_DESKTOP_FILE_HINT", "DBUS_SESSION_BUS_PID",
];

/// Browsers built on Chromium, by their program or Flatpak id.
const CHROMIUMS: &[&str] = &[
    "chromium", "chromium-browser", "google-chrome", "google-chrome-stable", "google-chrome-beta", "google-chrome-unstable", "chrome",
    "brave", "brave-browser", "vivaldi", "vivaldi-stable", "microsoft-edge", "microsoft-edge-stable", "opera", "ungoogled-chromium", "helium",
    "org.chromium.Chromium", "com.google.Chrome", "com.brave.Browser", "com.vivaldi.Vivaldi", "com.microsoft.Edge", "com.opera.Opera",
    "io.github.ungoogled_software.ungoogled_chromium",
];

/// Chromium finds PipeWire's cameras, and so the session's, only when told
/// to (as of version 158). Firefox has a setting for it, on by itself where
/// the distribution chose so.
fn with_camera(cmd: &str, nixos_wayland: bool) -> String {
    const FEATURE: &str = "WebRtcPipeWireCamera";
    const SWITCH: &str = "--enable-features=";
    // Where a program's name ends, if it's a browser's. `first`: the next
    // word is a program (not one of its arguments, as in `man chromium`).
    let (mut start, mut first, mut flatpak) = (0, true, false);
    let browser = cmd.split_inclusive(char::is_whitespace).find_map(|part| {
        let word = part.trim_end();
        let end = start + word.len();
        start += part.len();
        let name = word.trim_matches(['"', '\'']).rsplit('/').next().unwrap_or_default();
        if first && CHROMIUMS.contains(&name) {
            return Some(end);
        }
        flatpak = (flatpak && first) || (first && name == "flatpak");
        first = matches!(word, "&&" | "||" | ";" | "") && (first || !word.is_empty())
            || first && (flatpak && (name == "flatpak" || word == "run" || word.starts_with('-')) || matches!(name, "env" | "exec") || (word.contains('=') && !word.starts_with('-')));
        None
    });
    let Some(end) = browser.filter(|_| !cmd.contains(FEATURE)) else { return cmd.into() };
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

pub fn spawn_app(state: &State, cmd: &str) {
    tracing::info!("spawning {cmd:?}");
    let mut command = std::process::Command::new("sh");
    let nixos_wayland = std::env::var_os("NIXOS_OZONE_WL").is_some_and(|v| !v.is_empty());
    command.arg("-c").arg(if state.config.session.camera { with_camera(cmd, nixos_wayland) } else { cmd.into() });
    for var in ENV_REMOVE {
        command.env_remove(var);
    }
    command.envs(app_env(state));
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
            state.error_to_page(format!("Couldn't start {cmd}: {e}"));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::with_camera;

    #[test]
    fn chromium_browsers_look_for_the_camera() {
        let f = |c: &str| with_camera(c, false);
        assert_eq!(f("chromium"), "chromium --enable-features=WebRtcPipeWireCamera");
        assert_eq!(f("/opt/google/chrome/chrome --new-window https://a.b"), "/opt/google/chrome/chrome --enable-features=WebRtcPipeWireCamera --new-window https://a.b");
        assert_eq!(f("flatpak run --branch=stable com.google.Chrome @@u @@"), "flatpak run --branch=stable com.google.Chrome --enable-features=WebRtcPipeWireCamera @@u @@");
        assert_eq!(f("chromium --enable-features=A,B x"), "chromium --enable-features=WebRtcPipeWireCamera,A,B x");
        assert_eq!(f("chromium --enable-features='A B'"), "chromium --enable-features='WebRtcPipeWireCamera,A B'");
        assert_eq!(f("mkdir -p \"$HOME/x\" && A=b chromium --user-data-dir=x"), "mkdir -p \"$HOME/x\" && A=b chromium --enable-features=WebRtcPipeWireCamera --user-data-dir=x");
        assert_eq!(with_camera("brave", true), "brave --enable-features=WebRtcPipeWireCamera,WaylandWindowDecorations");
        for other in ["firefox", "foot -e man chromium", "man chromium", "flatpak install com.google.Chrome", "chromium --enable-features=WebRtcPipeWireCamera", "", "  "] {
            assert_eq!(f(other), other);
        }
    }
}
