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
/// Xwayland runs. The rest is launch identity meant for us, not for our
/// apps: started from VS Code, CHROME_DESKTOP=code.desktop made Chromium
/// call itself VS Code (and get its icon); GIO/startup ids would point at
/// the wrong launcher.
pub const ENV_REMOVE: &[&str] = &[
    "DISPLAY", "CHROME_DESKTOP", "GIO_LAUNCHED_DESKTOP_FILE", "GIO_LAUNCHED_DESKTOP_FILE_PID",
    "DESKTOP_STARTUP_ID", "XDG_ACTIVATION_TOKEN", "BAMF_DESKTOP_FILE_HINT", "DBUS_SESSION_BUS_PID",
];

pub fn spawn_app(state: &State, cmd: &str) {
    tracing::info!("spawning {cmd:?}");
    let mut command = std::process::Command::new("sh");
    command.arg("-c").arg(cmd);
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
