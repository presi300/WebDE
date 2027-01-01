//! Settings (config, kiosk, shell), logs and reports, the polkit prompts,
//! the system monitor, installed apps and icons, cursors, restarting and
//! logging out.

use super::*;
use crate::login::access::{Kind, State};
use crate::server::shaders;

/// Page errors logged per `CLIENT_LOG_WINDOW`, from all tabs (a loop of
/// errors would otherwise fill the log).
const CLIENT_LOG_MAX: u32 = 30;
const CLIENT_LOG_WINDOW: Duration = Duration::from_secs(60);
/// The installed apps list is rebuilt at most this often.
const APPS_CACHE: Duration = Duration::from_secs(30);
/// The browser keeps a wallpaper this long, so previews and the desktop
/// don't load again all the time; a file that changed shows after that.
/// The browser shows the one it has for a month, and past an hour looks for a
/// newer one meanwhile, for the next time: over a slow connection what's shown
/// at once counts for more than a file replaced lately.
const WALLPAPER_CACHE: &str = "private, max-age=3600, stale-while-revalidate=2592000";
const ICON_CACHE: &str = "public, max-age=3600, stale-while-revalidate=2592000";
/// An SVG opened by itself is a page of WebDE's: it may run and load nothing.
const WALLPAPER_CSP: &str = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox";
/// Log out and restart wait this long first, so the answer reaches the page.
const ANSWER_FIRST: Duration = Duration::from_millis(300);
/// A long poll for login service changes answers after this at the latest
/// (under browsers' and proxies' idle timeouts).
const AUTH_WAIT: Duration = Duration::from_secs(25);

/// Whether to log another page error (`CLIENT_LOG_MAX` per window).
pub(super) fn client_log_allowed() -> bool {
    static WINDOW: Mutex<Option<(Instant, u32)>> = Mutex::new(None);
    let mut w = WINDOW.lock().unwrap();
    let now = Instant::now();
    let (start, n) = w.get_or_insert((now, 0));
    if now.duration_since(*start) > CLIENT_LOG_WINDOW {
        *start = now;
        *n = 0;
    }
    *n += 1;
    if *n == CLIENT_LOG_MAX + 1 {
        tracing::warn!(target: "webde::client", "more page errors this minute; not logging them");
    }
    *n <= CLIENT_LOG_MAX
}

pub(super) fn config_info(server: &Server) -> Result<Value, String> {
    let layers = Layers::load(&server.cli)?;
    Ok(json!({
        "path": server.config_path,
        "defaults_file": server.cli.defaults,
        // Your choices (config.toml).
        "user": layers.user,
        "effective": layers.config()?,
        // What Reset goes back to: the system's defaults.
        "defaults": layers.system_config()?,
        // Where each setting's value comes from (see settings.rs).
        "sources": layers.sources(),
        // Deployment settings the system sets: not changeable here.
        "locked": layers.locked(),
        "version": env!("CARGO_PKG_VERSION"),
        "build": crate::sessions::BUILD,
        "runtime_dir": server.dir,
        // Started as a login's desktop (webde-session): the shell offers to
        // log out.
        "logout": login_session().is_some(),
        // This machine's own screen shows WebDE (the login session's kiosk).
        "kiosk": kiosk::available(),
    }))
}

/// Change your choices (a merge patch) and save them.
/// Why a change would shut out the browser making it (over the tailnet,
/// by `tailnet_users` or turning `tailscale` off), if it would.
fn shuts_out(server: &Server, ctx: &Ctx, patch: &Value) -> Option<String> {
    let peer = ctx.peer.filter(|p| crate::server::tailscale::on_tailnet(*p))?;
    // A setting the change leaves out stays; null resets it to the default.
    let users: Vec<String> = match patch.get("tailnet_users") {
        Some(v) => serde_json::from_value(v.clone()).unwrap_or_default(),
        None => ctx.config.tailnet_users.clone(),
    };
    if users.is_empty() {
        return None;
    }
    let on = match patch.get("tailscale") {
        Some(Value::Bool(b)) => *b,
        // Reset: on, as by default.
        Some(Value::Null) => true,
        _ => ctx.config.tailscale,
    };
    let why = if !on { Err("WebDE’s use of Tailscale would be turned off, so WebDE couldn’t identify this browser".to_string()) } else { server.tailscale.admits(peer, &users) };
    why.err().map(|e| format!("That would shut out this browser: {e}."))
}

