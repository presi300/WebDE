//! WebDE's one binary, in one of its roles: the front server (default),
//! a session's compositor (`--session-id`, started by the server), or a
//! command-line tool (login links, pairing, passwords, reports). This file
//! also holds the session's set-up and event loop; docs/ARCHITECTURE.md
//! says how the parts fit.

mod app_sessions;
mod audio;
mod opus;
mod dbus;
mod procs;
mod tls;
mod toplevel_drag;
mod toplevel_icon;
mod yuv;
mod tray;
mod media;
mod mixer;
mod kiosk;
mod layer;
mod polkit;
mod hostapps;
mod portal;
mod monitor;
mod cursors;
mod gamepad;
mod server;
mod sessions;
mod stream;
mod video;
mod config;
mod settings;
mod dnd;
mod ime;
mod extras;
mod timing;
mod icons;
mod pointer;
mod pen;
mod sandbox;
mod browser;
mod clipboard;
mod frame;
mod gpu;
mod protocols;
mod restart;
mod layout;
mod watchdog;
mod state;
mod web;
mod xwayland;
mod focus;
mod access;
mod trust;
mod password;
mod logging;

use std::time::{Duration, Instant};

use smithay::input::SeatState;
use smithay::input::keyboard::XkbConfig;
use smithay::output::{Mode, Output, PhysicalProperties, Scale, Subpixel};
use smithay::reexports::calloop::generic::Generic;
use smithay::reexports::calloop::timer::{TimeoutAction, Timer};
use smithay::reexports::calloop::{EventLoop, Interest, Mode as IoMode, PostAction, channel};
use smithay::reexports::wayland_server::Display;
use smithay::utils::Transform;
use smithay::wayland::compositor::CompositorState;
use smithay::wayland::cursor_shape::CursorShapeManagerState;
use smithay::wayland::output::OutputManagerState;
use smithay::wayland::selection::data_device::DataDeviceState;
use smithay::wayland::shell::xdg::XdgShellState;
use smithay::wayland::shell::xdg::decoration::XdgDecorationState;
use smithay::wayland::shm::ShmState;
use smithay::backend::renderer::ImportDma;
use smithay::wayland::dmabuf::{DmabufFeedbackBuilder, DmabufState};
use smithay::wayland::fractional_scale::FractionalScaleManagerState;
use smithay::wayland::selection::primary_selection::PrimarySelectionState;
use smithay::wayland::shell::kde::decoration::KdeDecorationState;
use smithay::wayland::socket::ListeningSocketSource;
use smithay::wayland::alpha_modifier::AlphaModifierState;
use smithay::wayland::single_pixel_buffer::SinglePixelBufferState;
use smithay::wayland::viewporter::ViewporterState;
use smithay::wayland::xdg_activation::XdgActivationState;
use smithay::reexports::wayland_protocols_misc::server_decoration::server::org_kde_kwin_server_decoration_manager::Mode as KdeDefaultMode;

use state::State;

/// How often the page gets link statistics.
const NET_STATS_EVERY: Duration = Duration::from_secs(1);
/// How often the apps running here are reported, for the other sessions'
/// "open in another session" (first right after start-up).
const APPS_REPORT_FIRST: Duration = Duration::from_secs(2);
const APPS_REPORT_EVERY: Duration = Duration::from_secs(3);

/// How often dirty windows are encoded and sent (upper bound ~60 fps).
const TICK: Duration = Duration::from_millis(16);

