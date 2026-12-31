//! The set-up menu: what's in it, what the keys do, and what saving would
//! change. It draws nothing and touches nothing outside: `App::key` ends with
//! an `Outcome`, and mod.rs does what that says.

use std::collections::{BTreeMap, BTreeSet};

use clap::ValueEnum;
use ratatui::crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use serde_json::{Map, Value, json};

use super::system::{Action, Mode, Step, System, port_taken};
use crate::config::{GamesQuality, Prefer, Quality, Resize, Sound, VideoCodec, VideoEncoder};
use crate::login::password::{Source, check_new};
use crate::server::listen::EVERY;
use crate::settings::{self, Layers};

/// Tailscale's network interface.
const TAILNET: &str = "tailscale0";

pub enum Kind {
    Switch,
    /// One of these: (value, what it's called).
    Choice(Vec<(Value, String)>),
    /// Empty: the default.
    Text,
    Number,
    /// Names, separated by commas.
    List,
    /// A value as in config.toml.
    Toml,
    /// The networks to serve, from those there are.
    Networks,
    /// One network of `networks`, on or off.
    Network(&'static str),
    Mode,
    Password,
    Action(Action),
    /// Only says something.
    Note(String),
}

pub struct Item {
    pub title: String,
    /// The setting it changes, if it's one.
    pub path: String,
    pub kind: Kind,
    pub help: String,
}

pub struct Section {
    pub title: &'static str,
    pub items: Vec<Item>,
}

/// A line being typed.
#[derive(Default)]
pub struct Input {
    pub text: String,
    /// Where the cursor is, in characters.
    pub at: usize,
}

impl Input {
    fn new(text: String) -> Input {
        Input { at: text.chars().count(), text }
    }

    fn byte(&self, at: usize) -> usize {
        self.text.char_indices().nth(at).map_or(self.text.len(), |(b, _)| b)
    }

