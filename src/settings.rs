//! Settings in layers, lowest first:
//!
//! 1. built-in: `Config::default()` (config.rs);
//! 2. system defaults: the defaults file (`--defaults`, `WEBDE_DEFAULTS`;
//!    the Nix module writes it from `services.webde.settings`), then
//!    environment variables: the named ones (`WEBDE_QUALITY`…) and any
//!    setting by its path (`WEBDE__STREAM__MAX_FPS`);
//! 3. your choices: config.toml, holding only what differs from the
//!    defaults (Settings writes it; it can be edited by hand);
//! 4. options on the command line (`--max-fps`, `--set stream.max_fps=30`),
//!    for that run.
//!
//! Deployment settings (`DEPLOYMENT`) the system sets can't be changed in
//! config.toml or Settings: the login session and services rely on them.
//!
//! The shell's settings (`shell.…`: theme, bars, desktop) take system
//! defaults the same way; the page has their built-in defaults and
//! shell.json holds your changes (see api/system.rs).
//!
//! Layers are JSON trees: objects merge key by key, anything else
//! (including lists) replaces what's below.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::{Map, Value};

use crate::config::{Cli, Config, expand};

/// Settings that, once the system sets them, only the system changes.
pub const DEPLOYMENT: &[&str] = &["listen", "networks", "tls", "tls_cert", "tls_key", "password_file", "password_hash", "shell_dir"];

/// Settings that are absent unless set (not in the built-in layer).
const OPTIONAL: &[&str] = &["password_file", "password_hash", "shell_dir"];

/// The shells' settings, which are the page's business: `[shell]` for the
/// default shell, `[shells.<id>]` for others (see docs/SHELLS.md).
const SHELL_TABLES: &[&str] = &["shell", "shells"];

fn is_shell_path(path: &str) -> bool {
    SHELL_TABLES.iter().any(|t| path == *t || path.strip_prefix(t).is_some_and(|r| r.starts_with('.')))
}

/// A shell's id, as in `shell-<id>.json`: small letters, digits, `-` and
/// `_`, up to 40, starting with a letter.
pub fn valid_shell_id(id: &str) -> bool {
    id.len() <= 40
        && id.starts_with(|c: char| c.is_ascii_lowercase())
        && id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
}

fn remove_shells(v: &mut Value) {
    for t in SHELL_TABLES {
        remove(v, t);
    }
}

/// Environment variables naming a setting by its path:
/// `WEBDE__STREAM__MAX_FPS` is `stream.max_fps`.
const ENV_PREFIX: &str = "WEBDE__";

/// The first line of config.toml as Settings writes it.
const HEADER: &str = "# WebDE settings: only what was changed; everything else follows the defaults.\n";
/// How older versions began config.toml, which then held every setting.
const OLD_HEADER: &str = "# WebDE settings (also editable in the settings menu)";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Builtin,
    /// The defaults file.
    Defaults,
    /// An environment variable.
    Env,
    /// config.toml (Settings).
    User,
    /// The command line.
    Flag,
}

#[derive(Clone, Debug)]
pub struct Layers {
    pub builtin: Value,
    pub defaults: Value,
    pub env: Value,
    pub user: Value,
    pub flags: Value,
    /// Unknown settings found while loading (logged by the server).
    pub warnings: Vec<String>,
}

// ------------------------------------------------------------ JSON trees

/// `over` on top of `base`.
pub fn merge(base: &mut Value, over: &Value) {
    match (base, over) {
        (Value::Object(b), Value::Object(o)) => {
            for (k, v) in o {
                match b.get_mut(k) {
                    Some(bv) => merge(bv, v),
                    None => {
                        b.insert(k.clone(), v.clone());
                    }
                }
            }
        }
        (b, o) => *b = o.clone(),
    }
}

