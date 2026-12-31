//! The set-up menu, by its keys, on a computer made up for it.

use super::*;
use crate::server::tailscale::Status;
use crate::setup::draw;
use crate::setup::system::Firewall;

fn system() -> System {
    System {
        user: "ana".into(),
        nixos: false,
        sudo: Some("sudo".into()),
        mode: Mode::Manual,
        no_alongside: None,
        no_service: None,
        active: false,
        linger: false,
        no_login_screen: Some("sway".into()),
        browsers: vec!["chromium".into()],
        firewall: Some(Firewall::Ufw),
        interfaces: vec![("lan0".into(), vec!["10.0.0.5".parse().unwrap()])],
        slow_start: true,
        tailscale: Status { state: "needslogin".into(), ..Status::default() },
        gpus: Vec::new(),
        controllers: false,
        no_portals: None,
    }
}

/// (Its port is one that nothing answers on.)
fn app(system: System) -> App {
    let empty = || Value::Object(Map::new());
    let builtin = serde_json::to_value(crate::config::Config::default()).unwrap();
    let layers = Layers { builtin, defaults: empty(), env: empty(), user: json!({ "listen": "127.0.0.1:1" }), flags: empty(), warnings: Vec::new() };
    App::new(layers, system, Source::None).unwrap()
}

fn press(app: &mut App, code: KeyCode) -> Option<Outcome> {
    app.key(KeyEvent::new(code, KeyModifiers::NONE))
}

fn write(app: &mut App, text: &str) {
    for c in text.chars() {
        press(app, KeyCode::Char(c));
    }
}

/// Go to an item by its title, and press Enter.
fn open(app: &mut App, title: &str) {
    let found = app.sections.iter().enumerate().find_map(|(s, sec)| Some((s, sec.items.iter().position(|i| i.title == title)?)));
    (app.section, app.item) = found.unwrap_or_else(|| panic!("no item {title}"));
    app.in_items = true;
    press(app, KeyCode::Enter);
}

/// Type a new value over the one there.
fn enter(app: &mut App, title: &str, text: &str) {
    open(app, title);
    app.key(KeyEvent::new(KeyCode::Char('u'), KeyModifiers::CONTROL));
    write(app, text);
    press(app, KeyCode::Enter);
}

fn save(app: &mut App) -> (Plan, String) {
    press(app, KeyCode::Char('s'));
    let Some(Popup::Review { lines, .. }) = &app.popup else { panic!("no review: {}", app.message) };
    let review = lines.join("\n");
    match press(app, KeyCode::Enter) {
        Some(Outcome::Save(plan)) => (*plan, review),
        _ => panic!("not saved"),
    }
}

fn commands(plan: &Plan) -> Vec<String> {
    plan.steps.iter().map(|s| s.text(Some("sudo"))).collect()
}