    fn key(&mut self, key: KeyEvent) {
        let end = self.text.chars().count();
        match key.code {
            KeyCode::Char('u') if key.modifiers.contains(KeyModifiers::CONTROL) => *self = Input::default(),
            KeyCode::Char(c) if !key.modifiers.intersects(KeyModifiers::CONTROL | KeyModifiers::ALT) => {
                self.text.insert(self.byte(self.at), c);
                self.at += 1;
            }
            KeyCode::Backspace if self.at > 0 => {
                self.at -= 1;
                self.text.remove(self.byte(self.at));
            }
            KeyCode::Delete if self.at < end => {
                self.text.remove(self.byte(self.at));
            }
            KeyCode::Left => self.at = self.at.saturating_sub(1),
            KeyCode::Right => self.at = (self.at + 1).min(end),
            KeyCode::Home => self.at = 0,
            KeyCode::End => self.at = end,
            _ => {}
        }
    }
}

/// What's open over the menu.
pub enum Popup {
    Edit { input: Input, error: String },
    /// `first`: the password as typed the first time, once it was.
    Password { input: Input, first: Option<String>, error: String },
    Choose { rows: Vec<(Value, String)>, at: usize },
    Check { rows: Vec<(String, String, bool)>, at: usize },
    Review { lines: Vec<String>, scroll: u16 },
    Leave,
}

/// What saving does.
pub struct Plan {
    /// For config.toml: a merge patch.
    pub patch: Value,
    pub password: Option<String>,
    pub steps: Vec<Step>,
    pub mode: Mode,
    /// What to say in the end.
    pub after: Vec<String>,
}

pub enum Outcome {
    Quit,
    Save(Box<Plan>),
}

pub struct App {
    pub system: System,
    pub sections: Vec<Section>,
    pub section: usize,
    pub item: usize,
    /// The keys go to the items, not the sections.
    pub in_items: bool,
    pub popup: Option<Popup>,
    /// Said until the next key.
    pub message: String,
    /// `user` is what config.toml would hold.
    layers: Layers,
    /// The settings in effect, and as they were.
    config: Value,
    before: Value,
    /// The settings that were touched, and what they were set to (null: the default).
    edited: BTreeMap<String, Value>,
    mode: Mode,
    password: Source,
    new_password: Option<String>,
    actions: BTreeSet<Action>,
}

/// The values of one of config.rs's choices, with what `--help` says of each.
fn choices<T: ValueEnum>() -> Kind {
    let row = |v: &T| {
        let v = v.to_possible_value()?;
        let help = v.get_help().map(|h| format!(": {}", h.to_string().trim_end_matches('.'))).unwrap_or_default();
        (!v.is_hide_set()).then(|| (json!(v.get_name()), format!("{}{help}", v.get_name())))
    };
    Kind::Choice(T::value_variants().iter().filter_map(row).collect())
}

fn named(rows: &[(&str, &str)]) -> Kind {
    Kind::Choice(rows.iter().map(|(v, name)| (json!(v), name.to_string())).collect())
}

fn item(title: &str, path: &str, kind: Kind, help: &str) -> Item {
    Item { title: title.into(), path: path.into(), kind, help: help.into() }
}

fn sections(system: &System, layers: &Layers) -> Vec<Section> {
    use Kind::*;
    let browsers = [(json!(""), "The first one found".to_string())].into_iter().chain(system.browsers.iter().map(|b| (json!(b), b.clone()))).collect();
    let gpus = [(Value::Null, "The first one".to_string())].into_iter().chain(system.gpus.iter().map(|g| (json!(g), g.clone()))).collect();
    // Whether something is there, and the help with what it lacks.
    let ready = |title: &str, lacks: &Option<String>, help: &str| match lacks {
        None => item(title, "", Note("ready".into()), help),
        Some(what) => item(title, "", Note("not ready".into()), &format!("Missing: {what}. {help}")),
    };
    let tailnet = match system.tailscale.state.as_str() {
        "missing" => "not installed".to_string(),
        "down" => "not running".into(),
        "running" => format!("connected as {}", system.tailscale.name),
        "needslogin" => "not logged in".into(),
        "stopped" => "turned off".into(),
        other => other.into(),
    };
    let mut all = vec![
        Section { title: "How WebDE starts", items: vec![
            item("Start WebDE", "", Mode, "By hand or from the login screen, alongside your desktop when you log in, or as a service when the computer starts."),
            item("Keep running after you log out", "", Action(self::Action::Linger), "Alongside your desktop, WebDE stops when your last login ends. With this, it goes on, and starts with the computer. It applies to all your user’s services."),
            ready("Login screen", &system.no_login_screen, "When this is ready, choose WebDE on the login screen, before you enter your password. WebDE then fills this computer’s screen (the kiosk), and other devices can connect as well."),
            item("Kiosk’s browser", "kiosk.browser", Choice(browsers), "The browser that shows WebDE on this computer’s screen. It has to be based on Chromium."),
            item("Login without the kiosk", "kiosk.headless", Switch, "Choosing WebDE on the login screen starts it for other devices only, and shows nothing on this computer’s screen."),
        ] },
        Section { title: "Password", items: vec![
            item("WebDE password", "", Password, "Unlocks devices that were unused for a while, and the kiosk. Other devices can only be added once there’s a password. It isn’t your user’s password."),
            item("Password from a file", "password_file", Text, "A file that contains the password, for example from a secrets manager. It replaces the password above."),
            item("Login links for other devices", "device_links", Switch, "Other devices log in with one-time links and pairing codes. Without them, they can only use a login service."),
            item("Lock unused devices after (days)", "lock_after_days", Number, "A device that wasn’t used for this long asks for the password. From 1 to 90."),
            item("Lock the kiosk after (minutes)", "kiosk_lock_minutes", Number, "The kiosk asks for the password after this long without input."),
        ] },
        Section { title: "Network", items: vec![
            item("Address and port", "listen", Text, "With 127.0.0.1, only this computer can connect, and the networks you choose below. 0.0.0.0 is every network."),
            item("Networks", "networks", Networks, "Networks that WebDE can also be reached on, at the same port. Only choose networks you trust: whoever logs in controls your desktop."),
            item("Open the port in the firewall", "", Action(self::Action::OpenPort), "Lets other devices through this computer’s firewall, to WebDE’s port only."),
            item("HTTPS", "tls", Switch, "Browsers on other devices need it for video, sound, the microphone and the clipboard. Without a certificate of your own, WebDE makes one, and browsers warn about it once."),
            item("Certificate", "tls_cert", Text, "Your own certificate, as a PEM file. Leave it empty for the one that WebDE makes."),
            item("Certificate’s key", "tls_key", Text, "The certificate’s private key, as a PEM file."),
            item("Smooth scrolling from afar", "", Action(self::Action::SmoothScrolling), "Turns off a Linux rule that slows a connection down after each pause, which makes scrolling start choppy over a VPN. It applies to everything this computer sends."),
            item("Manage VPNs in Settings", "network_manager", Switch, "Settings → Remote access lists this computer’s VPN connections and can change them, using NetworkManager."),
        ] },
        Section { title: "Tailscale", items: vec![
            item("Tailscale", "", Note(tailnet), "A private network between your devices, wherever they are. To install it, see https://tailscale.com/download"),
            item("Connect this computer", "", Action(self::Action::Tailscale), "Starts Tailscale, lets your user manage it, and logs this computer in with a link that you open in a browser. WebDE can then get a trusted certificate."),
            item("Open WebDE over Tailscale", "networks", Network(TAILNET), "Your devices in the tailnet can reach WebDE. They still have to log in."),
            item("Only these users", "tailnet_users", List, "The only Tailscale users who can reach WebDE, such as name@github, separated by commas. Empty: everyone in the tailnet."),
            item("Use Tailscale", "tailscale", Switch, "Gets a trusted certificate for this computer’s Tailscale name, and shows whose device each browser runs on. If it’s off, WebDE never runs Tailscale."),
        ] },
        Section { title: "Apps and sessions", items: vec![
            item("Apps to start", "apps", List, "Commands that run in each new session, separated by commas, such as: foot, firefox"),
            item("After a crash or a restart", "session.restore", named(&[("ask", "ask: Offer to bring the windows back"), ("always", "always: Bring them back"), ("never", "never: Save nothing")]), "Whether the apps and windows of a session come back after it crashed or the computer restarted."),
            item("Keyboard layout", "keyboard.layout", Text, "For apps, such as us or us,de. Empty: the system’s."),
            item("Keyboard variant", "keyboard.variant", Text, "Such as dvorak."),
            item("Keyboard options", "keyboard.options", Text, "Such as ctrl:nocaps,compose:ralt"),
            item("Sound and microphone", "session.audio", Switch, "Plays the sound of apps in the browser, and offers them its microphone."),
            item("Camera", "session.camera", Switch, "Offers apps the browser’s camera. They have to support PipeWire cameras."),
            item("X11 apps", "session.xwayland", Switch, "Runs apps that don’t support Wayland, using Xwayland."),
            item("Folder for dropped files", "session.drop_dir", Text, "Where files go that you drop onto WebDE."),
            item("Apps that can only run once", "session.single_instance_apps", List, "Their windows would open on this computer’s own desktop if they already run there, so WebDE offers to close them first. Program names, separated by commas. Empty: never ask."),
            ready("File dialogs of sandboxed apps", &system.no_portals, "Flatpak apps and others open and save files through the desktop portals, which your package manager has."),
        ] },
        Section { title: "Streaming", items: vec![
            item("Picture quality", "stream.quality", choices::<Quality>(), "Each browser can choose its own in Settings. These are the defaults."),
            item("Quality of games and videos", "stream.games_quality", choices::<GamesQuality>(), "For games, videos and full-screen windows."),
            item("Video encoder", "stream.video", choices::<VideoEncoder>(), "What encodes windows that keep changing. Settings → Streaming shows the one in use."),
            item("Video codec", "stream.codec", choices::<VideoCodec>(), "HEVC needs less data. It’s only used if the GPU encodes it and the browser decodes it."),
            item("Frame rate limit", "stream.max_fps", Number, "For each window, from 1 to 240."),
            item("Bandwidth limit (kbit/s)", "stream.max_kbps", Number, "0: no limit."),
            item("While things move", "stream.prefer", choices::<Prefer>(), "What matters more while you scroll or an animation plays."),
            item("Window resizing", "stream.resize", choices::<Resize>(), "When apps redraw while you resize their windows."),
            item("Sound quality", "stream.sound", choices::<Sound>(), "How much data sound may use."),
        ] },
        Section { title: "Hardware", items: vec![
            item("Use the GPU", "session.gpu", Switch, "Apps draw with the GPU. Without it, the processor draws everything."),
            item("GPU", "session.render_node", Choice(gpus), "For computers with more than one."),
            item("Game controllers", "", Action(self::Action::Controllers), "Lets WebDE pass on the browser’s game controllers when it runs as a service, by adding you to the group “input”. Your programs can then also read the keyboards connected to this computer. Applies after your next login."),
        ] },
        Section { title: "Advanced", items: vec![
            item("Log level", "log_level", named(&crate::logging::LEVELS.iter().map(|l| (*l, *l)).collect::<Vec<_>>()), "How much WebDE logs. Use debug when you investigate a problem."),
            item("Another shell", "shell_dir", Text, "A folder with another web page to serve as the desktop. Empty: the built-in one."),
        ] },
    ];
    // Every other setting, by its name.
    let mut names = Vec::new();
    settings::leaves(&layers.builtin, "", &mut names);
    names.sort();
    let shown: BTreeSet<String> = all.iter().flat_map(|s| &s.items).map(|i| i.path.clone()).collect();
    let rest = names.into_iter().filter(|n| !shown.contains(n));
    all.last_mut().expect("there are sections").items.extend(rest.map(|n| {
        let kind = if settings::get(&layers.builtin, &n).is_some_and(Value::is_boolean) { Switch } else { Toml };
        item(&n, &n, kind, "A setting by its name in config.toml, with its value as written there. docs/guide/options.md in WebDE’s documentation explains each.")
    }));
    all
}

/// `{"a": {"b": value}}` for `a.b`.
fn nested(path: &str, value: &Value) -> Value {
    path.rsplit('.').fold(value.clone(), |v, k| {
        let mut m = Map::new();
        m.insert(k.into(), v);
        Value::Object(m)
    })
}

fn names(v: Option<&Value>) -> Vec<String> {
    v.and_then(Value::as_array).into_iter().flatten().filter_map(|n| Some(n.as_str()?.to_string())).collect()
}

fn as_toml(v: &Value) -> String {
    toml::Value::try_from(v).map(|v| v.to_string()).unwrap_or_default()
}

/// A setting's value as it's edited.
fn editable(kind: &Kind, v: Option<&Value>) -> String {
    match (kind, v) {
        (_, None | Some(Value::Null)) => String::new(),
        (Kind::Toml, Some(v)) => as_toml(v),
        (Kind::List, Some(v)) => {
            let names = names(Some(v));
            // (A command with a comma in it.)
            if names.iter().any(|n| n.contains(',')) { as_toml(v) } else { names.join(", ") }
        }
        (_, Some(Value::String(s))) => s.clone(),
        (_, Some(v)) => v.to_string(),
    }
}

/// What was typed, as a value.
fn parsed(item: &Item, text: &str) -> Result<Value, String> {
    let text = text.trim();
    match item.kind {
        Kind::Number => text.parse::<u32>().map(|n| json!(n)).map_err(|_| "Enter a whole number.".into()),
        Kind::List if text.starts_with('[') => Ok(settings::parse_value(text)),
        Kind::List => Ok(json!(text.split(',').map(str::trim).filter(|n| !n.is_empty()).collect::<Vec<_>>())),
        _ if text.is_empty() => Ok(Value::Null),
        Kind::Toml => Ok(settings::parse_value(text)),
        _ if item.path == "listen" => {
            let port = text.rsplit_once(':').filter(|(host, _)| !host.is_empty()).and_then(|(_, p)| p.parse::<u16>().ok());
            if port.is_some_and(|p| p > 0) { Ok(json!(text)) } else { Err("Enter an address and a port, such as 127.0.0.1:8080.".into()) }
        }
        _ => Ok(json!(text)),
    }
}

impl App {
    pub fn new(layers: Layers, system: System, password: Source) -> Result<App, String> {
        let config = serde_json::to_value(layers.config()?).map_err(|e| e.to_string())?;
        Ok(App {
            sections: sections(&system, &layers),
            section: 0,
            item: 0,
            in_items: false,
            popup: None,
            message: String::new(),
            before: config.clone(),
            config,
            layers,
            edited: BTreeMap::new(),
            mode: system.mode,
            password,
            new_password: None,
            actions: BTreeSet::new(),
            system,
        })
    }