fn save_settings(server: &Server, patch: &Value) -> Result<(), (&'static str, String)> {
    let layers = Layers::load(&server.cli).map_err(|e| ("500 Internal Server Error", e))?;
    let user = layers.patched_user(patch).map_err(|e| {
        let status = if e.ends_with("is set by the system") { "409 Conflict" } else { "400 Bad Request" };
        (status, e)
    })?;
    settings::write_user(&server.config_path, &user).map_err(|e| ("500 Internal Server Error", e.to_string()))?;
    tracing::info!("settings saved to {}", server.config_path.display());
    if let Ok(config) = session_config(server) {
        server.chat.follow(&config);
    }
    Ok(())
}

/// Where a shell's settings are saved: shell.json for the default shell,
/// shell-<id>.json for others (the id checked by the caller).
fn shell_path(server: &Server, id: Option<&str>) -> PathBuf {
    server.config_path.with_file_name(match id {
        None => "shell.json".to_string(),
        Some(id) => format!("shell-{id}.json"),
    })
}

/// A shell's saved settings; none yet: `{}`. A file that isn't JSON is put
/// aside (and said so), as the next change would replace it.
fn read_shell(path: &std::path::Path) -> std::io::Result<Value> {
    let text = match std::fs::read(path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(json!({})),
        Err(e) => return Err(e),
    };
    match serde_json::from_slice::<Value>(&text) {
        Ok(v) if v.is_object() => Ok(v),
        r => {
            let aside = path.with_extension("json.damaged");
            std::fs::rename(path, &aside)?;
            tracing::error!("{} isn't a JSON object ({}): it's now {}, and the shell starts with the defaults", path.display(), r.err().map_or("something else".into(), |e| e.to_string()), aside.display());
            Ok(json!({}))
        }
    }
}

fn write_shell(path: &std::path::Path, old: &Value, new: &Value) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    // Once: shell.json from an older version held every setting (it has a
    // version number; changes alone don't).
    let bak = path.with_extension("json.bak");
    if old.get("version").is_some() && !bak.exists() {
        std::fs::copy(path, &bak)?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec(new)?)?;
    std::fs::rename(&tmp, path)
}

/// Which writing of a file this is, for a page to tell whether it has
/// changed since ("": there's none). Each makes a new file, so two at the
/// same moment (for the clock) differ, too.
fn saved_at(path: &std::path::Path) -> String {
    use std::os::unix::fs::MetadataExt;
    std::fs::metadata(path).map(|m| format!("{}.{}-{}", m.mtime(), m.mtime_nsec(), m.ino())).unwrap_or_default()
}

/// The same for the default shell's settings (every page hears of it with
/// the sessions).
pub(super) fn shell_saved(server: &Server) -> String {
    saved_at(&shell_path(server, None))
}

/// What of the default shell's settings a locked device gets, for its login
/// screen: `login`, and these of `theme`. Nothing else: it hasn't given the
/// password.
const LOGIN_THEME: [&str; 9] = ["accent", "animations", "clock", "fontFamily", "fontSize", "mode", "radius", "scheme", "wallpaper"];

/// The login screen's look, from the default shell's settings (the system's
/// and yours; the page has the built-in defaults).
fn login_look(server: &Server) -> Value {
    let all = settings::shell_settings(&server.cli);
    let mut look = json!({"theme": {}, "login": {}});
    for key in LOGIN_THEME {
        if let Some(v) = settings::get(&all, "theme").and_then(|t| t.get(key)) {
            look["theme"][key] = v.clone();
        }
    }
    if let Some(login) = all.get("login").filter(|l| l.is_object()) {
        look["login"] = login.clone();
    }
    // One of its own: then the desktop's is nobody's business.
    if look["login"]["wallpaper"].as_str().is_some_and(|w| !w.is_empty())
        && let Some(theme) = look["theme"].as_object_mut()
    {
        theme.remove("wallpaper");
    }
    // How fast an animated one moves is kept in the list of them: that one's.
    let shown = [&look["login"]["wallpaper"], &look["theme"]["wallpaper"]].into_iter().find_map(|w| w.as_str().filter(|w| !w.is_empty())).map(String::from);
    let list = settings::get(&all, "theme").and_then(|t| t.get("wallpapers")?.as_array());
    if let Some(one) = list.into_iter().flatten().find(|w| shown.is_some() && w["value"].as_str() == shown.as_deref() && w["speed"].is_number()) {
        look["theme"]["wallpapers"] = json!([{"name": "", "value": one["value"], "speed": one["speed"]}]);
    }
    look
}