/// What in `v` differs from `base` (None: nothing). Nulls are dropped.
pub fn prune(v: &Value, base: &Value) -> Option<Value> {
    match (v, base) {
        (Value::Null, _) => None,
        (Value::Object(o), Value::Object(b)) => {
            let m: Map<String, Value> = o
                .iter()
                .filter_map(|(k, cv)| match b.get(k) {
                    Some(bv) => prune(cv, bv).map(|p| (k.clone(), p)),
                    None => prune(cv, &Value::Null).map(|p| (k.clone(), p)),
                })
                .collect();
            (!m.is_empty()).then_some(Value::Object(m))
        }
        (Value::Object(o), _) => {
            // Nothing below to compare with: keep it, without nulls.
            let m: Map<String, Value> = o.iter().filter_map(|(k, cv)| prune(cv, &Value::Null).map(|p| (k.clone(), p))).collect();
            (!m.is_empty()).then_some(Value::Object(m))
        }
        _ if v == base => None,
        _ => Some(v.clone()),
    }
}

/// JSON merge patch (RFC 7386): null removes a key.
pub fn merge_patch(target: &mut Value, patch: &Value) {
    let Value::Object(p) = patch else {
        *target = patch.clone();
        return;
    };
    if !target.is_object() {
        *target = Value::Object(Map::new());
    }
    let t = target.as_object_mut().expect("made an object above");
    for (k, v) in p {
        if v.is_null() {
            t.remove(k);
        } else {
            merge_patch(t.entry(k.clone()).or_insert(Value::Null), v);
        }
    }
}

/// The value at a dotted path.
pub fn get<'a>(v: &'a Value, path: &str) -> Option<&'a Value> {
    path.split('.').try_fold(v, |v, k| v.as_object()?.get(k))
}

/// Set a dotted path, making the objects on the way.
fn set(v: &mut Value, path: &str, value: Value) {
    let mut cur = v;
    for k in path.split('.') {
        if !cur.is_object() {
            *cur = Value::Object(Map::new());
        }
        cur = cur.as_object_mut().expect("made an object above").entry(k.to_string()).or_insert(Value::Null);
    }
    *cur = value;
}

/// Remove a dotted path (and objects it leaves empty).
fn remove(v: &mut Value, path: &str) {
    let (head, rest) = path.split_once('.').map_or((path, None), |(h, r)| (h, Some(r)));
    let Some(o) = v.as_object_mut() else { return };
    match rest {
        None => {
            o.remove(head);
        }
        Some(rest) => {
            if let Some(child) = o.get_mut(head) {
                remove(child, rest);
                if child.as_object().is_some_and(|c| c.is_empty()) {
                    o.remove(head);
                }
            }
        }
    }
}

/// Dotted paths of the values (not objects) in a tree.
pub fn leaves(v: &Value, prefix: &str, out: &mut Vec<String>) {
    match v {
        Value::Object(o) if !o.is_empty() || prefix.is_empty() => {
            for (k, cv) in o {
                let path = if prefix.is_empty() { k.clone() } else { format!("{prefix}.{k}") };
                leaves(cv, &path, out);
            }
        }
        _ => out.push(prefix.to_string()),
    }
}

/// Settings in `layer` that don't exist (the shell's are the page's
/// business and aren't checked).
fn unknown(layer: &Value, builtin: &Value, prefix: &str, out: &mut Vec<String>) {
    let Value::Object(o) = layer else { return };
    for (k, v) in o {
        let path = if prefix.is_empty() { k.clone() } else { format!("{prefix}.{k}") };
        if SHELL_TABLES.contains(&path.as_str()) {
            continue;
        }
        match builtin.get(k) {
            Some(b @ Value::Object(_)) if v.is_object() => unknown(v, b, &path, out),
            Some(_) => {}
            None if OPTIONAL.contains(&path.as_str()) => {}
            None => out.push(path),
        }
    }
}

/// A value as written in an environment variable or `--set`: TOML
/// (`30`, `true`, `["a", "b"]`, `"text"`), or else the text as it is.
pub fn parse_value(raw: &str) -> Value {
    toml::from_str::<toml::Table>(&format!("v = {raw}"))
        .ok()
        .and_then(|mut t| t.remove("v"))
        .and_then(|v| serde_json::to_value(v).ok())
        .unwrap_or_else(|| Value::String(raw.to_string()))
}