    pub fn current(&self) -> &Item {
        &self.sections[self.section].items[self.item]
    }

    /// Change a setting (null: back to its default).
    fn set(&mut self, path: &str, value: Value) -> Result<(), String> {
        let user = self.layers.patched_user(&nested(path, &value))?;
        self.layers.user = user;
        self.config = serde_json::to_value(self.layers.config()?).map_err(|e| e.to_string())?;
        self.edited.insert(path.into(), value);
        Ok(())
    }

    /// The settings that aren't what they were.
    fn changed_settings(&self) -> impl Iterator<Item = (&String, &Value)> {
        self.edited.iter().filter(|(p, _)| settings::get(&self.config, p) != settings::get(&self.before, p))
    }

    pub fn is_changed(&self, item: &Item) -> bool {
        match &item.kind {
            Kind::Mode => self.mode != self.system.mode,
            Kind::Password => self.new_password.is_some(),
            Kind::Action(a) => self.actions.contains(a),
            Kind::Note(_) => false,
            Kind::Network(n) => self.serves(&self.config, n) != self.serves(&self.before, n),
            _ => settings::get(&self.config, &item.path) != settings::get(&self.before, &item.path),
        }
    }

    pub fn has_changes(&self) -> bool {
        self.changed_settings().next().is_some() || self.mode != self.system.mode || self.new_password.is_some() || !self.actions.is_empty()
    }