fn main() -> Result<(), Box<dyn std::error::Error>> {
    // Before anything starts, so nothing inherits it.
    password::take_from_env();
    let cli = config::Cli::parse_with_sources();
    if let Some(id) = &cli.session_id
        && !sessions::valid_id(id) {
        return Err(format!("invalid session id {id:?}").into());
    }
    // Said once logging is set up (the server's log, or the terminal):
    // (a warning?, text).
    let mut notes: Vec<(bool, String)> = Vec::new();
    if cli.session_id.is_none() {
        let path = cli.config_path();
        match settings::migrate(&path) {
            Ok(true) => notes.push((false, format!("{} now holds only the settings that differ from the defaults (the old file is {})", path.display(), settings::backup_path(&path).display()))),
            Ok(false) => {}
            Err(e) => notes.push((true, format!("can't update {}: {e}", path.display()))),
        }
    }
    // A session's settings come from the server that started it.
    let from_server = cli.session_id.as_ref().and_then(|_| std::env::var(sessions::CONFIG_ENV).ok());
    let config = match from_server {
        Some(text) => toml::from_str(&text)?,
        None => match settings::Layers::load(&cli).and_then(|l| {
            notes.extend(l.warnings.iter().map(|w| (true, w.clone())));
            l.config()
        }) {
            Ok(c) => c,
            Err(e) => {
                eprintln!("webde: {e}");
                std::process::exit(2);
            }
        },
    };
    let tool = cli.print_config || cli.login_link || cli.kiosk_token || cli.pair || cli.hash_password || cli.set_password || cli.report;
    if tool {
        for (_, n) in &notes {
            eprintln!("webde: {n}");
        }
    }
    if cli.print_config {
        print!("{}", toml::to_string_pretty(&config)?);
        return Ok(());
    }
    if cli.login_link || cli.kiosk_token {
        return login_link(&cli, &config);
    }
    if cli.pair {
        return pair(&cli);
    }
    if cli.hash_password {
        let p = password::prompt_new()?;
        println!("{}", password::hash(&p));
        return Ok(());
    }
    if cli.set_password {
        return set_password(&cli, &config);
    }
    if cli.report {
        logging::init("warn", logging::Role::Tool);
        let dir = cli.runtime_dir.clone().unwrap_or_else(sessions::default_dir);
        print!("{}", logging::report(&config, &dir, None));
        return Ok(());
    }
    match cli.session_id.clone() {
        Some(id) => {
            logging::init(&config.log_level, logging::Role::Session(&id));
            let r = run_session(cli, id, config);
            if let Err(e) = &r {
                tracing::error!("session stopped: {e}");
            }
            r
        }
        None => {
            logging::init(&config.log_level, logging::Role::Server);
            for (warning, n) in &notes {
                if *warning { tracing::warn!("{n}") } else { tracing::info!("{n}") }
            }
            let r = server::run(cli, config);
            if let Err(e) = &r {
                tracing::error!("server stopped: {e}");
            }
            r
        }
    }
}

