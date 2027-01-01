//! The JSON API (`/api/...`) for a logged-in browser. The checks every
//! request passes (same origin, our header) and uploads are here; the
//! routes are by area: account.rs (this device, the password, devices,
//! login services), assistants.rs (AI assistants), session.rs, downloads.rs (what an app copied), system.rs (settings, logs, the shell,
//! apps, icons, restarting and logging out), remote.rs (Tailscale, the
//! networks served).

use super::*;

mod account;
mod assistants;
mod downloads;
mod remote;
mod session;
mod system;

/// One API request, as the route handlers see it.
pub(super) struct Api<'a> {
    pub server: &'a Server,
    pub req: &'a Req,
    pub parts: &'a [&'a str],
    pub body: &'a [u8],
    pub device: &'a crate::login::access::Device,
    pub ctx: &'a Ctx,
}

/// A route handler's answer for a path it doesn't serve.
#[derive(Debug)]
pub(super) struct NoRoute;

impl std::fmt::Display for NoRoute {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("no such route")
    }
}

impl std::error::Error for NoRoute {}

/// The answer to what the page asks for when it opens and now and then: with
/// a new login cookie when it's time for one (see access.rs).
fn json_renewing(stream: &mut Conn, a: &Api, v: &Value) -> Answer {
    // (http://localhost, where the same browser may come too, has to keep it.)
    let secure = a.ctx.secure && !is_loopback_host(a.req.header("host"));
    let set = a.server.access.renew(a.req.header("cookie"), secure);
    let extra: Vec<(&str, &str)> = set.iter().map(|s| ("Set-Cookie", s.as_str())).collect();
    respond(stream, "200 OK", "application/json", v.to_string().as_bytes(), &extra)
}

pub(super) type Answer = Result<(), Box<dyn std::error::Error>>;

pub(super) fn serve_api(server: &Server, stream: &mut Conn, req: &Req, api: &str, device: &crate::login::access::Device, ctx: &Ctx) -> Result<(), Box<dyn std::error::Error>> {
    let reading = req.method == "GET" || req.method == "HEAD";
    // Changes must come from our page: same origin, and a header only a
    // script can set (which a cross-site form or image can't send, and a
    // cross-site script can't without CORS approval we never give).
    // Authentication prompts are for our page only, reading included.
    let parts: Vec<&str> = api.split('/').filter(|p| !p.is_empty()).collect();
    let private = parts.first() == Some(&"auth");
    if (!reading || private) && (!web::origin_ok(req.header("origin"), req.header("host")) || req.header("x-webde").is_none()) {
        return json_response(stream, "403 Forbidden", &json!({"error": "forbidden"}));
    }
    // Files, streamed, as they may be big. One from the browser's device is
    // written where the page says (the file dialog's folder); a screenshot
    // goes to the screenshots folder, made when the first one is saved.
    if req.method == "POST" && (api == "upload" || api == "screenshots") {
        let name = req.header("x-name").map(percent_decode).unwrap_or_default();
        let dir = if api == "upload" {
            std::path::PathBuf::from(req.header("x-dir").map(percent_decode).unwrap_or_default())
        } else {
            let dir = session_config(server).map(|c| c.session.screenshot_dir).unwrap_or_else(|_| crate::config::Session::default().screenshot_dir);
            if let Err(e) = std::fs::create_dir_all(&dir) {
                return json_response(stream, "500 Internal Server Error", &json!({"error": format!("the folder {} couldn’t be created: {e}", dir.display())}));
            }
            dir
        };
        return receive_file(stream, req, &dir, &name);
    }
    let body = if reading { Vec::new() } else {
        match read_body(stream, req) {
            Ok(b) => b,
            Err(e) => return json_response(stream, "400 Bad Request", &json!({"error": e})),
        }
    };
    let a = Api { server, req, parts: &parts, body: &body, device, ctx };
    // Each area answers its own routes, or says it has none by that name.
    for route in [account::route, assistants::route, session::route, downloads::route, system::route, remote::route] {
        match route(stream, &a) {
            Err(e) if e.is::<NoRoute>() => continue,
            done => return done,
        }
    }
    json_response(stream, "404 Not Found", &json!({"error": format!("no API {} /api/{api}", req.method)}))
}

/// Write a request's body as `name` in `dir`. An existing file isn't
/// replaced: the name gets a number.
fn receive_file(stream: &mut Conn, req: &Req, dir: &std::path::Path, name: &str) -> Answer {
    let len: u64 = req.header("content-length").and_then(|l| l.parse().ok()).unwrap_or(0);
    let name = std::path::Path::new(name).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    if name.is_empty() || !dir.is_dir() {
        return json_response(stream, "400 Bad Request", &json!({"error": "This folder no longer exists."}));
    }
    let (stem, ext) = match name.rsplit_once('.') {
        Some((a, b)) if !a.is_empty() => (a.to_string(), format!(".{b}")),
        _ => (name.clone(), String::new()),
    };
    // Made only if it isn't there: another upload of the same name may be
    // arriving right now.
    let mut path = dir.join(&name);
    let mut n = 2;
    let mut f = loop {
        match std::fs::File::create_new(&path) {
            Ok(f) => break f,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                path = dir.join(format!("{stem} ({n}){ext}"));
                n += 1;
            }
            Err(e) => return json_response(stream, "500 Internal Server Error", &json!({"error": e.to_string()})),
        }
    };
    let result = (|| -> std::io::Result<()> {
        let copied = std::io::copy(&mut (&mut *stream).take(len), &mut f)?;
        if copied != len {
            return Err(std::io::Error::new(std::io::ErrorKind::UnexpectedEof, "upload cut short"));
        }
        Ok(())
    })();
    match result {
        Ok(()) => json_response(stream, "200 OK", &json!({"path": path})),
        Err(e) => {
            let _ = std::fs::remove_file(&path);
            json_response(stream, "500 Internal Server Error", &json!({"error": e.to_string()}))
        }
    }
}