    fn serves(&self, config: &Value, network: &str) -> bool {
        names(config.get("networks")).iter().any(|n| n == network || n == EVERY)
    }

    /// Why an item can't be changed.
    pub fn unavailable(&self, item: &Item) -> Option<String> {
        if !item.path.is_empty() && self.layers.locked().contains(&item.path.as_str()) {
            return Some("Set by the system, in the environment or the defaults file.".into());
        }
        if self.system.nixos {
            let option = match &item.kind {
                Kind::Mode => "mode",
                Kind::Action(Action::OpenPort) => "openFirewall",
                Kind::Action(Action::Tailscale) => "tailscale.enable",
                Kind::Action(Action::Controllers) => "controllers.enable",
                Kind::Action(Action::Linger) => return Some("On NixOS, set users.users.<name>.linger in your configuration.".into()),
                Kind::Action(Action::SmoothScrolling) => return Some("On NixOS, WebDE’s module does this.".into()),
                _ => "",
            };
            if !option.is_empty() {
                return Some(format!("On NixOS, set services.webde.{option} in your configuration."));
            }
        }
        let missing = |s: &str| Some(s.to_string());
        match &item.kind {
            Kind::Password if self.password == Source::Config => missing("The password comes from a file, a hash or the environment."),
            Kind::Action(Action::Linger) if self.mode != Mode::Alongside => missing("Only for WebDE alongside your desktop."),
            Kind::Action(Action::OpenPort) if self.system.firewall.is_none() => missing("No firewall that WebDE knows is running (ufw or firewalld)."),
            Kind::Action(Action::Tailscale) | Kind::Network(TAILNET) if self.system.tailscale.state == "missing" => missing("Install Tailscale first: https://tailscale.com/download"),
            Kind::Network(n) if names(self.config.get("networks")).iter().any(|e| e == EVERY) && *n != EVERY => missing("WebDE is already on every network."),
            _ => None,
        }
    }

