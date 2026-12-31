//! `webde --menuconfig`: setting WebDE up in a terminal, on systems where
//! nothing like the NixOS module does it. The menu and its state are in
//! menu.rs, its looks in draw.rs, this computer in system.rs.
//!
//! Nothing is changed while the menu is open. Saving shows every setting and
//! command first, then closes the menu and does them in the plain terminal,
//! where sudo can ask for a password and what the commands say stays.

mod draw;
mod menu;
mod system;

use std::io::IsTerminal;
use std::time::Duration;

use ratatui::crossterm::event::{self, Event, KeyEventKind};
use serde_json::{Map, Value};

use crate::config::Cli;
use crate::login::password::Password;
use crate::settings::{self, Layers};
use menu::{App, Outcome, Plan};
use system::{Mode, System};

pub fn run(cli: &Cli) -> Result<(), Box<dyn std::error::Error>> {
    if !std::io::stdin().is_terminal() || !std::io::stdout().is_terminal() {
        return Err("--menuconfig needs a terminal".into());
    }
    // SAFETY: getuid has no preconditions.
    if unsafe { libc::getuid() } == 0 {
        return Err("run --menuconfig as the user whose desktop WebDE shows, not as root: it asks for root's rights when it needs them".into());
    }
    let path = cli.config_path();
    settings::migrate(&path)?;
    let layers = load(cli)?;
    let password = Password::open(path.parent().unwrap_or(&path)).status(&layers.config()?).source;
    println!("Looking at this computer…");
    let mut app = App::new(layers, System::probe(), password)?;

    let mut terminal = ratatui::try_init()?;
    let outcome = loop {
        if let Err(e) = terminal.draw(|f| draw::draw(f, &mut app)) {
            break Err(e);
        }
        match next_event() {
            Ok(Event::Key(k)) if k.kind != KeyEventKind::Release => {
                if let Some(outcome) = app.key(k) {
                    break Ok(outcome);
                }
            }
            // (Resized: drawn again.)
            Ok(_) => {}
            Err(e) => break Err(e),
        }
    };
    ratatui::restore();
    match outcome? {
        Outcome::Quit => {
            println!("Nothing was changed.");
            Ok(())
        }
        Outcome::Save(plan) => apply(cli, &app, *plan),
    }
}

/// How long until a new size is noticed: it interrupts the wait for keys, but
/// may come right before it.
const LOOK: i32 = 500;

/// The next key or new size. An error once the terminal is gone: `event::read`
/// alone would go on reading from it, forever, as fast as it can. (The system
/// ends programs with their terminal, but not all belong to one.)
fn next_event() -> std::io::Result<Event> {
    loop {
        if event::poll(Duration::ZERO)? {
            return event::read();
        }
        let mut stdin = libc::pollfd { fd: libc::STDIN_FILENO, events: libc::POLLIN, revents: 0 };
        // SAFETY: one pollfd of ours.
        unsafe { libc::poll(&mut stdin, 1, LOOK) };
        if stdin.revents & (libc::POLLHUP | libc::POLLERR | libc::POLLNVAL) != 0 {
            return Err(std::io::Error::new(std::io::ErrorKind::UnexpectedEof, "the terminal is gone"));
        }
    }
}

/// The settings as the menu changes them: without the command line's, which
/// are for one run.
fn load(cli: &Cli) -> Result<Layers, String> {
    let mut layers = Layers::load(cli)?;
    layers.flags = Value::Object(Map::new());
    Ok(layers)
}

fn apply(cli: &Cli, app: &App, plan: Plan) -> Result<(), Box<dyn std::error::Error>> {
    let path = cli.config_path();
    if plan.patch.as_object().is_some_and(|p| !p.is_empty()) {
        // (Read again: Settings in WebDE may have saved something meanwhile.)
        let user = load(cli)?.patched_user(&plan.patch)?;
        settings::write_user(&path, &user).map_err(|e| format!("{}: {e}", path.display()))?;
        println!("Settings saved in {}.", path.display());
    }
    if let Some(p) = &plan.password {
        Password::open(path.parent().unwrap_or(&path)).set(p)?;
        println!("Password set.");
    }
    let sudo = app.system.sudo.as_deref();
    let mut failed = Vec::new();
    for step in &plan.steps {
        println!("\n$ {}", step.text(sudo));
        if let Err(e) = step.run(sudo) {
            println!("{e}");
            failed.push(step.text(sudo));
        }
    }
    println!();
    for note in &plan.after {
        println!("{note}");
    }
    println!("{}", if plan.mode == Mode::Manual { "To start WebDE, run: webde" } else { "To log in with a browser on this computer, run: webde --login-link" });
    if failed.is_empty() {
        Ok(())
    } else {
        Err(format!("these commands failed, so what they set up isn't done:\n  {}", failed.join("\n  ")).into())
    }
}