/// `WEBDE__STREAM__MAX_FPS` → `stream.max_fps`. A part written in capitals
/// is lowercased; others are kept (the shell's names: `THEME__titleAlign`).
fn env_path(name: &str) -> Option<String> {
    let rest = name.strip_prefix(ENV_PREFIX)?;
    let parts: Vec<String> = rest
        .split("__")
        .map(|p| if p.chars().any(|c| c.is_ascii_lowercase()) { p.to_string() } else { p.to_ascii_lowercase() })
        .collect();
    (!parts.iter().any(|p| p.is_empty())).then(|| parts.join("."))
}

// ------------------------------------------------------------ files

fn read_toml(path: &Path) -> Result<Value, String> {
    let text = std::fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let table: toml::Table = toml::from_str(&text).map_err(|e| format!("{}: {e}", path.display()))?;
    serde_json::to_value(table).map_err(|e| format!("{}: {e}", path.display()))
}

/// Your choices (config.toml); none if there's no file. (One that's there
/// but can't be reached, in a folder without permission or a link leading
/// nowhere, is an error: its choices may be about who comes in.)
pub fn read_user(path: &Path) -> Result<Value, String> {
    match std::fs::symlink_metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Value::Object(Map::new())),
        _ => read_toml(path),
    }
}

/// Save your choices (only differences, so no nulls).
pub fn write_user(path: &Path, user: &Value) -> std::io::Result<()> {
    let table = toml::Value::try_from(user).map_err(std::io::Error::other)?;
    let text = toml::to_string_pretty(&table).map_err(std::io::Error::other)?;
    // (It may have the password's hash in it.)
    crate::login::access::write_private(path, format!("{HEADER}{text}").as_bytes())
}

/// Once: a config.toml from an older version held every setting, so none
/// of the system's defaults could apply. Keep only what differs from the
/// built-in defaults (the old file stays as config.toml.bak).
pub fn migrate(path: &Path) -> Result<bool, String> {
    let Ok(text) = std::fs::read_to_string(path) else { return Ok(false) };
    if !text.starts_with(OLD_HEADER) {
        return Ok(false);
    }
    let user = read_user(path)?;
    let builtin = serde_json::to_value(Config::default()).expect("settings are plain values");
    let kept = prune(&user, &builtin).unwrap_or_else(|| Value::Object(Map::new()));
    let bak = backup_path(path);
    std::fs::copy(path, &bak).map_err(|e| format!("{}: {e}", bak.display()))?;
    write_user(path, &kept).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(true)
}

// ------------------------------------------------------------ layers

/// The default shell's settings: the system's, with yours (shell.json, next
/// to the config file) over them. Without the built-in ones, which its page has.
pub fn shell_settings(cli: &Cli) -> Value {
    let mut all = Layers::load_system(cli).map(|l| l.shell_defaults(None)).unwrap_or_else(|_| Value::Object(Map::new()));
    let user = std::fs::read(cli.config_path().with_file_name("shell.json")).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok());
    if let Some(user) = user.filter(Value::is_object) {
        merge(&mut all, &user);
    }
    all
}

impl Layers {
    /// All layers, from the files, environment and command line.
    pub fn load(cli: &Cli) -> Result<Layers, String> {
        let mut l = Layers::load_system(cli)?;
        l.user = read_user(&cli.config_path())?;
        let mut unknown_user = Vec::new();
        unknown(&l.user, &l.builtin, "", &mut unknown_user);
        for k in unknown_user {
            l.warnings.push(format!("{}: unknown setting {k:?} (ignored)", cli.config_path().display()));
        }
        Ok(l)
    }