    /// An action that has nothing left to do.
    fn is_done(&self, action: Action) -> bool {
        match action {
            Action::OpenPort => false,
            Action::SmoothScrolling => !self.system.slow_start,
            Action::Tailscale => self.system.tailscale.state == "running" && self.system.tailscale.operator,
            Action::Controllers => self.system.controllers,
            Action::Linger => self.system.linger,
        }
    }

    /// What an item's row shows as its value.
    pub fn shown(&self, item: &Item) -> String {
        let on = |b: bool| if b { "on" } else { "off" }.to_string();
        let v = settings::get(&self.config, &item.path);
        match &item.kind {
            Kind::Note(text) => text.clone(),
            Kind::Mode => match self.mode {
                Mode::Manual => "by hand, or from the login screen",
                Mode::Alongside => "alongside your desktop",
                Mode::Service => "as a service, with the computer",
            }.into(),
            Kind::Password => match (&self.new_password, self.password) {
                (Some(_), _) => "new",
                (None, Source::None) => "not set",
                _ => "set",
            }.into(),
            Kind::Action(a) if self.is_done(*a) => "done".into(),
            Kind::Action(a) => if self.actions.contains(a) { "when you save" } else { "no" }.into(),
            Kind::Network(n) => on(self.serves(&self.config, n)),
            Kind::Networks => {
                let names = names(v);
                if names.iter().any(|n| n == EVERY) { "every network".into() } else if names.is_empty() { "no others".into() } else { names.join(", ") }
            }
            Kind::Switch => on(v == Some(&json!(true))),
            Kind::Choice(rows) => {
                let label = rows.iter().find(|(r, _)| v.unwrap_or(&Value::Null) == r).map(|(_, l)| l.clone());
                label.map(|l| l.split(": ").next().unwrap_or_default().to_string()).unwrap_or_else(|| editable(&item.kind, v))
            }
            _ => Some(editable(&item.kind, v)).filter(|t| !t.is_empty() && t != "\"\"").unwrap_or_else(|| "–".into()),
        }
    }

