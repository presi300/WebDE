//! WebDE's one binary, in one of its roles: the front server (default),
//! a session's compositor (`--session-id`, started by the server), or a
//! command-line tool (login links, pairing, passwords, reports: below; the
//! set-up menu: setup/).
//! docs/ARCHITECTURE.md says how the parts fit and where things live.

mod config;
mod downloads;
mod drivers;
mod feed;
mod icons;
mod input;
mod logging;
mod login;
mod picture;
mod server;
mod services;
mod session;
mod sessions;
mod settings;
mod setup;
mod sound;
mod wayland;
mod web;

use login::{access, password, trust};

/// What systemd tells a service about itself (systemd.exec(5)). WebDE uses none
/// of it, and its apps aren't the service.
const OF_THE_SERVICE: [&str; 14] = [
    "MEMORY_PRESSURE_WATCH", "MEMORY_PRESSURE_WRITE", "NOTIFY_SOCKET", "WATCHDOG_PID", "WATCHDOG_USEC", "LISTEN_FDS", "LISTEN_PID",
    "LISTEN_PIDFDID", "LISTEN_FDNAMES", "INVOCATION_ID", "JOURNAL_STREAM", "SYSTEMD_EXEC_PID", "MANAGERPID", "MANAGERPIDFDID",
];

/// Take those out of the environment. Above all MEMORY_PRESSURE_WATCH: sessions
/// outlive the service, and a GLib program (xdg-desktop-portal) watching the
/// memory of one that has stopped uses a whole CPU core from then on.
fn forget_the_service() {
    for var in OF_THE_SERVICE {
        // SAFETY: called at the start of main, single-threaded.
        unsafe { std::env::remove_var(var) };
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    // Before anything starts, so nothing inherits it.
    password::take_from_env();
    drivers::take_from_env();
    forget_the_service();
    let cli = config::Cli::parse_with_sources();
    if cli.licences {
        // (Not println!, which panics when `| head` has enough.)
        let _ = std::io::Write::write_all(&mut std::io::stdout(), server::licences().as_bytes());
        return Ok(());
    }
    if cli.man {
        let _ = std::io::Write::write_all(&mut std::io::stdout(), config::Cli::manual().as_bytes());
        return Ok(());
    }
    if let Some(id) = &cli.session_id
        && !sessions::valid_id(id) {
        return Err(format!("invalid session id {id:?}").into());
    }
    if cli.menuconfig {
        return setup::run(&cli);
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
            tracing::info!("webde {}", sessions::BUILD_TEXT);
            let r = session::run(cli, id, config);
            if let Err(e) = &r {
                tracing::error!("session stopped: {e}");
            }
            r
        }
        None => {
            logging::init(&config.log_level, logging::Role::Server);
            tracing::info!("webde {}", sessions::BUILD_TEXT);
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
    // What it serves: as it said, or else by `listen`.
    let host = config.listen.rsplit_once(':').map_or("", |(h, _)| h);
    let served = server::listen::Served {
        any: running["any"].as_bool().unwrap_or(host == "0.0.0.0" || host == "[::]"),
        addrs: running["addresses"].as_array().map(|a| a.iter().filter_map(|v| v.as_str()?.parse().ok()).collect()).unwrap_or_default(),
        names: running["names"].as_array().map(|a| a.iter().filter_map(|v| Some(v.as_str()?.to_string())).collect()).unwrap_or_default(),
    };
    let loopback_only = running["loopback"].as_bool().unwrap_or(!served.reachable() && (host.starts_with("127.") || host == "localhost" || host == "[::1]"));
    let minutes = access::LINK_TTL.as_secs() / 60;
    if kind == Kind::Local {
        println!("http://127.0.0.1:{port}/login?t={token}");
        eprintln!("Open this link in a browser on the server. It works once and expires in {minutes} minutes.");
    } else {
        let urls = server::link_urls(tls, port, None, &token, &served);
        for u in &urls {
            println!("{u}");
        }
        eprintln!("Open one of these links on the other device, or enter the code {} on its login page. If a link doesn’t load, try the next one. The links and the code log in one device and expire in {minutes} minutes.", access::show_code(&token));
        if loopback_only {
            eprintln!("Note: WebDE only listens on the server itself, so other devices can’t reach it. To change that, see --networks in webde --help.");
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
    eprintln!("Password set. Paired devices stay paired, but need the new password to unlock.");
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
    eprintln!("Enter this pairing code in the login service (WebDE-auth). It works once and expires in {} minutes.", trust::CODE_TTL.as_secs() / 60);
    eprintln!("This WebDE's id: {instance}");
    Ok(())
}
