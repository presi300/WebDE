//! Saved window layouts: a session's windows coming back after it crashed,
//! or after the machine restarted.
//!
//! An exact copy is impossible (processes can't be saved with their GPU
//! buffers and sockets), so the apps are started again and their windows
//! put back where they were. Contents come back only if an app restores
//! them itself (browsers, editors: yes; a terminal reopens without its
//! shell's state).
//!
//! **Saving** (the session): every SAVE_EVERY, the session writes its apps (the command that
//! started each), and each app's windows (app id, title, size, and how the
//! page shows it: position, stacking, maximized…) to `layouts/<id>.json`
//! next to the logs, which survive a reboot. Ended by the user, the session
//! removes it instead.
//!
//! **Restoring** (the server starts a session with the same id and
//! RESTORE_ENV): the session starts the apps again, and as their windows
//! appear (within RESTORE_WAIT), matches each to a saved one by app id and
//! title, then app id alone, in the order they were saved; a match gets the
//! saved size and placement.
//!
//! `session.restore` (config.rs) says whether this is offered (ask),
//! automatic (always) or off (never).

use std::path::PathBuf;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value as Json;
use smithay::reexports::calloop::timer::{TimeoutAction, Timer};
use smithay::reexports::wayland_protocols::xdg::shell::server::xdg_toplevel;
use smithay::utils::Rectangle;
use smithay::wayland::shell::xdg::ToplevelSurface;

use crate::session::state::{State, Win, WinKind};