    // -------------------------------------------------------- keys

    pub fn key(&mut self, key: KeyEvent) -> Option<Outcome> {
        self.message.clear();
        let interrupted = key.code == KeyCode::Char('c') && key.modifiers.contains(KeyModifiers::CONTROL);
        if interrupted {
            return self.leave();
        }
        match self.popup.take() {
            Some(popup) => self.popup_key(popup, key),
            None => self.menu_key(key),
        }
    }

    fn leave(&mut self) -> Option<Outcome> {
        if !self.has_changes() || matches!(self.popup, Some(Popup::Leave)) {
            return Some(Outcome::Quit);
        }
        self.popup = Some(Popup::Leave);
        None
    }

    fn menu_key(&mut self, key: KeyEvent) -> Option<Outcome> {
        let (at, len) = if self.in_items { (self.item, self.sections[self.section].items.len()) } else { (self.section, self.sections.len()) };
        let to = match key.code {
            KeyCode::Up | KeyCode::Char('k') => Some(at.checked_sub(1).unwrap_or(len - 1)),
            KeyCode::Down | KeyCode::Char('j') => Some((at + 1) % len),
            KeyCode::Home => Some(0),
            KeyCode::End => Some(len - 1),
            KeyCode::PageUp => Some(at.saturating_sub(10)),
            KeyCode::PageDown => Some((at + 10).min(len - 1)),
            _ => None,
        };
        if let Some(to) = to {
            if self.in_items {
                self.item = to;
            } else {
                (self.section, self.item) = (to, 0);
            }
            return None;
        }
        match key.code {
            KeyCode::Char('q') => return self.leave(),
            KeyCode::Char('s') => self.review(),
            KeyCode::Tab => self.in_items = !self.in_items,
            KeyCode::Left | KeyCode::Char('h') | KeyCode::Esc => self.in_items = false,
            KeyCode::Right | KeyCode::Char('l') | KeyCode::Enter | KeyCode::Char(' ') if !self.in_items => self.in_items = true,
            KeyCode::Enter | KeyCode::Char(' ') => self.open(),
            KeyCode::Char('r') if self.in_items => self.reset(),
            _ => {}
        }
        None
    }

    fn reset(&mut self) {
        let item = self.current();
        if let Some(why) = self.unavailable(item) {
            self.message = why;
            return;
        }
        let path = item.path.clone();
        match &item.kind {
            Kind::Mode => self.mode = self.system.mode,
            Kind::Password => self.new_password = None,
            Kind::Action(a) => {
                let a = *a;
                self.actions.remove(&a);
            }
            Kind::Note(_) => {}
            _ => {
                if let Err(e) = self.set(&path, Value::Null) {
                    self.message = e;
                }
            }
        }
    }

    /// Change the current item, or open what it's changed in.
    fn open(&mut self) {
        let item = self.current();
        if let Some(why) = self.unavailable(item) {
            self.message = why;
            return;
        }
        let path = item.path.clone();
        let v = settings::get(&self.config, &path).cloned();
        let set = match &item.kind {
            Kind::Note(_) => return,
            Kind::Switch => json!(v != Some(json!(true))),
            Kind::Network(n) => {
                let mut on = names(v.as_ref());
                if on.iter().any(|e| e == n) { on.retain(|e| e != n) } else { on.push(n.to_string()) }
                json!(on)
            }
            Kind::Action(a) => {
                let a = *a;
                if self.is_done(a) {
                    self.message = "There’s nothing left to do for this.".into();
                } else if !self.actions.remove(&a) {
                    self.actions.insert(a);
                }
                return;
            }
            Kind::Password => {
                self.popup = Some(Popup::Password { input: Input::default(), first: None, error: String::new() });
                return;
            }
            Kind::Mode => {
                let rows = [
                    (json!("manual"), "By hand, or from the login screen".to_string()),
                    (json!("alongside"), "Alongside your desktop: starts when you log in".into()),
                    (json!("service"), "As a service: starts with the computer, and needs no login".into()),
                ];
                self.popup = Some(Popup::Choose { rows: rows.into(), at: self.mode as usize });
                return;
            }
            Kind::Choice(rows) => {
                let mut rows = rows.clone();
                let v = v.unwrap_or(Value::Null);
                let at = rows.iter().position(|(r, _)| *r == v).unwrap_or_else(|| {
                    // (Set by hand to something else: kept to choose.)
                    rows.push((v.clone(), editable(&item.kind, Some(&v))));
                    rows.len() - 1
                });
                self.popup = Some(Popup::Choose { rows, at });
                return;
            }
            Kind::Networks => {
                let on = names(v.as_ref());
                let mut rows = vec![(EVERY.to_string(), "Every network".to_string(), on.iter().any(|n| n == EVERY))];
                for (name, ips) in &self.system.interfaces {
                    let ips: Vec<String> = ips.iter().map(|ip| ip.to_string()).collect();
                    rows.push((name.clone(), format!("{name} ({})", ips.join(", ")), on.contains(name)));
                }
                let gone: Vec<_> = on.iter().filter(|n| !rows.iter().any(|r| r.0 == **n)).map(|n| (n.clone(), format!("{n} (not connected now)"), true)).collect();
                rows.extend(gone);
                self.popup = Some(Popup::Check { rows, at: 0 });
                return;
            }
            Kind::Text | Kind::Number | Kind::List | Kind::Toml => {
                self.popup = Some(Popup::Edit { input: Input::new(editable(&item.kind, v.as_ref())), error: String::new() });
                return;
            }
        };
        if let Err(e) = self.set(&path, set) {
            self.message = e;
        }
    }