    /// The layers without your choices (when config.toml can't be read).
    pub fn load_system(cli: &Cli) -> Result<Layers, String> {
        let builtin = serde_json::to_value(Config::default()).expect("settings are plain values");
        let mut warnings = Vec::new();
        let defaults = match &cli.defaults {
            Some(p) => read_toml(&expand(p.clone()))?,
            None => Value::Object(Map::new()),
        };
        let mut found = Vec::new();
        unknown(&defaults, &builtin, "", &mut found);
        for k in found.drain(..) {
            warnings.push(format!("defaults file: unknown setting {k:?} (ignored)"));
        }

        let mut env = Value::Object(Map::new());
        let mut flags = Value::Object(Map::new());
        // Older names: WEBDE_ADDR for WEBDE_LISTEN, WEBDE_NO_GPU=1.
        if cli.listen.is_none()
            && let Ok(addr) = std::env::var("WEBDE_ADDR") {
            set(&mut env, "listen", Value::String(addr));
        }
        if cli.gpu.is_none() && std::env::var_os("WEBDE_NO_GPU").is_some() {
            set(&mut env, "session.gpu", Value::Bool(false));
        }
        for (id, path, v) in cli.named() {
            let layer = if cli.from_command_line.iter().any(|c| c == id) { &mut flags } else { &mut env };
            set(layer, path, v);
        }
        let mut vars: Vec<(String, String)> = std::env::vars().filter(|(k, _)| k.starts_with(ENV_PREFIX)).collect();
        vars.sort();
        for (name, raw) in vars {
            match env_path(&name) {
                Some(path) => set(&mut env, &path, parse_value(&raw)),
                None => warnings.push(format!("{name}: not a setting's name (ignored)")),
            }
        }
        let mut env_unknown = Vec::new();
        unknown(&env, &builtin, "", &mut env_unknown);
        for k in env_unknown {
            warnings.push(format!("environment: unknown setting {k:?} (ignored)"));
            remove(&mut env, &k);
        }
        for item in &cli.set {
            let (path, raw) = item.split_once('=').ok_or_else(|| format!("--set {item}: expected KEY=VALUE"))?;
            let path = path.trim();
            if is_shell_path(path) {
                return Err(format!("--set {path}: the shells' settings take defaults from the defaults file or WEBDE__SHELL__… variables, not the command line"));
            }
            set(&mut flags, path, parse_value(raw.trim()));
        }
        unknown(&flags, &builtin, "", &mut found);
        if let Some(k) = found.first() {
            return Err(format!("--set {k}: no such setting"));
        }
        Ok(Layers { builtin, defaults, env, user: Value::Object(Map::new()), flags, warnings })
    }

    /// Deployment settings the system sets.
    pub fn locked(&self) -> Vec<&'static str> {
        DEPLOYMENT.iter().copied().filter(|k| get(&self.defaults, k).is_some() || get(&self.env, k).is_some()).collect()
    }

    /// Your choices that count (not the locked ones).
    fn user_counted(&self) -> Value {
        let mut u = self.user.clone();
        for k in self.locked() {
            remove(&mut u, k);
        }
        u
    }

    /// The system's defaults: built-in, defaults file, environment.
    pub fn system(&self) -> Value {
        let mut v = self.builtin.clone();
        merge(&mut v, &self.defaults);
        merge(&mut v, &self.env);
        remove_shells(&mut v);
        v
    }

    /// Every layer combined.
    fn merged(&self) -> Value {
        let mut v = self.system();
        merge(&mut v, &self.user_counted());
        merge(&mut v, &self.flags);
        remove_shells(&mut v);
        v
    }

    /// The settings in effect.
    pub fn config(&self) -> Result<Config, String> {
        to_config(self.merged()).map_err(|e| {
            // Say which layer has the bad value.
            for (name, layer) in [("defaults file", &self.defaults), ("environment", &self.env), ("config.toml", &self.user), ("command line", &self.flags)] {
                let mut v = self.builtin.clone();
                merge(&mut v, layer);
                remove_shells(&mut v);
                if let Err(e) = to_config(v) {
                    return format!("{name}: {e}");
                }
            }
            e
        })
    }

    /// The system's defaults as settings (what Reset goes back to).
    pub fn system_config(&self) -> Result<Config, String> {
        to_config(self.system())
    }

    /// Where a setting's value comes from.
    pub fn source(&self, path: &str) -> Source {
        if get(&self.flags, path).is_some() {
            Source::Flag
        } else if get(&self.user, path).is_some() && !self.locked().contains(&path) {
            Source::User
        } else if get(&self.env, path).is_some() {
            Source::Env
        } else if get(&self.defaults, path).is_some() {
            Source::Defaults
        } else {
            Source::Builtin
        }
    }

    /// The source of every setting in effect.
    pub fn sources(&self) -> BTreeMap<String, Source> {
        let mut paths = Vec::new();
        leaves(&self.merged(), "", &mut paths);
        paths.into_iter().map(|p| {
            let s = self.source(&p);
            (p, s)
        }).collect()
    }

    /// A shell's system defaults (the defaults file, then environment):
    /// `[shell]` for the default shell (no id), `[shells.<id>]` for others.
    pub fn shell_defaults(&self, id: Option<&str>) -> Value {
        let mut v = Value::Object(Map::new());
        for layer in [&self.defaults, &self.env] {
            let table = match id {
                None => layer.get("shell"),
                Some(id) => layer.get("shells").and_then(|s| s.get(id)),
            };
            if let Some(s) = table {
                merge(&mut v, s);
            }
        }
        v
    }

    /// Your choices after a change from Settings (a merge patch: null
    /// goes back to the default), keeping only what differs from the
    /// system's defaults. Refused for locked or unknown settings, and for
    /// values the settings can't take.
    pub fn patched_user(&self, patch: &Value) -> Result<Value, String> {
        let mut paths = Vec::new();
        leaves(patch, "", &mut paths);
        let locked = self.locked();
        if let Some(p) = paths.iter().find(|p| locked.iter().any(|k| *p == k || p.starts_with(&format!("{k}.")))) {
            return Err(format!("{p} is set by the system"));
        }
        if paths.iter().any(|p| is_shell_path(p)) {
            return Err("the shell's settings are saved through /api/shell".into());
        }
        let mut bad = Vec::new();
        unknown(patch, &self.builtin, "", &mut bad);
        if let Some(k) = bad.first() {
            return Err(format!("{k}: no such setting"));
        }
        let mut user = self.user.clone();
        merge_patch(&mut user, patch);
        let user = prune(&user, &self.system()).unwrap_or_else(|| Value::Object(Map::new()));
        let check = Layers { user: user.clone(), ..self.clone() };
        check.config()?;
        Ok(user)
    }
}