/// Set by the server for a session that starts from its saved layout.
pub const RESTORE_ENV: &str = "WEBDE_SESSION_RESTORE";
/// How often a session saves its layout (if it changed).
pub const SAVE_EVERY: Duration = Duration::from_secs(10);
/// Windows appearing this long after a restore started aren't matched to
/// saved ones (an app that's slow to start, or never shows its window).
const RESTORE_WAIT: Duration = Duration::from_secs(120);
/// Saved layouts kept (the oldest go first).
const KEEP: usize = 20;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Layout {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub mobile: bool,
    /// Unix time, seconds.
    pub saved: u64,
    pub apps: Vec<App>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct App {
    /// A shell command line that starts it.
    pub command: String,
    /// What to call it (its first window's app id, or its program).
    pub name: String,
    pub windows: Vec<Window>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Window {
    pub app_id: String,
    pub title: String,
    #[serde(default)]
    pub x11: bool,
    /// Its app's own name for it (app_sessions.rs).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    pub w: i32,
    pub h: i32,
    /// How the page showed it (see `wm` in the wire protocol).
    #[serde(default)]
    pub wm: Option<Json>,
}

pub fn dir() -> PathBuf {
    crate::logging::dir().join("layouts")
}

fn path(id: &str) -> PathBuf {
    dir().join(format!("{id}.json"))
}

pub fn load(id: &str) -> Option<Layout> {
    if !crate::sessions::valid_id(id) {
        return None;
    }
    serde_json::from_slice(&std::fs::read(path(id)).ok()?).ok()
}

pub fn remove(id: &str) {
    if crate::sessions::valid_id(id) {
        let _ = std::fs::remove_file(path(id));
    }
}

/// Every saved layout, newest first.
pub fn saved() -> Vec<Layout> {
    let Ok(entries) = std::fs::read_dir(dir()) else { return Vec::new() };
    let mut out: Vec<Layout> = entries
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
        .filter_map(|e| serde_json::from_slice(&std::fs::read(e.path()).ok()?).ok())
        .collect();
    out.sort_by_key(|l: &Layout| std::cmp::Reverse(l.saved));
    out
}

fn write(layout: &Layout) {
    let result = (|| -> std::io::Result<()> {
        std::fs::create_dir_all(dir())?;
        let p = path(&layout.id);
        let tmp = p.with_extension("tmp");
        std::fs::write(&tmp, serde_json::to_vec_pretty(layout)?)?;
        std::fs::rename(tmp, p)
    })();
    if let Err(e) = result {
        tracing::warn!("can't save the session's layout: {e}");
    }
    for old in saved().iter().skip(KEEP) {
        remove(&old.id);
    }
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs()
}

/// A command line as one string for `sh -c`.
fn shell_join(args: &[String]) -> String {
    args.iter()
        .map(|a| {
            if !a.is_empty() && a.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_./=:,@%+".contains(&b)) {
                a.clone()
            } else {
                format!("'{}'", a.replace('\'', r"'\''"))
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// The command that starts an app again: what WebDE launched it with; for
/// a Flatpak app started otherwise (from a terminal, by another app),
/// `flatpak run` with its id (its own command line only works inside its
/// sandbox); else its top process's command line (`sh -c CMD`: CMD).
///
/// VS Code's `code` ends once the app runs on its own, so it isn't what
/// WebDE launched, and Electron writes its title over its command line,
/// which is then one string. Such an app's desktop file says better how to
/// start it: the string no longer tells a space from the end of a word, and
/// names the program past its wrapper (on NixOS, of a version that may be
/// gone after an update).
fn command_of(state: &State, app: &crate::session::procs::App, windows: &[Window]) -> Option<String> {
    if let Some(cmd) = state.launched.borrow().get(&app.root) {
        return Some(cmd.clone());
    }
    if let Some(id) = &app.flatpak {
        return Some(format!("flatpak run {}", shell_join(std::slice::from_ref(id))));
    }
    let c = &app.command;
    if let Some(words) = overwritten(c) {
        return windows.iter().find_map(|w| crate::icons::command_of(&w.app_id)).or_else(|| Some(shell_join(&words)));
    }
    let shell = c.first().map(|a| a.rsplit('/').next().unwrap_or(a)).is_some_and(|a| ["sh", "bash", "dash", "zsh"].contains(&a));
    if shell && c.len() >= 3 && c[1] == "-c" {
        return Some(c[2].clone());
    }
    (!c.is_empty()).then(|| shell_join(c))
}

/// The words of a command line that its app wrote over: one string with
/// spaces, which no file is called.
fn overwritten(command: &[String]) -> Option<Vec<String>> {
    let [title] = command else { return None };
    let words: Vec<String> = title.split_whitespace().map(String::from).collect();
    (words.len() > 1 && !std::path::Path::new(title).exists()).then_some(words)
}

/// A window as it is now (None for dialogs: they come back with their app,
/// if it reopens them).
pub fn window(state: &State, w: &Win) -> Option<Window> {
    let (app_id, title, x11, dialog) = match &w.kind {
        WinKind::Toplevel(t) => {
            let (title, app_id) = crate::session::state::toplevel_title(t);
            (app_id, title, false, t.parent().is_some())
        }
        WinKind::X11(x) if !x.is_override_redirect() => (x.class(), x.title(), true, x.is_transient_for().is_some()),
        _ => return None,
    };
    if dialog || !w.mapped {
        return None;
    }
    let size = |k: &str| w.sent_geo.as_ref().and_then(|g| g[k].as_i64()).unwrap_or(0) as i32;
    Some(Window { app_id, title, x11, key: state.app_window_key(&w.wl), w: size("w"), h: size("h"), wm: w.wm.clone() })
}

/// The session's layout now: its apps that have windows, or that it
/// launched itself (apps that live in the tray).
fn capture(state: &State) -> Option<Layout> {
    // (An assistant's own isn't brought back: it wouldn't know of it.)
    let meta = state.session.meta().filter(|m| m.assistant.is_none())?;
    let mut apps = Vec::new();
    for app in crate::session::procs::apps(state) {
        let windows: Vec<Window> = app
            .windows
            .iter()
            .filter_map(|&id| state.win(id))
            .filter_map(|w| window(state, w))
            .collect();
        let launched = state.launched.borrow().contains_key(&app.root);
        if windows.is_empty() && !launched {
            continue;
        }
        let Some(command) = command_of(state, &app, &windows) else { continue };
        let program = command.split_whitespace().next().unwrap_or("").rsplit('/').next().unwrap_or("").to_string();
        let name = windows.iter().map(|w| w.app_id.clone()).find(|a| !a.is_empty()).unwrap_or(program);
        apps.push(App { command, name, windows });
    }
    // Front windows last, as the page stacks them.
    apps.sort_by_key(|a| a.windows.iter().filter_map(|w| w.wm.as_ref()?["z"].as_i64()).max().unwrap_or(0));
    Some(Layout { id: meta.id, name: meta.name, mobile: meta.mobile, saved: now(), apps })
}

/// Save the layout if it changed (removing it if there's nothing to bring
/// back).
pub fn save(state: &State) {
    if state.config.session.restore == crate::config::Restore::Never || state.restore.as_ref().is_some_and(|r| !r.done()) {
        return;
    }
    let Some(layout) = capture(state) else { return };
    if layout.apps.is_empty() {
        remove(&layout.id);
        return;
    }
    if load(&layout.id).is_some_and(|old| old.apps == layout.apps && old.name == layout.name) {
        return;
    }
    write(&layout);
}

/// The session is stopping. Ended by the user (the server removed its
/// metadata first): nothing to bring back. Stopped by the system (a
/// shutdown): what was last saved stays. The system stops the apps at the
/// same time, so what's there now is only what's left of them.
pub fn on_exit(state: &State) {
    if state.session.meta().is_none() {
        remove(&state.session.id);
    }
}

/// Windows still to come back, while a restore is under way.
pub struct Restore {
    slots: Vec<Window>,
    until: Instant,
}

impl Restore {
    fn done(&self) -> bool {
        self.slots.is_empty() || Instant::now() > self.until
    }

    /// The saved window a new one is: the one its app calls the same, else
    /// the first with its app id and title, else the first with its app id.
    fn take(&mut self, key: Option<&str>, app_id: &str, title: &str) -> Option<Window> {
        let i = key
            .and_then(|k| self.slots.iter().position(|s| s.key.as_deref() == Some(k)))
            .or_else(|| self.slots.iter().position(|s| s.app_id == app_id && s.title == title))
            .or_else(|| self.slots.iter().position(|s| s.app_id == app_id))?;
        Some(self.slots.remove(i))
    }
}

/// Session start: start the saved apps again if the server asked for a
/// restore, and save the layout from now on. Returns the commands started
/// (so the autostart apps don't start twice).
pub fn start(state: &mut State) -> Vec<String> {
    let mut started = Vec::new();
    if std::env::var_os(RESTORE_ENV).is_some()
        && let Some(layout) = load(&state.session.id) {
        tracing::info!("restoring the session: {} apps, {} windows", layout.apps.len(), layout.apps.iter().map(|a| a.windows.len()).sum::<usize>());
        for app in &layout.apps {
            if !started.contains(&app.command) {
                crate::session::launch::spawn_app(state, &app.command, None);
                started.push(app.command.clone());
            }
        }
        state.restore = Some(Restore { slots: layout.apps.into_iter().flat_map(|a| a.windows).collect(), until: Instant::now() + RESTORE_WAIT });
    }
    let _ = state.loop_handle.insert_source(Timer::from_duration(SAVE_EVERY), |_, _, state| {
        save(state);
        TimeoutAction::ToDuration(SAVE_EVERY)
    });
    started
}

/// Ask a Wayland window for its saved size. (Not for one shown maximized or
/// full screen: the page gives it its size again itself.)
pub fn size(t: &ToplevelSurface, saved: &Window) -> bool {
    let whole = saved.wm.as_ref().is_some_and(|wm| wm["max"] == true || wm["fs"] == true);
    if whole || saved.w <= 0 || saved.h <= 0 {
        return false;
    }
    t.with_pending_state(|s| {
        s.size = Some((saved.w, saved.h).into());
        s.states.unset(xdg_toplevel::State::Maximized);
    });
    true
}

/// A window is about to be shown: if it's one that's coming back, give it
/// its saved size and placement.
pub fn match_window(state: &mut State, id: u32) {
    let Some(restore) = &state.restore else { return };
    if restore.done() {
        let left = restore.slots.len();
        if left > 0 {
            tracing::info!("restore: {left} windows didn't come back");
        }
        state.restore = None;
        return;
    }
    let Some(w) = state.win(id) else { return };
    let (app_id, title) = match &w.kind {
        WinKind::Toplevel(t) if t.parent().is_none() => {
            let (title, app_id) = crate::session::state::toplevel_title(t);
            (app_id, title)
        }
        WinKind::X11(x) if !x.is_override_redirect() && x.is_transient_for().is_none() => (x.class(), x.title()),
        _ => return,
    };
    let key = state.app_window_key(&w.wl);
    let Some(slot) = state.restore.as_mut().and_then(|r| r.take(key.as_deref(), &app_id, &title)) else { return };
    tracing::debug!("restore: window {id} ({app_id}) is back");
    let w = state.win_mut(id).unwrap();
    match &w.kind {
        WinKind::Toplevel(t) if size(t, &slot) => {
            t.send_configure();
        }
        WinKind::X11(x) => {
            let whole = slot.wm.as_ref().is_some_and(|wm| wm["max"] == true || wm["fs"] == true);
            if !whole && slot.w > 0 && slot.h > 0 {
                let _ = x.configure(Rectangle::new(w.pos, (slot.w, slot.h).into()));
            }
        }
        _ => {}
    }
    w.wm = slot.wm;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn win(app_id: &str, title: &str) -> Window {
        Window { app_id: app_id.into(), title: title.into(), x11: false, key: None, w: 100, h: 100, wm: None }
    }

    #[test]
    fn windows_match_by_app_then_title_then_order() {
        let mut r = Restore { slots: vec![win("foot", "a"), win("foot", "b"), win("gimp", "x")], until: Instant::now() + RESTORE_WAIT };
        assert_eq!(r.take(None, "foot", "b").map(|w| w.title), Some("b".into()));
        // A title that changed: the next of that app.
        assert_eq!(r.take(None, "foot", "something else").map(|w| w.title), Some("a".into()));
        assert!(r.take(None, "foot", "a").is_none());
        assert!(r.take(None, "firefox", "x").is_none());
        assert!(!r.done());
        assert_eq!(r.take(None, "gimp", "y").map(|w| w.title), Some("x".into()));
        assert!(r.done());
        // Its app's own name for a window comes before all that.
        let named = |k: &str| Window { key: Some(k.into()), ..win("editor", "same") };
        let mut r = Restore { slots: vec![named("s/1"), named("s/2")], until: Instant::now() + RESTORE_WAIT };
        assert_eq!(r.take(Some("s/2"), "editor", "same").and_then(|w| w.key), Some("s/2".into()));
    }

    #[test]
    fn a_title_over_a_command_line_is_taken_apart() {
        let f = |c: &[&str]| overwritten(&c.iter().map(|a| a.to_string()).collect::<Vec<_>>());
        assert_eq!(f(&["/opt/code/code --ozone-platform-hint=auto"]), Some(vec!["/opt/code/code".into(), "--ozone-platform-hint=auto".into()]));
        assert_eq!(f(&["foot"]), None);
        assert_eq!(f(&["foot", "-T", "two words"]), None);
        assert_eq!(f(&[]), None);
        let file = std::env::temp_dir().join(format!("webde a program {}", std::process::id()));
        std::fs::write(&file, "").unwrap();
        assert_eq!(f(&[file.to_str().unwrap()]), None);
        let _ = std::fs::remove_file(&file);
    }

    #[test]
    fn command_lines_survive_the_shell() {
        let args: Vec<String> = ["foot", "--title", "it's here", "-e", "sh"].map(String::from).to_vec();
        assert_eq!(shell_join(&args), r"foot --title 'it'\''s here' -e sh");
    }
}