    fn popup_key(&mut self, popup: Popup, key: KeyEvent) -> Option<Outcome> {
        let back = key.code == KeyCode::Esc;
        let enter = key.code == KeyCode::Enter;
        let step = |at: usize, len: usize| match key.code {
            KeyCode::Up | KeyCode::Char('k') => at.checked_sub(1).unwrap_or(len - 1),
            KeyCode::Down | KeyCode::Char('j') => (at + 1) % len,
            _ => at,
        };
        self.popup = match popup {
            Popup::Leave => match key.code {
                KeyCode::Char('y') | KeyCode::Enter => return Some(Outcome::Quit),
                _ => None,
            },
            _ if back => None,
            Popup::Edit { mut input, .. } if !enter => {
                input.key(key);
                Some(Popup::Edit { input, error: String::new() })
            }
            Popup::Edit { input, .. } => {
                let path = self.current().path.clone();
                match parsed(self.current(), &input.text).and_then(|v| self.set(&path, v)) {
                    Ok(()) => None,
                    Err(error) => Some(Popup::Edit { input, error }),
                }
            }
            Popup::Password { mut input, first, .. } if !enter => {
                input.key(key);
                Some(Popup::Password { input, first, error: String::new() })
            }
            Popup::Password { input, first: None, .. } => match check_new(&input.text) {
                Ok(()) => Some(Popup::Password { input: Input::default(), first: Some(input.text), error: String::new() }),
                Err(error) => Some(Popup::Password { input, first: None, error }),
            },
            Popup::Password { input, first: Some(first), .. } => {
                if input.text == first {
                    self.new_password = Some(first);
                    None
                } else {
                    Some(Popup::Password { input: Input::default(), first: None, error: "The passwords don’t match. Enter it again.".into() })
                }
            }
            Popup::Choose { rows, at } if !enter && key.code != KeyCode::Char(' ') => Some(Popup::Choose { at: step(at, rows.len()), rows }),
            Popup::Choose { rows, at } => {
                if matches!(self.current().kind, Kind::Mode) {
                    self.choose_mode([Mode::Manual, Mode::Alongside, Mode::Service][at]);
                } else {
                    let path = self.current().path.clone();
                    if let Err(e) = self.set(&path, rows[at].0.clone()) {
                        self.message = e;
                    }
                }
                None
            }
            Popup::Check { mut rows, at } => {
                if enter {
                    let on: Vec<&String> = rows.iter().filter(|r| r.2).map(|r| &r.0).collect();
                    if let Err(e) = self.set("networks", json!(on)) {
                        self.message = e;
                    }
                    None
                } else {
                    if key.code == KeyCode::Char(' ') {
                        rows[at].2 = !rows[at].2;
                    }
                    Some(Popup::Check { at: step(at, rows.len()), rows })
                }
            }
            Popup::Review { .. } if enter => return Some(Outcome::Save(Box::new(self.plan()))),
            Popup::Review { lines, scroll } => {
                let last = (lines.len() as u16).saturating_sub(1);
                let scroll = match key.code {
                    KeyCode::Down | KeyCode::Char('j') => (scroll + 1).min(last),
                    KeyCode::Up | KeyCode::Char('k') => scroll.saturating_sub(1),
                    _ => scroll,
                };
                Some(Popup::Review { lines, scroll })
            }
        };
        None
    }