/// Settings from a merged tree, made consistent.
fn to_config(v: Value) -> Result<Config, String> {
    let mut c: Config = serde_json::from_value(v).map_err(|e| e.to_string())?;
    normalise(&mut c);
    Ok(c)
}

/// Paths expanded (`~`), names lowercased, numbers within their range.
fn normalise(c: &mut Config) {
    c.tls_cert = c.tls_cert.take().map(expand);
    c.tls_key = c.tls_key.take().map(expand);
    c.password_file = c.password_file.take().map(expand);
    c.shell_dir = c.shell_dir.take().map(expand);
    c.session.drop_dir = expand(std::mem::take(&mut c.session.drop_dir));
    c.session.screenshot_dir = expand(std::mem::take(&mut c.session.screenshot_dir));
    c.session.render_node = c.session.render_node.take().map(expand);
    c.session.single_instance_apps = c.session.single_instance_apps.iter().map(|n| n.trim().to_lowercase()).filter(|n| !n.is_empty()).collect();
    c.stream.max_fps = c.stream.max_fps.clamp(1, 240);
    c.stream.resolution = if c.stream.resolution.is_finite() { c.stream.resolution.clamp(0.25, 1.0) } else { 1.0 };
    c.ticket_hours = c.ticket_hours.clamp(1, 24 * 30);
    c.lock_after_days = c.lock_after_days.clamp(1, 90);
    c.assistants.chat = c.assistants.chat.trim().into();
    c.assistants.instructions = c.assistants.instructions.trim().into();
    c.assistants.chat_folder = expand(std::mem::take(&mut c.assistants.chat_folder));
    c.assistants.wait_secs = c.assistants.wait_secs.min(60);
    c.assistants.expire_days = c.assistants.expire_days.clamp(1, 365);
    c.kiosk_lock_minutes = c.kiosk_lock_minutes.clamp(1, 24 * 60);
    if !crate::logging::LEVELS.contains(&c.log_level.as_str()) {
        c.log_level = "info".into();
    }
}

/// The path config.toml's backup takes when it's migrated.
pub fn backup_path(path: &Path) -> PathBuf {
    path.with_extension("toml.bak")
}

#[cfg(test)]
mod tests;