/// The login screen's wallpaper, as the shell's settings have it.
fn login_wallpaper(server: &Server) -> Option<String> {
    let look = login_look(server);
    let own = look["login"]["wallpaper"].as_str().filter(|w| !w.is_empty());
    own.or(look["theme"]["wallpaper"].as_str()).map(String::from)
}

/// The file it is, if it's a picture on the server.
fn login_picture(server: &Server) -> Option<PathBuf> {
    param(login_wallpaper(server)?.strip_prefix("/api/wallpaper?")?, "path").map(PathBuf::from)
}

/// The shader's file, if it's one of yours.
fn login_shader(server: &Server) -> Option<String> {
    login_wallpaper(server)?.strip_prefix("shader:file/").map(String::from)
}

/// A shader sent by the page: everything it sent, the code, and the other
/// files (`parts`, which can be left out).
fn shader_args(body: &[u8]) -> Option<(Value, String, shaders::Parts)> {
    let args: Value = serde_json::from_slice(body).ok()?;
    let code = args["code"].as_str()?.to_string();
    let parts = if args["parts"].is_null() { Default::default() } else { serde_json::from_value(args["parts"].clone()).ok()? };
    Some((args, code, parts))
}

pub(super) fn apps_cached() -> Vec<icons::App> {
    static CACHE: Mutex<Option<(Instant, Vec<icons::App>)>> = Mutex::new(None);
    let mut cache = CACHE.lock().unwrap();
    match &*cache {
        Some((at, apps)) if at.elapsed() < APPS_CACHE => apps.clone(),
        _ => {
            let apps = icons::apps();
            *cache = Some((Instant::now(), apps.clone()));
            apps
        }
    }
}