    fn choose_mode(&mut self, mode: Mode) {
        let no = match mode {
            _ if mode == self.system.mode => None,
            Mode::Manual => None,
            Mode::Alongside => self.system.no_alongside.clone(),
            Mode::Service => self.system.no_service.clone(),
        };
        if let Some(why) = no {
            self.message = why;
            return;
        }
        self.mode = mode;
        if mode != Mode::Alongside {
            self.actions.remove(&Action::Linger);
        }
    }

    // -------------------------------------------------------- saving

    fn listen(&self) -> &str {
        self.config["listen"].as_str().unwrap_or_default()
    }

    /// Whether other devices can reach WebDE as it's set.
    fn reachable(&self) -> bool {
        let host = self.listen().rsplit_once(':').map_or("", |(h, _)| h);
        !(host.starts_with("127.") || host == "localhost" || host == "[::1]") || !names(self.config.get("networks")).is_empty()
    }

    fn plan(&self) -> Plan {
        let mut patch = Value::Object(Map::new());
        for (path, v) in self.changed_settings() {
            settings::merge(&mut patch, &nested(path, v));
        }
        let port = self.listen().rsplit_once(':').and_then(|(_, p)| p.parse().ok()).unwrap_or(8080);
        let mut steps: Vec<Step> = self.actions.iter().flat_map(|a| self.system.steps(*a, port)).collect();
        let mut after = Vec::new();
        // (Last: it starts WebDE with everything else in place.)
        if self.mode != self.system.mode {
            steps.extend(self.system.change_mode(self.mode));
        } else if self.changed_settings().next().is_some() {
            match self.system.restart() {
                Some(step) => steps.push(step),
                None if self.system.mode == Mode::Manual => after.push("If WebDE is running, restart it for the changes to apply. Its apps keep running.".into()),
                None => {}
            }
        }
        if self.actions.contains(&Action::Controllers) {
            after.push("Game controllers work after your next login, or after a restart of the computer.".into());
        }
        Plan { patch, password: self.new_password.clone(), steps, mode: self.mode, after }
    }

    /// Show what saving would do.
    fn review(&mut self) {
        if !self.has_changes() {
            self.message = "Nothing has changed yet.".into();
            return;
        }
        let mut lines = Vec::new();
        let secret = |path: &str| path == "password_hash";
        let show = |config: &Value, path: &str| match settings::get(config, path) {
            None | Some(Value::Null) => "not set".to_string(),
            Some(_) if secret(path) => "(hidden)".into(),
            Some(v) => as_toml(v),
        };
        let settings: Vec<String> = self.changed_settings().map(|(p, _)| format!("  {p}: {} → {}", show(&self.before, p), show(&self.config, p))).collect();
        if !settings.is_empty() {
            lines.push("Settings that change:".to_string());
            lines.extend(settings);
            lines.push(String::new());
        }
        if self.new_password.is_some() {
            let what = if self.password == Source::None { "The WebDE password is set." } else { "The WebDE password changes. Paired devices need the new one to unlock." };
            lines.extend([what.to_string(), String::new()]);
        }
        let steps = self.plan().steps;
        if !steps.is_empty() {
            lines.push("Commands that run, in this order:".into());
            lines.extend(steps.iter().map(|s| format!("  {}", s.text(self.system.sudo.as_deref()))));
            lines.push(String::new());
        }
        // What wouldn't work.
        if self.mode != Mode::Manual && self.system.mode != self.mode && !self.system.active && port_taken(self.listen()) {
            lines.extend([format!("Something already uses {}. If that’s WebDE in a terminal, stop it there first (Ctrl+C), or the service can’t start. Its apps keep running.", self.listen()), String::new()]);
        }
        let has_password = self.password != Source::None || self.new_password.is_some() || self.config.get("password_file").is_some_and(|p| !p.is_null());
        if self.reachable() && !has_password {
            lines.extend(["There’s no WebDE password yet. Other devices can only be added once there is one.".to_string(), String::new()]);
        }
        if self.reachable() && self.config["tls"] == json!(false) {
            lines.extend(["HTTPS is off: other devices get no sound or video, and others on the network can read what’s sent.".to_string(), String::new()]);
        }
        lines.pop();
        self.popup = Some(Popup::Review { lines, scroll: 0 });
    }
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