/// `--login-link` and `--kiosk-token` (see access.rs).
fn login_link(cli: &config::Cli, config: &config::Config) -> Result<(), Box<dyn std::error::Error>> {
    use access::Kind;
    let dir = cli.runtime_dir.clone().unwrap_or_else(sessions::default_dir);
    sessions::ensure_dir(&dir)?;
    let kind = if cli.kiosk_token { Kind::Kiosk } else if cli.device.is_some() { Kind::Device } else { Kind::Local };
    if kind == Kind::Device {
        let config_dir = cli.config_path().parent().map(std::path::PathBuf::from).unwrap_or_default();
        if password::Password::open(&config_dir).status(config).source == password::Source::None {
            return Err("set a WebDE password first (webde --set-password): other devices are only paired once there is one".into());
        }
    }
    let token = access::new_link(&dir, cli.device.as_deref().unwrap_or(""), kind)?;
    if cli.kiosk_token {
        println!("{token}");
        return Ok(());
    }
    // The running server's address, if it left one (see server::run).
    let running: serde_json::Value = std::fs::read(dir.join("server.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    let port = running["port"]
        .as_u64()
        .map(|p| p as u16)
        .or_else(|| config.listen.rsplit_once(':').and_then(|(_, p)| p.parse::<u16>().ok()))
        .unwrap_or(8080);
    let tls = running["tls"].as_bool().unwrap_or(config.tls);
    let loopback_only = running["loopback"].as_bool().unwrap_or_else(|| {
        let host = config.listen.rsplit_once(':').map_or("", |(h, _)| h);
        host.starts_with("127.") || host == "localhost" || host == "[::1]"
    });
    let minutes = access::LINK_TTL.as_secs() / 60;
    if kind == Kind::Local {
        println!("http://127.0.0.1:{port}/login?t={token}");
        eprintln!("Open it in a browser on the server. It works once, for {minutes} minutes.");
    } else {
        let urls = server::link_urls(tls, port, None, &token);
        for u in &urls {
            println!("{u}");
        }
        eprintln!("Open one of these on the device (the first that it can reach). It works once, for {minutes} minutes.");
        if loopback_only {
            eprintln!("Note: WebDE only listens on the server itself, so other devices can't reach it (see --listen).");
        }
    }
    Ok(())
}

/// `--set-password` (see password.rs).
fn set_password(cli: &config::Cli, config: &config::Config) -> Result<(), Box<dyn std::error::Error>> {
    let config_dir = cli.config_path().parent().map(std::path::PathBuf::from).unwrap_or_default();
    let store = password::Password::open(&config_dir);
    if store.status(config).source == password::Source::Config {
        return Err("the password is set in the config (password_file, password_hash or WEBDE_PASSWORD): change it there".into());
    }
    let p = password::prompt_new()?;
    store.set(&p)?;
    eprintln!("Password set. Every paired device has to unlock with it (they stay paired).");
    Ok(())
}

/// `--pair` (see trust.rs).
fn pair(cli: &config::Cli) -> Result<(), Box<dyn std::error::Error>> {
    let dir = cli.runtime_dir.clone().unwrap_or_else(sessions::default_dir);
    sessions::ensure_dir(&dir)?;
    let config_dir = cli.config_path().parent().map(std::path::PathBuf::from).unwrap_or_default();
    let instance = trust::Trust::open(&config_dir, &dir).instance();
    let code = trust::new_code(&dir)?;
    println!("{code}");
    eprintln!("Pairing code for a login service (WebDE-auth): enter it there. It works once, for {} minutes.", trust::CODE_TTL.as_secs() / 60);
    eprintln!("This WebDE's id: {instance}");
    Ok(())
}

/// The compositor of one session.
fn run_session(cli: config::Cli, id: String, config: config::Config) -> Result<(), Box<dyn std::error::Error>> {
    // SAFETY: still single-threaded. Apps we launch shouldn't inherit it.
    let mobile = std::env::var(sessions::MOBILE_ENV).is_ok_and(|v| v == "1");
    unsafe {
        std::env::remove_var(sessions::CONFIG_ENV);
        std::env::remove_var(sessions::MOBILE_ENV);
    }
    logging::spawn_watcher(vec![logging::session_log(&id)], Some(logging::apps_log(&id)));
    portal::set_config_file(cli.config_path());
    let dir = cli.runtime_dir.clone().unwrap_or_else(sessions::default_dir);
    sessions::ensure_dir(&dir)?;
    let sock = sessions::sock_path(&dir, &id);
    let _ = std::fs::remove_file(&sock);
    let listener = std::os::unix::net::UnixListener::bind(&sock)?;
    let own = sessions::Own { dir, id: id.clone() };
    tracing::info!("session {id} starting");
    frame::CHECK_DAMAGE.store(config.session.check_damage, std::sync::atomic::Ordering::Relaxed);

    let mut event_loop: EventLoop<State> = EventLoop::try_new()?;
    let display: Display<State> = Display::new()?;
    let dh = display.handle();

    // Globals.
    let compositor_state = CompositorState::new::<State>(&dh);
    let xdg_shell_state = XdgShellState::new::<State>(&dh);
    let layer_shell_state = smithay::wayland::shell::wlr_layer::WlrLayerShellState::new::<State>(&dh);
    let shm_state = ShmState::new::<State>(&dh, vec![]);
    let output_manager_state = OutputManagerState::new_with_xdg_output::<State>(&dh);
    let data_device_state = DataDeviceState::new::<State>(&dh);
    ime::init(&dh);
    toplevel_icon::init(&dh);
    toplevel_drag::init(&dh);
    sandbox::init(&dh);
    let xdg_foreign_state = smithay::wayland::xdg_foreign::XdgForeignState::new::<State>(&dh);
    let decoration_state = XdgDecorationState::new::<State>(&dh);
    let cursor_shape_state = CursorShapeManagerState::new::<State>(&dh);
    let kde_decoration_state = KdeDecorationState::new::<State>(&dh, KdeDefaultMode::Server);
    let primary_selection_state = PrimarySelectionState::new::<State>(&dh);
    let activation_state = XdgActivationState::new::<State>(&dh);
    let ext_data_control_state =
        smithay::wayland::selection::ext_data_control::DataControlState::new::<State, _>(&dh, Some(&primary_selection_state), sandbox::outside);
    let wlr_data_control_state =
        smithay::wayland::selection::wlr_data_control::DataControlState::new::<State, _>(&dh, Some(&primary_selection_state), sandbox::outside);
    let viewporter_state = ViewporterState::new::<State>(&dh);
    let single_pixel_state = SinglePixelBufferState::new::<State>(&dh);
    let alpha_modifier_state = AlphaModifierState::new::<State>(&dh);
    let fractional_scale_state = FractionalScaleManagerState::new::<State>(&dh);

    // GPU client buffers, if the host has a usable render node.
    let mut gpu = gpu::Gpu::new(&config.session);
    let mut dmabuf_state = DmabufState::new();
    let dmabuf_global = gpu.as_mut().and_then(|g| {
        let formats = g.renderer.dmabuf_formats();
        let feedback = DmabufFeedbackBuilder::new(g.node.dev_id(), formats).build().ok()?;
        Some(dmabuf_state.create_global_with_default_feedback::<State>(&dh, &feedback))
    });
    if dmabuf_global.is_some() {
        yuv::init(&dh);
    }
    // Explicit sync (linux-drm-syncobj-v1): clients say when a buffer is
    // ready (acquire point) and learn when we're done with it (release
    // point), instead of the driver's implicit fences. NVIDIA's driver
    // relies on it.
    let syncobj_state = gpu.as_ref().and_then(|g| {
        if smithay::wayland::drm_syncobj::supports_syncobj_eventfd(&g.drm) {
            Some(smithay::wayland::drm_syncobj::DrmSyncobjState::new::<State>(&dh, g.drm.clone()))
        } else {
            tracing::info!("explicit sync unavailable (the kernel lacks syncobj eventfd)");
            None
        }
    });
    app_sessions::init(&dh, &event_loop.handle());
    let mut seat_state = SeatState::new();
    let mut seat = seat_state.new_wl_seat(&dh, "webde");
    if let Err(e) = seat.add_keyboard(config.keyboard.xkb(), 400, 30) {
        tracing::warn!("keyboard settings {:?} don't work ({e:?}); using the default layout", config.keyboard);
        seat.add_keyboard(XkbConfig::default(), 400, 30)?;
    }
    seat.add_pointer();
    seat.add_touch();

    // One virtual output; its size follows the browser viewport.
    let output = Output::new(
        "WEB-1".into(),
        PhysicalProperties { size: (0, 0).into(), subpixel: Subpixel::Unknown, make: "WebDE".into(), model: "Browser".into()},
    );
    output.create_global::<State>(&dh);
    let mode = Mode { size: (1280, 800).into(), refresh: 60_000 };
    output.change_current_state(Some(mode), Some(Transform::Normal), Some(Scale::Integer(1)), Some((0, 0).into()));
    output.set_preferred(mode);
    let desk_output = Output::new("WEB-1-desktop".into(), output.physical_properties());
    desk_output.change_current_state(Some(mode), Some(Transform::Normal), Some(Scale::Integer(1)), Some((0, 0).into()));

    // Wayland socket for clients.
    let socket = ListeningSocketSource::new_auto()?;
    let socket_name = socket.socket_name().to_string_lossy().into_owned();
    let handle = event_loop.handle();
    handle.insert_source(socket, |stream, _, state| {
        if let Err(e) = state.dh.insert_client(stream, state::new_client_data()) {
            tracing::warn!("failed to add client: {e}");
        }
    })?;
    handle.insert_source(Generic::new(display, Interest::READ, IoMode::Level), |_, display, state| {
        // Safety: the display is never dropped while the loop runs.
        unsafe { display.get_mut().dispatch_clients(state)? };
        Ok(PostAction::Continue)
    })?;

    // Browser link.
    let (web_tx, web_rx) = channel::channel();
    web::spawn(listener, web_tx);
    handle.insert_source(web_rx, |ev, _, state| {
        if let channel::Event::Msg(ev) = ev {
            browser::handle(state, ev);
        }
    })?;

    // Exit cleanly on SIGINT/SIGTERM/SIGHUP, so the audio devices (and
    // Xwayland) are cleaned up.
    let stop = event_loop.get_signal();
    handle.insert_source(Generic::new(shutdown_signals()?, Interest::READ, IoMode::Level), move |_, _, _| {
        tracing::info!("shutting down");
        stop.stop();
        Ok(PostAction::Remove)
    })?;

    // Encoder threads finishing jobs.
    let (enc_done, enc_done_rx) = channel::channel::<stream::Done>();
    handle.insert_source(enc_done_rx, |ev, _, state| {
        if let channel::Event::Msg(d) = ev {
            browser::frame_encoded(state, d);
        }
    })?;
    video::init_logging();

    // Link statistics for the page (settings / status display).
    handle.insert_source(Timer::from_duration(NET_STATS_EVERY), |_, _, state| {
        if state.web.is_some() {
            let mut stats = state.net.stats();
            stats["t"] = "net".into();
            state.send_json(stats);
        }
        TimeoutAction::ToDuration(NET_STATS_EVERY)
    })?;

    // Which apps run here, for the other sessions' pages ("open in
    // another session").
    let mut reported = serde_json::Value::Null;
    handle.insert_source(Timer::from_duration(APPS_REPORT_FIRST), move |_, _, state| {
        let apps = procs::running_report(state);
        if apps != reported {
            state.session.report_apps(&apps);
            reported = apps;
        }
        TimeoutAction::ToDuration(APPS_REPORT_EVERY)
    })?;

    // Frame pump.
    handle.insert_source(Timer::from_duration(TICK), |_, _, state| {
        browser::pump_frames(state);
        TimeoutAction::ToDuration(TICK)
    })?;

    tracing::info!("wayland socket: {socket_name}  (run apps with WAYLAND_DISPLAY={socket_name})");

    let mut state = State {
        dh: dh.clone(),
        loop_handle: event_loop.handle(),
        pump_queued: false,
        pump_at: None,
        start: Instant::now(),
        socket_name,
        compositor_state,
        xdg_shell_state,
        layer_shell_state,
        work_area_sent: None,
        shm_state,
        seat_state,
        data_device_state,
        primary_selection_state,
        ext_data_control_state,
        wlr_data_control_state,
        dmabuf_state,
        syncobj_state,
        kde_decoration_state,
        activation_state,
        xdg_foreign_state,
        toplevel_drags: Vec::new(),
        app_sessions: Vec::new(),
        shell_click: None,
        globals: (
            output_manager_state,
            decoration_state,
            cursor_shape_state,
            viewporter_state,
            single_pixel_state,
            alpha_modifier_state,
            fractional_scale_state,
            dmabuf_global,
        ),
        gpu,
        seat,
        output,
        desk_output,
        scale: 1.0,
        cursor: smithay::input::pointer::CursorImageStatus::default_named(),
        dnd_icon: None,
        ime: Default::default(),
        browser_drop: None,
        windows: Vec::new(),
        next_id: 1,
        focused: None,
        xwm: None,
        xdisplay: None,
        xwayland_source: None,
        xwayland_restarts: Default::default(),
        x11_windows: Vec::new(),
        xwayland_shell_state: smithay::wayland::xwayland_shell::XWaylandShellState::new::<State>(&dh),
        web: None,
        audio: None,
        audio_lost: None,
        audio_restarts: Default::default(),
        launched: Default::default(),
        restore: None,
        audio_wanted: false,
        audio_opus: false,
        notifications: Vec::new(),
        desks: None,
        visible: true,
        bus: None,
        portal_events: None,
        bus_restarts: Default::default(),
        tray: None,
        media: None,
        mixer: None,
        to_page: None,
        portal: None,
        portal_env: Vec::new(),
        cursor_env: Vec::new(),
        pads: Default::default(),
        mobile,
        extras: extras::Extras::new(&dh, event_loop.handle()),
        timing: timing::Timing::new(&dh),
        pointer: Default::default(),
        pen: Default::default(),
        x11_grab: None,
        net: stream::Net::new(config.stream.clone()),
        enc_done,
        config,
        session: own,
    };
    watchdog::start(&state.session.dir, &state.session.id);
    state.report_session();
    // The session's own portal setup (XDG_CURRENT_DESKTOP=WebDE…), for its
    // bus and apps.
    state.portal_env = portal::setup(&state.session.dir, &state.session.id);
    // Messages for the page from other threads.
    let (tx, rx) = channel::channel::<serde_json::Value>();
    state.loop_handle.insert_source(rx, |ev, _, state| {
        if let channel::Event::Msg(m) = ev {
            let m = browser::keep_notification(state, m);
            state.send_json(m);
        }
    })?;
    state.to_page = Some(tx.clone());
    let (lost_tx, lost_rx) = channel::channel::<()>();
    state.loop_handle.insert_source(lost_rx, |ev, _, state| {
        if let channel::Event::Msg(()) = ev {
            restart::audio_lost(state);
        }
    })?;
    state.audio_lost = Some(lost_tx);
    // Before the bus: services it starts get the session's sound devices.
    if state.config.session.audio {
        start_audio(&mut state);
    }
    let (ptx, prx) = channel::channel::<portal::Event>();
    state.loop_handle.insert_source(prx, |ev, _, state| {
        if let channel::Event::Msg(portal::Event::Inhibit(on)) = ev {
            state.set_portal_inhibit(on);
        }
    })?;
    state.portal_events = Some(ptx);
    if state.config.session.dbus {
        start_bus(&mut state);
    }
    restart::watch(&state.loop_handle)?;
    // Build the .desktop index off the main thread.
    std::thread::spawn(icons::warm);

    // X11 apps. Startup is asynchronous; apps launched before it's ready
    // just don't get a DISPLAY.
    if state.config.session.xwayland {
        xwayland::start(&mut state);
    }

    // The saved apps, if this session is being restored; then the
    // autostart apps not among them.
    let restored = layout::start(&mut state);
    for cmd in state.config.apps.clone() {
        if !restored.contains(&cmd) {
            browser::spawn_app(&state, &cmd);
        }
    }

    event_loop.run(None, &mut state, |state| {
        watchdog::tick();
        let _ = state.dh.flush_clients();
    })?;
    state.save_app_sessions();
    layout::on_exit(&state);
    drop(state); // unloads the audio devices
    Ok(())
}

/// The session's sound devices (a sink apps play into, a microphone), the
/// mixer following them, and sound captured from the sink going to the
/// browser. False if there's no sound server (or no pactl). Run again if
/// the devices go away (restart.rs).
pub fn start_audio(state: &mut State) -> bool {
    let Some((audio, sound_rx)) = audio::Audio::new(&state.socket_name) else { return false };
    let inserted = state.loop_handle.insert_source(sound_rx, |ev, _, state| {
        if let channel::Event::Msg(msg) = ev {
            browser::send_audio(state, msg);
        }
    });
    if let Err(e) = inserted {
        tracing::warn!("audio: can't receive captured sound: {e}");
        return false;
    }
    if let (Some(tx), Some(lost)) = (state.to_page.clone(), state.audio_lost.clone()) {
        state.mixer = Some(mixer::Mixer::start(audio.sink.clone(), audio.mic_source.clone(), tx, lost));
    }
    state.audio = Some(audio);
    browser::sound_format(state);
    true
}

/// The session's private D-Bus bus, and what WebDE runs on it: names
/// forwarded to the host's bus, the portal backend, media players, the tray
/// and notifications. The tray needs the private bus: on the host's, the
/// host desktop is the tray (and would get our apps' icons anyway). Run
/// again if the bus dies (restart.rs).
pub fn start_bus(state: &mut State) {
    let env = browser::app_env(state);
    let (forward, block) = dbus::plan(&state.config.session.dbus_forward);
    state.bus = dbus::Bus::start(&state.session.dir, &state.session.id, &env, browser::ENV_REMOVE, &block);
    let (Some(bus), Some(tx), Some(ptx)) = (&state.bus, state.to_page.clone(), state.portal_events.clone()) else { return };
    dbus::forward(&bus.address, &forward);
    state.portal = portal::Portal::start(&bus.address, tx.clone(), ptx);
    state.media = media::Media::start(&bus.address, tx.clone());
    state.tray = tray::Tray::start(&bus.address, tx);
}

/// A pipe that becomes readable when SIGINT, SIGTERM or SIGHUP arrives.
///
/// (A plain handler rather than a blocked signal mask with signalfd: the
/// mask would be inherited by every app we launch.)
fn shutdown_signals() -> std::io::Result<std::os::fd::OwnedFd> {
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
    use std::sync::atomic::{AtomicI32, Ordering};
    static WRITE_FD: AtomicI32 = AtomicI32::new(-1);
    extern "C" fn on_signal(_: libc::c_int) {
        let fd = WRITE_FD.load(Ordering::Relaxed);
        // SAFETY: write(2) is async-signal-safe.
        unsafe { libc::write(fd, b"x".as_ptr().cast(), 1) };
    }
    let mut fds = [0; 2];
    // SAFETY: plain syscalls on fds we own.
    unsafe {
        if libc::pipe2(fds.as_mut_ptr(), libc::O_CLOEXEC | libc::O_NONBLOCK) != 0 {
            return Err(std::io::Error::last_os_error());
        }
        let (read, write) = (OwnedFd::from_raw_fd(fds[0]), OwnedFd::from_raw_fd(fds[1]));
        WRITE_FD.store(write.as_raw_fd(), Ordering::Relaxed);
        std::mem::forget(write); // must outlive any signal
        for sig in [libc::SIGINT, libc::SIGTERM, libc::SIGHUP] {
            libc::signal(sig, on_signal as *const () as libc::sighandler_t);
        }
        Ok(read)
    }
}
