// Unit tests of the settings layers: merging, sources, deployment
// settings, changes from Settings, the stored file and its migration.

use super::*;
use crate::config::{Quality, Resize};
use serde_json::json;

fn layers(defaults: Value, env: Value, user: Value, flags: Value) -> Layers {
    Layers {
        builtin: serde_json::to_value(Config::default()).unwrap(),
        defaults,
        env,
        user,
        flags,
        warnings: Vec::new(),
    }
}

fn temp_dir(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("webde-settings-test-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

#[test]
fn the_old_lossless_reads_as_best() {
    let l = layers(json!({}), json!({}), json!({"stream": {"quality": "lossless"}}), json!({}));
    assert_eq!(l.config().unwrap().stream.quality, Quality::Best);
}

#[test]
fn only_a_missing_file_is_no_choices() {
    let d = temp_dir("unreachable");
    assert_eq!(read_user(&d.join("config.toml")).unwrap(), json!({}));
    assert_eq!(read_user(&d.join("no folder/config.toml")).unwrap(), json!({}));
    // There, but leading nowhere; and behind something that's no folder.
    std::os::unix::fs::symlink(d.join("gone"), d.join("link.toml")).unwrap();
    assert!(read_user(&d.join("link.toml")).is_err());
    std::fs::write(d.join("file"), "").unwrap();
    assert!(read_user(&d.join("file/config.toml")).is_err());
    std::fs::remove_dir_all(&d).unwrap();
}

#[test]
fn trees() {
    let mut a = json!({"a": 1, "o": {"x": 1, "y": 2}, "l": [1, 2]});
    merge(&mut a, &json!({"o": {"y": 3}, "l": [9]}));
    assert_eq!(a, json!({"a": 1, "o": {"x": 1, "y": 3}, "l": [9]}));
    // Only differences stay; equal lists go, changed ones stay whole.
    let base = json!({"a": 1, "o": {"x": 1, "y": 2}, "l": [1, 2]});
    assert_eq!(prune(&json!({"a": 1, "o": {"x": 1, "y": 5}, "l": [1, 2]}), &base), Some(json!({"o": {"y": 5}})));
    assert_eq!(prune(&json!({"a": 1, "l": [1]}), &base), Some(json!({"l": [1]})));
    assert_eq!(prune(&json!({"a": 1, "o": {}}), &base), None);
    assert_eq!(prune(&json!({"a": null}), &base), None);
    let mut t = json!({"o": {"x": 1, "y": 2}, "k": 1});
    merge_patch(&mut t, &json!({"o": {"x": null, "z": 3}, "k": null}));
    assert_eq!(t, json!({"o": {"y": 2, "z": 3}}));
    let mut paths = Vec::new();
    leaves(&json!({"a": 1, "o": {"x": [1], "y": {}}}), "", &mut paths);
    assert_eq!(paths, vec!["a", "o.x", "o.y"]);
}

#[test]
fn layers_in_order() {
    let l = layers(
        json!({"stream": {"max_fps": 30, "max_kbps": 5000}}),
        json!({"stream": {"quality": "low", "max_kbps": 6000}}),
        json!({"stream": {"max_fps": 45, "quality": "high"}}),
        json!({"stream": {"max_fps": 20}}),
    );
    let c = l.config().unwrap();
    assert_eq!(c.stream.max_fps, 20);
    assert_eq!(c.stream.quality, Quality::High);
    assert_eq!(c.stream.max_kbps, 6000);
    assert_eq!(l.source("stream.max_fps"), Source::Flag);
    assert_eq!(l.source("stream.quality"), Source::User);
    assert_eq!(l.source("stream.max_kbps"), Source::Env);
    assert_eq!(l.source("stream.video"), Source::Builtin);
    let sources = l.sources();
    assert_eq!(sources.get("stream.max_fps"), Some(&Source::Flag));
    assert_eq!(sources.get("listen"), Some(&Source::Builtin));
    // Reset goes back to the system's defaults, not the built-in ones.
    let d = l.system_config().unwrap();
    assert_eq!((d.stream.max_fps, d.stream.quality, d.stream.max_kbps), (30, Quality::Low, 6000));
}

#[test]
fn deployment_settings() {
    // Set by the system: config.toml's value doesn't count, and Settings
    // can't change it.
    let l = layers(json!({}), json!({"listen": "0.0.0.0:9000"}), json!({"listen": "127.0.0.1:1"}), json!({}));
    assert_eq!(l.config().unwrap().listen, "0.0.0.0:9000");
    assert_eq!(l.source("listen"), Source::Env);
    assert_eq!(l.locked(), vec!["listen"]);
    assert!(l.patched_user(&json!({"listen": "127.0.0.1:2"})).unwrap_err().ends_with("is set by the system"));
    // A flag still wins, for that run.
    let l = layers(json!({}), json!({"listen": "0.0.0.0:9000"}), json!({}), json!({"listen": "127.0.0.1:7"}));
    assert_eq!(l.config().unwrap().listen, "127.0.0.1:7");
    // Not set by the system: yours.
    let l = layers(json!({}), json!({}), json!({"listen": "127.0.0.1:1"}), json!({}));
    assert_eq!(l.config().unwrap().listen, "127.0.0.1:1");
    assert!(l.locked().is_empty());
    let u = l.patched_user(&json!({"listen": "127.0.0.1:3"})).unwrap();
    assert_eq!(u, json!({"listen": "127.0.0.1:3"}));
}

#[test]
fn changes_from_settings() {
    let l = layers(json!({"stream": {"max_fps": 30}}), json!({}), json!({"stream": {"max_fps": 45}, "log_level": "debug"}), json!({}));
    // The system's default: nothing of yours left to keep.
    assert_eq!(l.patched_user(&json!({"stream": {"max_fps": 30}})).unwrap(), json!({"log_level": "debug"}));
    // Null: back to the default.
    assert_eq!(l.patched_user(&json!({"log_level": null})).unwrap(), json!({"stream": {"max_fps": 45}}));
    // A list is replaced whole.
    let u = l.patched_user(&json!({"apps": ["foot"]})).unwrap();
    assert_eq!(u["apps"], json!(["foot"]));
    // Refused: unknown settings, wrong types, the shell's.
    assert!(l.patched_user(&json!({"stream": {"nope": 1}})).unwrap_err().contains("no such setting"));
    assert!(l.patched_user(&json!({"stream": {"max_fps": "fast"}})).is_err());
    assert!(l.patched_user(&json!({"shell": {"theme": {}}})).is_err());
    assert!(l.patched_user(&json!({"shells": {"mine": {"x": 1}}})).is_err());
    // Optional settings exist although the built-in layer lacks them.
    assert!(l.patched_user(&json!({"password_file": "/run/secret"})).is_ok());
}

#[test]
fn values_and_names() {
    assert_eq!(parse_value("30"), json!(30));
    assert_eq!(parse_value("true"), json!(true));
    assert_eq!(parse_value("#ff0000"), json!("#ff0000"));
    assert_eq!(parse_value("0.0.0.0:8080"), json!("0.0.0.0:8080"));
    assert_eq!(parse_value(r#"["a", "b"]"#), json!(["a", "b"]));
    assert_eq!(parse_value(r#""quoted""#), json!("quoted"));
    assert_eq!(parse_value("two words"), json!("two words"));
    assert_eq!(env_path("WEBDE__STREAM__MAX_FPS").as_deref(), Some("stream.max_fps"));
    assert_eq!(env_path("WEBDE__SHELL__THEME__titleAlign").as_deref(), Some("shell.theme.titleAlign"));
    assert_eq!(env_path("WEBDE__LISTEN").as_deref(), Some("listen"));
    assert_eq!(env_path("WEBDE__"), None);
    assert_eq!(env_path("WEBDE__A____B"), None);
    assert_eq!(env_path("WEBDE_QUALITY"), None);
}

#[test]
fn flags_and_environment() {
    // Options given on the command line are flags; the same options set
    // through their environment variable are system defaults.
    let cli = Cli {
        max_fps: Some(30),
        quality: Some(Quality::Low),
        resize: Some(Resize::Pause),
        set: vec!["stream.max_kbps=2000".into(), "session.dbus_forward=[\"a\"]".into()],
        from_command_line: vec!["max_fps".into(), "resize".into()],
        ..Default::default()
    };
    let l = Layers::load_system(&cli).unwrap();
    assert_eq!(l.flags["stream"]["max_fps"], json!(30));
    assert_eq!(l.flags["stream"]["resize"], json!("pause"));
    assert_eq!(l.flags["stream"]["max_kbps"], json!(2000));
    assert_eq!(l.flags["session"]["dbus_forward"], json!(["a"]));
    assert_eq!(l.env["stream"]["quality"], json!("low"));
    let c = l.config().unwrap();
    assert_eq!((c.stream.max_fps, c.stream.max_kbps, c.stream.quality), (30, 2000, Quality::Low));
    for bad in ["stream.nope=1", "shell.theme.accent=red", "shells.mine.x=1", "no-equals-sign"] {
        let cli = Cli { set: vec![bad.into()], ..Default::default() };
        assert!(Layers::load_system(&cli).is_err(), "{bad}");
    }
}

#[test]
fn shell_defaults() {
    let l = layers(
        json!({"shell": {"theme": {"accent": "red", "dark": false}}, "shells": {"mine": {"dock": "left"}}}),
        json!({"shell": {"theme": {"dark": true}}, "shells": {"mine": {"size": 3}}}),
        json!({}),
        json!({}),
    );
    assert_eq!(l.shell_defaults(None), json!({"theme": {"accent": "red", "dark": true}}));
    // Other shells have their own table, kept apart from the default shell's.
    assert_eq!(l.shell_defaults(Some("mine")), json!({"dock": "left", "size": 3}));
    assert_eq!(l.shell_defaults(Some("other")), json!({}));
    // Not settings of the server's: they don't get in its way.
    assert!(l.config().is_ok());
    assert!(!l.sources().keys().any(|k| k.starts_with("shell")));
}

#[test]
fn shell_ids() {
    for good in ["mine", "my-shell", "s2", "a_b"] {
        assert!(valid_shell_id(good), "{good}");
    }
    for bad in ["", "Mine", "2s", "-x", "a/b", "a.b", "..", &"x".repeat(41)] {
        assert!(!valid_shell_id(bad), "{bad}");
    }
}

#[test]
fn stored_file() {
    let dir = temp_dir("file");
    let path = dir.join("config.toml");
    assert_eq!(read_user(&path).unwrap(), json!({}));
    // A table before plain values, as JSON orders keys.
    let user = json!({"apps": ["foot"], "kiosk": {"outputs": [{"name": "HDMI-A-1", "scale": 1.5}]}, "listen": "0.0.0.0:1", "stream": {"max_fps": 30}});
    write_user(&path, &user).unwrap();
    let text = std::fs::read_to_string(&path).unwrap();
    assert!(text.starts_with(HEADER));
    assert_eq!(read_user(&path).unwrap(), user);
    // Nothing to write.
    write_user(&path, &json!({})).unwrap();
    assert_eq!(read_user(&path).unwrap(), json!({}));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn migration() {
    let dir = temp_dir("migrate");
    let path = dir.join("config.toml");
    // As older versions wrote it: every setting.
    let mut old = Config::default();
    old.stream.max_fps = 30;
    old.kiosk.keyboard.repeat_rate = 50;
    std::fs::write(&path, format!("{OLD_HEADER}\n{}", toml::to_string_pretty(&old).unwrap())).unwrap();
    assert!(migrate(&path).unwrap());
    assert_eq!(read_user(&path).unwrap(), json!({"stream": {"max_fps": 30}, "kiosk": {"keyboard": {"repeat_rate": 50}}}));
    assert!(std::fs::read_to_string(backup_path(&path)).unwrap().starts_with(OLD_HEADER));
    // Once.
    assert!(!migrate(&path).unwrap());
    // A file without the old header (written by hand, or already new) is
    // left alone.
    std::fs::write(&path, "listen = \"127.0.0.1:8080\"\n").unwrap();
    assert!(!migrate(&path).unwrap());
    assert!(!migrate(&dir.join("missing.toml")).unwrap());
    let _ = std::fs::remove_dir_all(&dir);
}