pub(super) fn route(stream: &mut Conn, a: &Api) -> Answer {
    let Api { server, req, parts, body, ctx, device } = *a;
    let bad = |stream: &mut Conn, e: String| json_response(stream, "400 Bad Request", &json!({"error": e}));
    match (req.method.as_str(), parts) {
        ("GET", ["icon-themes"]) => json_response(stream, "200 OK", &json!(icons::themes())),
        ("GET", ["fonts"]) => json_response(stream, "200 OK", &json!(crate::server::fonts::families())),
        ("GET", ["cursor-themes"]) => json_response(stream, "200 OK", &crate::server::cursors::themes()),
        ("GET", ["cursor", theme, size, name]) => {
            let v = crate::server::cursors::cursor(&percent_decode(theme), size.parse().unwrap_or(24), name);
            if v.is_null() {
                json_response(stream, "404 Not Found", &json!({"error": "This cursor theme no longer exists."}))
            } else {
                json_response(stream, "200 OK", &v)
            }
        }
        ("GET", ["wallpapers"]) => json_response(stream, "200 OK", &crate::server::wallpapers::installed()),
        // Any picture on the server: the file dialog chooses among all files.
        ("GET", ["wallpaper"]) => {
            let path = PathBuf::from(param(&req.query, "path").unwrap_or_default());
            // A locked device: the login screen's only.
            if ctx.state != State::Ok && login_picture(server).as_ref() != Some(&path) {
                return json_response(stream, "401 Unauthorized", &json!({"error": ctx.state}));
            }
            let size = param(&req.query, "size").and_then(|s| s.parse().ok()).unwrap_or(u32::MAX);
            match crate::server::wallpapers::picture(&path, size) {
                Ok((mime, data)) => respond(stream, "200 OK", mime, &data, &[("Cache-Control", WALLPAPER_CACHE), ("Content-Security-Policy", WALLPAPER_CSP)]),
                Err(e) => json_response(stream, "404 Not Found", &json!({"error": e})),
            }
        }
        // Your own shaders, as animated wallpapers.
        ("GET", ["shaders"]) => json_response(stream, "200 OK", &shaders::list()),
        ("POST", ["shaders"]) => {
            let Some((args, code, parts)) = shader_args(body) else { return bad(stream, "expected a name, code and parts".into()) };
            match shaders::add(args["name"].as_str().unwrap_or(""), &code, &parts, args["pictures"] == true) {
                Ok(file) => json_response(stream, "200 OK", &json!({"file": file})),
                Err(e) => bad(stream, e),
            }
        }
        ("GET", ["shaders", file @ ..]) => {
            let file = percent_decode(&file.join("/"));
            // A locked device: the login screen's only, and its pictures.
            let login = |s: String| s == file || shaders::is_picture(&file) && shaders::read(&s).is_ok_and(|(_, _, pictures)| pictures.contains(&file));
            if ctx.state != State::Ok && !login_shader(server).is_some_and(login) {
                return json_response(stream, "401 Unauthorized", &json!({"error": ctx.state}));
            }
            if let Some(path) = shaders::picture(&file) {
                return match crate::server::wallpapers::picture(&path, u32::MAX) {
                    Ok((mime, data)) => respond(stream, "200 OK", mime, &data, &[("Cache-Control", "no-cache"), ("Content-Security-Policy", WALLPAPER_CSP)]),
                    Err(e) => json_response(stream, "404 Not Found", &json!({"error": e})),
                };
            }
            match shaders::read(&file) {
                Ok((code, parts, pictures)) => json_response(stream, "200 OK", &json!({"code": code, "parts": parts, "pictures": pictures})),
                Err(e) => json_response(stream, "404 Not Found", &json!({"error": e})),
            }
        }
        ("PUT", ["shaders", file @ ..]) if shaders::is_picture(&percent_decode(&file.join("/"))) => {
            match shaders::save_picture(&percent_decode(&file.join("/")), body) {
                Ok(()) => json_response(stream, "200 OK", &json!({"ok": true})),
                Err(e) => bad(stream, e),
            }
        }
        ("PUT", ["shaders", file @ ..]) => {
            let Some((_, code, parts)) = shader_args(body) else { return bad(stream, "expected code and parts".into()) };
            match shaders::save(&percent_decode(&file.join("/")), &code, &parts) {
                Ok(()) => json_response(stream, "200 OK", &json!({"ok": true})),
                Err(e) => bad(stream, e),
            }
        }
        // End the login WebDE is the desktop of (everything in it closes).
        ("POST", ["logout"]) => match login_session() {
            Some(id) => {
                tracing::info!("logging out (login session {id})");
                let r = json_response(stream, "200 OK", &json!({"ok": true}));
                std::thread::spawn(move || {
                    std::thread::sleep(ANSWER_FIRST);
                    match std::process::Command::new("loginctl").args(["terminate-session", &id]).status() {
                        Ok(s) if s.success() => {}
                        Ok(s) => tracing::error!("logging out failed: loginctl terminate-session {id} {s}"),
                        Err(e) => tracing::error!("logging out failed: can't run loginctl: {e}"),
                    }
                });
                r
            }
            None => json_response(stream, "400 Bad Request", &json!({"error": "WebDE wasn’t started from a login screen."})),
        },
        // Restart the server (sessions keep running): after an update, or
        // a change only a restart applies.
        ("POST", ["restart"]) => {
            tracing::info!("restarting (asked from the web client)");
            server.chat.stop();
            let r = json_response(stream, "200 OK", &json!({"ok": true}));
            std::thread::spawn(|| {
                std::thread::sleep(ANSWER_FIRST);
                restart();
            });
            r
        }
        ("GET", ["monitor"]) => {
            let v = crate::server::monitor::sample(&server.dir, &server.traffic, server.started);
            let mut v = v;
            v["webde"]["tabs"] = server.attached.lock().unwrap().values().map(Vec::len).sum::<usize>().into();
            for s in v["sessions"].as_array_mut().into_iter().flatten() {
                let viewers = viewers(server, s["id"].as_str().unwrap_or(""), &device.id);
                s["attached"] = viewers.as_array().map_or(0, Vec::len).into();
                s["viewers"] = viewers;
            }
            json_response(stream, "200 OK", &v)
        }
        // End (or force) a process the monitor showed: see monitor::end.
        ("POST", ["monitor", "end"]) => {
            let args: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
            let (Some(pid), Some(start)) = (args["pid"].as_i64(), args["start"].as_u64()) else {
                return bad(stream, "a pid and its start time are needed".into());
            };
            let mut protected: Vec<i32> = sessions::list(&server.dir).iter().filter_map(|s| s.run.as_ref().map(|r| r.pid as i32)).collect();
            protected.push(std::process::id() as i32);
            match crate::server::monitor::end(pid as i32, start, args["kill"].as_bool() == Some(true), &protected) {
                Ok(()) => json_response(stream, "200 OK", &json!({"ok": true})),
                Err(e) => bad(stream, e.into()),
            }
        }
        // Authentication prompts: wait for news after `version` (long poll).
        ("GET", ["auth", "wait", version]) => {
            let since = version.parse().unwrap_or(0);
            let auth = server.auth.clone();
            json_response(stream, "200 OK", &auth.wait(since, AUTH_WAIT))
        }
        ("POST", ["auth", id]) => {
            let args: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
            let ok = server.auth.answer(
                id.parse().unwrap_or(0),
                args["response"].as_str().map(String::from),
                args["user"].as_str().map(String::from),
                args["cancel"].as_bool() == Some(true),
            );
            json_response(stream, if ok { "200 OK" } else { "404 Not Found" }, &json!({"ok": ok}))
        }
        ("GET", ["logs"]) => json_response(stream, "200 OK", &crate::logging::list()),
        ("GET", ["logs", name]) | ("GET", ["logs", "crashes", name]) => {
            let crash = parts.len() == 3;
            match crate::logging::read(name, crash) {
                Some(text) => respond(stream, "200 OK", "text/plain; charset=utf-8", text.as_bytes(), &[]),
                None => respond(stream, "404 Not Found", "text/plain", b"no such log", &[]),
            }
        }
        ("GET", ["report"]) => {
            let config = current_config(server);
            let text = crate::logging::report(&config, &server.dir, req.header("user-agent"));
            respond(stream, "200 OK", "text/plain; charset=utf-8", text.as_bytes(), &[("Content-Disposition", "inline; filename=\"webde-report.txt\"")])
        }
        ("GET", ["licences"]) => respond(stream, "200 OK", "text/plain; charset=utf-8", crate::server::licences().as_bytes(), &[]),
        // Errors in the page (the browser's console isn't where anyone
        // looks): logged here, a few a minute at most.
        ("POST", ["client-log"]) => {
            let v: Value = serde_json::from_slice(body).unwrap_or_default();
            if client_log_allowed() {
                let text = |k: &str| v[k].as_str().unwrap_or("").chars().take(2000).collect::<String>();
                let (msg, source, stack) = (text("msg"), text("source"), text("stack"));
                let stack = if stack.is_empty() { String::new() } else { format!("\n{stack}") };
                tracing::warn!(target: "webde::client", "page error ({source}): {msg}{stack}");
            }
            json_response(stream, "200 OK", &json!({}))
        }
        ("GET", ["config"]) => match config_info(server) {
            Ok(v) => json_response(stream, "200 OK", &v),
            Err(e) => json_response(stream, "500 Internal Server Error", &json!({"error": e})),
        },
        // Only what changes: {"stream": {"max_fps": 30}}; null goes back to
        // the default.
        ("PATCH", ["config"]) => {
            let patch: Value = match serde_json::from_slice(body) {
                Ok(v @ Value::Object(_)) => v,
                Ok(_) => return bad(stream, "expected a JSON object".into()),
                Err(e) => return bad(stream, format!("invalid settings: {e}")),
            };
            if let Some(e) = shuts_out(server, ctx, &patch) {
                return json_response(stream, "400 Bad Request", &json!({"error": e}));
            }
            if let Err((status, e)) = save_settings(server, &patch) {
                return json_response(stream, status, &json!({"error": e}));
            }
            match config_info(server) {
                Ok(v) => json_response(stream, "200 OK", &v),
                Err(e) => json_response(stream, "500 Internal Server Error", &json!({"error": e})),
            }
        }
        ("GET", ["kiosk"]) => {
            let mut info = kiosk::info();
            let settings = current_config(server).kiosk;
            info["settings"] = serde_json::to_value(settings).unwrap();
            json_response(stream, "200 OK", &info)
        }
        // Only for the kiosk itself: another device that's logged in mustn't
        // be able to photograph this machine's screen.
        ("POST", ["kiosk", "screenshot"]) => {
            if device.kind != Kind::Kiosk {
                return json_response(stream, "403 Forbidden", &json!({"error": "Only the kiosk can take a screenshot of its own screen."}));
            }
            match kiosk::screenshot() {
                Ok(png) => respond(stream, "200 OK", "image/png", &png, &[]),
                Err(e) => json_response(stream, "500 Internal Server Error", &json!({"error": e})),
            }
        }
        ("PUT", ["kiosk"]) => {
            let k: config::Kiosk = match serde_json::from_slice(body) {
                Ok(k) => k,
                Err(e) => return bad(stream, format!("invalid kiosk settings: {e}")),
            };
            // All of the kiosk's settings: a list replaces the one below.
            let patch = json!({"kiosk": serde_json::to_value(&k).expect("settings are plain values")});
            if let Err((status, e)) = save_settings(server, &patch) {
                return json_response(stream, status, &json!({"error": e}));
            }
            let k = session_config(server).map(|c| c.kiosk).unwrap_or(k);
            match kiosk::apply(&k) {
                Ok(()) => json_response(stream, "200 OK", &json!({"ok": true})),
                Err(e) => json_response(stream, "500 Internal Server Error", &json!({"error": e})),
            }
        }
        // How the login screen looks (a locked device may ask, too).
        ("GET", ["login-screen"]) => json_response(stream, "200 OK", &login_look(server)),
        // A shell's system defaults, and your changes (shell.json for the
        // default shell, shell-<id>.json for others). The page has the
        // built-in defaults, merges the three and saves only what differs:
        // PATCH what it changed (other pages may have changed more), or PUT
        // all of it.
        ("GET" | "PUT" | "PATCH", ["shell", rest @ ..]) if rest.len() <= 1 => {
            let id = rest.first().copied();
            if id.is_some_and(|id| !settings::valid_shell_id(id)) {
                return bad(stream, "a shell's id is small letters, digits, - and _ (up to 40, starting with a letter)".into());
            }
            let path = shell_path(server, id);
            // One at a time: each change is made to what the last one left.
            static CHANGING: std::sync::Mutex<()> = std::sync::Mutex::new(());
            let one = CHANGING.lock().unwrap();
            let failed = |stream: &mut Conn, e: std::io::Error| json_response(stream, "500 Internal Server Error", &json!({"error": format!("{}: {e}", path.display())}));
            let user = match read_shell(&path) {
                Ok(user) => user,
                Err(e) => return failed(stream, e),
            };
            if req.method == "GET" {
                let saved = saved_at(&path);
                drop(one);
                let defaults = Layers::load_system(&server.cli).map(|l| l.shell_defaults(id)).unwrap_or_else(|_| json!({}));
                return json_response(stream, "200 OK", &json!({"defaults": defaults, "user": user, "saved": saved}));
            }
            let Some(change) = serde_json::from_slice::<Value>(body).ok().filter(Value::is_object) else {
                return bad(stream, "expected a JSON object".into());
            };
            let new = if req.method == "PUT" {
                change
            } else {
                let mut new = user.clone();
                settings::merge_patch(&mut new, &change);
                new
            };
            if new != user
                && let Err(e) = write_shell(&path, &user, &new) {
                return failed(stream, e);
            }
            let saved = saved_at(&path);
            drop(one);
            json_response(stream, "200 OK", &json!({"ok": true, "user": new, "saved": saved}))
        }
        ("GET", ["apps"]) => json_response(stream, "200 OK", &{
            let apps = apps_cached();
            json!({"terminal": icons::terminal(&apps, &ctx.config.assistants.apps.terminal), "apps": apps})
        }),
        ("GET", ["icon", name]) => {
            let name = percent_decode(name);
            // Paths only as installed apps give them (not any file).
            let icon = if icons::is_app_icon_path(&name) {
                icons::by_name(&name)
            } else if name.contains('/') {
                None
            } else {
                param(&req.query, "theme")
                    .and_then(|theme| icons::in_theme(&theme, &name).or_else(|| icons::in_theme(&theme, &icons::name_for_app(&name))))
                    .or_else(|| icons::by_name(&name))
                    .or_else(|| icons::for_app(&name))
            };
            match icon {
                Some(i) => {
                    let i = match param(&req.query, "size").and_then(|s| s.parse().ok()) {
                        Some(size) => i.at(size),
                        None => i,
                    };
                    respond(stream, "200 OK", i.mime, &i.data, &[("Cache-Control", ICON_CACHE), ("Content-Security-Policy", WALLPAPER_CSP)])
                }
                None => respond(stream, "404 Not Found", "text/plain", b"no icon", &[("Cache-Control", "public, max-age=600")]),
            }
        }
        _ => Err(Box::new(NoRoute)),
    }
}