#[test]
fn what_it_sets_up() {
    let mut a = app(system());
    enter(&mut a, "Address and port", "0.0.0.0:9000");
    enter(&mut a, "Apps to start", "foot, firefox --new-window");
    open(&mut a, "Open the port in the firewall");
    open(&mut a, "Connect this computer");
    open(&mut a, "Open WebDE over Tailscale");
    open(&mut a, "Start WebDE");
    press(&mut a, KeyCode::Down);
    press(&mut a, KeyCode::Down);
    press(&mut a, KeyCode::Enter);
    open(&mut a, "WebDE password");
    write(&mut a, "correct horse");
    press(&mut a, KeyCode::Enter);
    write(&mut a, "correct horse");
    press(&mut a, KeyCode::Enter);

    let (plan, review) = save(&mut a);
    assert_eq!(plan.patch, json!({ "listen": "0.0.0.0:9000", "apps": ["foot", "firefox --new-window"], "networks": ["tailscale0"] }));
    assert_eq!(plan.password.as_deref(), Some("correct horse"));
    assert_eq!(commands(&plan), ["sudo ufw allow 9000/tcp", "sudo tailscale set --operator=ana", "sudo tailscale login", "sudo systemctl enable --now webde@ana"]);
    assert!(commands(&plan).iter().all(|c| review.contains(c)), "each is shown first: {review}");
    assert!(review.contains(r#"listen: "127.0.0.1:1" → "0.0.0.0:9000""#), "{review}");
    assert!(!review.contains("correct horse") && !review.contains("no WebDE password"), "{review}");
}

#[test]
fn from_one_service_to_the_other() {
    let mut a = app(System { mode: Mode::Service, active: true, ..system() });
    enter(&mut a, "Frame rate limit", "30");
    assert_eq!(commands(&a.plan()), ["sudo systemctl restart webde@ana"], "for the setting to apply");
    open(&mut a, "Start WebDE");
    press(&mut a, KeyCode::Up);
    press(&mut a, KeyCode::Enter);
    open(&mut a, "Keep running after you log out");
    assert_eq!(commands(&a.plan()), ["loginctl enable-linger ana", "sudo systemctl disable --now webde@ana", "systemctl --user enable --now webde"]);
}

#[test]
fn a_service_that_isnt_there_cant_be_chosen() {
    let mut a = app(System { no_service: Some("Not installed.".into()), ..system() });
    open(&mut a, "Start WebDE");
    press(&mut a, KeyCode::Up);
    press(&mut a, KeyCode::Enter);
    assert_eq!(a.message, "Not installed.");
    assert!(!a.has_changes());
}

#[test]
fn wrong_values_are_refused() {
    let mut a = app(system());
    for (title, text) in [("Address and port", "localhost"), ("Frame rate limit", "fast"), ("assistants.wait_secs", "\"long\"")] {
        enter(&mut a, title, text);
        assert!(matches!(&a.popup, Some(Popup::Edit { error, .. }) if !error.is_empty()), "{title}: {text}");
        press(&mut a, KeyCode::Esc);
    }
    open(&mut a, "WebDE password");
    write(&mut a, "short");
    press(&mut a, KeyCode::Enter);
    assert!(matches!(&a.popup, Some(Popup::Password { first: None, error, .. }) if !error.is_empty()));
    press(&mut a, KeyCode::Esc);
    assert!(!a.has_changes());
}

#[test]
fn a_change_taken_back_is_none() {
    let mut a = app(system());
    open(&mut a, "HTTPS");
    assert!(a.has_changes());
    open(&mut a, "HTTPS");
    assert!(!a.has_changes());
    enter(&mut a, "Address and port", "");
    assert_eq!(a.plan().patch, json!({ "listen": null }), "empty: the default");
    assert!(press(&mut a, KeyCode::Char('q')).is_none(), "it asks first");
    assert!(matches!(press(&mut a, KeyCode::Char('y')), Some(Outcome::Quit)));
}

#[test]
fn nixos_is_set_up_in_its_configuration() {
    let mut a = app(System { nixos: true, ..system() });
    for title in ["Start WebDE", "Open the port in the firewall", "Connect this computer", "Game controllers"] {
        open(&mut a, title);
        assert!(a.message.contains("services.webde."), "{title}: {}", a.message);
    }
    open(&mut a, "HTTPS");
    assert!(a.has_changes(), "settings can still be changed");
}

/// Every setting can be reached, and every item draws, with its popup.
#[test]
fn everything_is_in_it_and_draws() {
    let mut a = app(system());
    let mut names = Vec::new();
    settings::leaves(&a.layers.builtin, "", &mut names);
    let paths: Vec<String> = a.sections.iter().flat_map(|s| &s.items).map(|i| i.path.clone()).collect();
    assert_eq!(names.iter().filter(|n| !paths.contains(n)).collect::<Vec<_>>(), Vec::<&String>::new());

    let mut terminal = ratatui::Terminal::new(ratatui::backend::TestBackend::new(80, 24)).unwrap();
    for title in a.sections.iter().flat_map(|s| &s.items).map(|i| i.title.clone()).collect::<Vec<_>>() {
        open(&mut a, &title);
        terminal.draw(|f| draw::draw(f, &mut a)).unwrap();
        let screen = terminal.backend().to_string();
        assert!(screen.contains(title.as_str()), "{title}:\n{screen}");
        press(&mut a, KeyCode::Esc);
    }
    press(&mut a, KeyCode::Char('s'));
    for size in [(20, 5), (60, 16), (200, 60)] {
        let mut terminal = ratatui::Terminal::new(ratatui::backend::TestBackend::new(size.0, size.1)).unwrap();
        terminal.draw(|f| draw::draw(f, &mut a)).unwrap();
    }
}
