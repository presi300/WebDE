//! Logging in and the password, as seen over HTTP: `/login` (one-time
//! links and login-service tickets), `/handoff` (between this machine's
//! addresses), the login service's own calls, and checking a password
//! with its limits. The rules themselves are in access.rs, password.rs and
//! trust.rs.

use super::*;

/// Check the password entered on `device`, counting wrong ones: other
/// devices are unpaired after a few, the kiosk waits longer each time.
/// `Err` is the answer to send (and whether the device is gone).
pub(super) fn try_password(server: &Server, device: &crate::login::access::Device, config: &Config, password: &str) -> Result<(), (&'static str, Value, bool)> {
    use crate::login::access::{Kind, MAX_UNLOCK_FAILURES, now};
    let t = now();
    let kiosk = device.kind == Kind::Kiosk;
    // One at a time, from looking at the limits to counting: passwords sent
    // at the same moment would otherwise all get a try.
    let _one = server.trying_password.lock().unwrap();
    let Some(d) = server.access.get(&device.id) else {
        return Err(("403 Forbidden", json!({"error": "This device was logged out. Log in again with a new login link.", "unpaired": true}), true));
    };
    if kiosk && t < d.retry_at() {
        return Err(("429 Too Many Requests", json!({"error": "Too many wrong passwords. Wait a moment before you try again.", "retry_at": d.retry_at()}), false));
    }
    if !kiosk {
        let mut recent = server.unlock_failures.lock().unwrap();
        while recent.front().is_some_and(|f| t > f + 600) {
            recent.pop_front();
        }
        if recent.len() >= 20 {
            return Err(("429 Too Many Requests", json!({"error": "Too many wrong passwords were entered. Try again in a few minutes."}), false));
        }
    }
    // It can't be read (logged by `status`): not the user's mistake.
    if server.password.problem(config).is_some() {
        return Err(("503 Service Unavailable", json!({"error": "WebDE can’t read its password on the server, so nothing can be unlocked. The server’s log says why."}), false));
    }
    if server.password.verify(config, password) {
        return Ok(());
    }
    let n = server.access.unlock_failed(&device.id);
    tracing::warn!("wrong password on {} ({n} in a row)", device.name);
    if kiosk {
        let retry = server.access.get(&device.id).map_or(0, |d| d.retry_at());
        return Err(("403 Forbidden", json!({"error": "Wrong password.", "retry_at": retry}), false));
    }
    server.unlock_failures.lock().unwrap().push_back(t);
    if n >= MAX_UNLOCK_FAILURES {
        tracing::warn!("{} unpaired after {n} wrong passwords", device.name);
        server.access.remove(&device.id);
        drop_device(server, &device.id);
        let msg = format!("Wrong password {n} times: this device was logged out. It needs a new login link.");
        return Err(("403 Forbidden", json!({"error": msg, "unpaired": true}), true));
    }
    Err(("403 Forbidden", json!({"error": "Wrong password.", "left": MAX_UNLOCK_FAILURES - n}), false))
}

pub(super) fn password_refused(server: &Server, stream: &mut Conn, (status, body, gone): (&str, Value, bool)) -> Result<(), Box<dyn std::error::Error>> {
    if gone {
        let [old, new] = server.access.clear_cookies();
        let body = body.to_string();
        return respond(stream, status, "application/json", body.as_bytes(), &[("Set-Cookie", &old), ("Set-Cookie", &new)]);
    }
    json_response(stream, status, &body)
}

/// `https://host:port` the request was made to (as the browser sees it).
pub(super) fn request_origin(req: &Req, secure: bool) -> String {
    let scheme = match req.header("x-forwarded-proto") {
        Some(p) if p.eq_ignore_ascii_case("https") => "https",
        Some(p) if p.eq_ignore_ascii_case("http") => "http",
        _ if secure => "https",
        _ => "http",
    };
    format!("{scheme}://{}", req.header("host").unwrap_or(""))
}

/// Addresses of this machine a browser may be handed off to: where devices
/// logged in, and the machine's own names and addresses.
pub(super) fn handoff_allowed(server: &Server, to: &str) -> bool {
    if origin_host(to).is_none() {
        return false;
    }
    if server.access.origins().iter().any(|o| o == to) {
        return true;
    }
    let tls = server.tls.is_some();
    // (Any of the machine's names: the browser was at one of them.)
    let every = crate::server::listen::Served { any: true, addrs: Vec::new(), names: server.tailscale.names(&server.listening.served()) };
    let mut own: Vec<String> = link_urls(tls, server.port, None, "", &every).iter().filter_map(|u| u.split("/login").next().map(String::from)).collect();
    for scheme in ["http", "https"] {
        for host in ["127.0.0.1", "localhost", "[::1]"] {
            own.push(format!("{scheme}://{host}:{}", server.port));
        }
    }
    own.iter().any(|o| o == to)
}

/// Other addresses this browser may be logged in at (the login screen
/// offers a hand-off from them).
pub(super) fn handoff_origins(server: &Server, req: &Req, local: bool, secure: bool, config: &Config) -> Vec<String> {
    if !local && !config.device_links {
        return Vec::new();
    }
    let here = request_origin(req, secure);
    server
        .access
        .origins()
        .into_iter()
        .filter(|o| *o != here && (local || !origin_host(o).is_some_and(|h| is_loopback_host(Some(h)))))
        .take(5)
        .collect()
}

/// `/handoff?to=<origin>`: this browser, logged in here, logs in at another
/// address of this machine (cookies belong to one address). GET asks;
/// the form POSTs back here, then the browser goes to a one-time link
/// there.
pub(super) fn handoff(server: &Server, stream: &mut Conn, req: &Req, local: bool) -> Result<(), Box<dyn std::error::Error>> {
    use crate::login::access::{Kind, State};
    let esc = |s: &str| s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;");
    // Only its own inline script runs (by nonce; the rest is escaped).
    // No form-action: the form's answer redirects to the other address.
    let page = |stream: &mut Conn, status: &str, body: &str| {
        let nonce = crate::login::access::random_hex(16);
        let body = body.replace("<script>", &format!("<script nonce=\"{nonce}\">"));
        let html = format!(
            "<!DOCTYPE html><meta charset=utf-8><meta name=viewport content=\"width=device-width\"><title>WebDE</title>\
             <body style=\"font:16px system-ui;max-width:32em;margin:15vh auto;padding:0 1em\">{body}"
        );
        let csp = format!("default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-{nonce}'; base-uri 'none'; frame-ancestors 'none'");
        respond(stream, status, "text/html; charset=utf-8", html.as_bytes(), &[("Content-Security-Policy", &csp)])
    };
    let post = req.method == "POST";
    let query: String = if post {
        if !req.header("origin").is_some_and(|o| web::origin_ok(Some(o), req.header("host"))) {
            return page(stream, "403 Forbidden", "<h2>Couldn’t log in</h2><p>The request didn’t come from this page.</p>");
        }
        let Some(body) = read_open_body(stream, req) else {
            return page(stream, "413 Payload Too Large", "<h2>Couldn’t log in</h2><p>The request was too large or took too long.</p>");
        };
        String::from_utf8_lossy(&body).into_owned()
    } else {
        req.query.clone()
    };
    let param = |name: &str| param(&query, name);
    let to = param("to").unwrap_or_default().trim_end_matches('/').to_string();
    if !handoff_allowed(server, &to) {
        return page(stream, "400 Bad Request", "<h2>Couldn’t log in there</h2><p>The address doesn’t belong to this server.</p>");
    }
    let (config, _, lock) = lock_now(server);
    let found = server.access.check(req.header("cookie"), local, &lock);
    let Some((device, state)) = found else {
        // A page opened from another address doesn't get this address's
        // cookie (SameSite=Strict); a reload from here does.
        if !post && param("r").is_none() {
            return page(stream, "200 OK", "<p>One moment…</p><script>location.replace(location.href + '&r=1')</script>");
        }
        return page(stream, "403 Forbidden", "<h2>Not logged in</h2><p>This browser isn’t logged in at this address either. On a device that is logged in, open Settings, go to Devices &amp; login and select Add a device. Then open the link in this browser.</p>");
    };
    if state != State::Ok {
        return page(stream, "403 Forbidden", "<h2>This browser is locked</h2><p><a href=\"/\">Open WebDE</a> and enter the password, then try again.</p>");
    }
    if device.kind == Kind::Ticket {
        return page(stream, "403 Forbidden", "<h2>Use the login service</h2><p>This browser is logged in through a login service. Use the same service to log in at the other address.</p>");
    }
    let host = origin_host(&to).unwrap_or("");
    if !post {
        let body = format!(
            "<h2>Log in at {h}?</h2><p>This browser is logged in here as <b>{n}</b>. Do you want to log it in at <b>{t}</b> too?</p>\
             <form method=post action=/handoff><input type=hidden name=to value=\"{t}\"><button style=\"font:inherit;padding:6px 14px\">Log in</button></form>",
            h = esc(host),
            n = esc(&device.name),
            t = esc(&to)
        );
        return page(stream, "200 OK", &body);
    }
    let kind = if matches!(device.kind, Kind::Local | Kind::Kiosk) && is_loopback_host(Some(host)) { Kind::Local } else { Kind::Device };
    if kind == Kind::Device && !config.device_links && !is_loopback_host(Some(host)) {
        return page(stream, "403 Forbidden", "<h2>Login links are turned off</h2><p>Login links for other devices are turned off on this server.</p>");
    }
    let token = crate::login::access::new_link_with(&server.dir, &device.name, kind, device.lock_after)?;
    tracing::info!("{} handed off to {to}", device.name);
    let location = format!("{to}/login?t={token}");
    respond(stream, "303 See Other", "text/plain", b"handing off", &[("Location", &location)])
}

/// Where a browser can log in: the paired login services.
pub(super) fn login_services(server: &Server) -> Value {
    let instance = server.trust.instance();
    server.trust.services().iter().map(|s| json!({"name": s.name, "url": s.url, "instance": instance})).collect()
}

/// `POST /api/pair` (a login service pairing, see trust.rs) and
/// `POST /api/auth/drop {token}` (it logs a device out).
pub(super) fn from_login_service(server: &Server, stream: &mut Conn, req: &Req) -> Result<(), Box<dyn std::error::Error>> {
    let Some(body) = read_open_body(stream, req) else {
        return json_response(stream, "413 Payload Too Large", &json!({"error": "too large, or too slow"}));
    };
    if req.path == "/api/pair" {
        let Ok(pr) = serde_json::from_slice::<webde_ticket::PairRequest>(&body) else {
            return json_response(stream, "400 Bad Request", &json!({"error": "not a pairing request"}));
        };
        return match server.trust.pair(&pr) {
            Ok(reply) => json_response(stream, "200 OK", &serde_json::to_value(reply)?),
            Err(e) => json_response(stream, "403 Forbidden", &json!({"error": e})),
        };
    }
    let token = serde_json::from_slice::<Value>(&body).ok().and_then(|v| v["token"].as_str().map(String::from)).unwrap_or_default();
    match server.trust.verify(&token) {
        Ok((msg, service)) if msg.typ == webde_ticket::Kind::Drop => {
            let gone = server.access.remove_from_service(&service.id, Some(&msg.dev));
            for id in &gone {
                drop_device(server, id);
            }
            tracing::info!("{:?} logged out its device {} ({} logins)", service.name, msg.dev, gone.len());
            json_response(stream, "200 OK", &json!({"dropped": gone.len()}))
        }
        Ok(_) => json_response(stream, "400 Bad Request", &json!({"error": "not a drop message"})),
        Err(e) => {
            tracing::warn!("a drop message was refused: {e}");
            json_response(stream, "403 Forbidden", &json!({"error": e}))
        }
    }
}

/// `/login?t=<token>[&to=kiosk]`: use a login link (see access.rs).
pub(super) fn login(server: &Server, stream: &mut Conn, req: &Req, peer: Option<std::net::IpAddr>, local: bool, secure: bool) -> Result<(), Box<dyn std::error::Error>> {
    // Behind a proxy that speaks HTTPS, the browser's side is HTTPS too.
    let secure = secure || request_origin(req, secure).starts_with("https:");
    let param = |name: &str| raw_param(&req.query, name);
    // Decoded: a typed code may have spaces.
    let token = crate::server::parse::param(&req.query, "t").unwrap_or_default();
    let to = if param("to") == Some("kiosk") { "/?kiosk" } else { "/" };
    let (settings, status, lock) = lock_now(server);
    // A ticket from a login service (see trust.rs).
    if let Some(ticket) = param("ticket") {
        let result = server.trust.verify(ticket).and_then(|(msg, service)| {
            if msg.typ != webde_ticket::Kind::Ticket {
                return Err("not a login ticket".to_string());
            }
            Ok(server.access.login_ticket(&msg, &service.id, settings.ticket_hours, req.header("user-agent").unwrap_or("")))
        });
        return match result {
            Ok((cookie, _)) => {
                let set = server.access.set_cookie(&cookie, secure);
                respond(stream, "303 See Other", "text/plain", b"logged in", &[("Location", to), ("Set-Cookie", &set)])
            }
            Err(e) => {
                tracing::warn!("a login ticket was refused: {e}");
                login_failed(stream, &format!("WebDE didn’t accept the login service’s ticket: {e}. Try to log in again."))
            }
        };
    }
    // Already logged in (a reload, or the kiosk's browser restarting with
    // its used token): just go on.
    if server.access.check(req.header("cookie"), local, &lock).is_some() {
        return respond(stream, "303 See Other", "text/plain", b"logged in", &[("Location", to)]);
    }
    // (An address that isn't known counts as one that isn't this machine's.)
    let from = if local { None } else { Some(peer.unwrap_or(std::net::Ipv4Addr::UNSPECIFIED.into())) };
    match server.access.redeem(&token, from, settings.device_links, req.header("user-agent").unwrap_or(""), status.epoch.unwrap_or(0)) {
        Ok((cookie, device)) => {
            server.access.set_origin(&device.id, &request_origin(req, secure));
            let set = server.access.set_cookie(&cookie, secure);
            respond(stream, "303 See Other", "text/plain", b"logged in", &[("Location", to), ("Set-Cookie", &set)])
        }
        Err(msg) => login_failed(stream, msg),
    }
}

pub(super) fn login_failed(stream: &mut Conn, msg: &str) -> Result<(), Box<dyn std::error::Error>> {
    let msg = msg.replace('&', "&amp;").replace('<', "&lt;");
    let page = format!(
        "<!DOCTYPE html><meta charset=utf-8><meta name=viewport content=\"width=device-width\"><title>WebDE</title>\
         <body style=\"font:16px system-ui;max-width:32em;margin:15vh auto;padding:0 1em\"><h2>Couldn’t log in</h2><p>{msg}</p>\
         <p>On a device that is logged in, open Settings, go to Devices &amp; login and select Add a device. Then open the link \
         in this browser, or enter the code on the login page. You can also run <code>webde --login-link</code> on the server.</p>\
         <p><a href=\"/\">Back to the login page</a></p>"
    );
    respond(stream, "403 Forbidden", "text/html; charset=utf-8", page.as_bytes(), &[])
}

/// Addresses a login link for another device can use: the one this page
/// was opened at, or (opened on this machine) the machine's names and
/// addresses.
/// `served`: only addresses WebDE listens on are offered (all the
/// machine's names when it listens on every address, or on none of them:
/// the page then says other devices can't reach it, and the link is still
/// there for when they can).
pub fn link_urls(tls: bool, port: u16, host: Option<&str>, token: &str, served: &crate::server::listen::Served) -> Vec<String> {
    let scheme = if tls { "https" } else { "http" };
    if let Some(h) = host.filter(|h| !is_loopback_host(Some(h))) {
        return vec![format!("{scheme}://{h}/login?t={token}")];
    }
    // Likeliest to work first: a Tailscale address, the machine's names,
    // the home network; container bridges and IPv6 last.
    let rank = |n: &String| match n.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V4(ip)) if ip.octets()[0] == 100 && (64..128).contains(&ip.octets()[1]) => 0,
        Err(_) if n.ends_with(".local") => 1,
        Err(_) => 2,
        Ok(std::net::IpAddr::V4(ip)) if ip.octets()[0] == 192 || ip.octets()[0] == 10 => 3,
        Ok(std::net::IpAddr::V4(_)) => 4,
        Ok(std::net::IpAddr::V6(_)) => 5,
    };
    let mut names: Vec<String> = crate::server::tls::local_names()
        .into_iter()
        .filter(|n| n != "localhost" && !n.parse::<std::net::IpAddr>().is_ok_and(|ip| ip.is_loopback()))
        .filter(|n| served.any || !served.reachable() || n.parse::<std::net::IpAddr>().is_ok_and(|ip| served.addrs.contains(&ip)))
        .collect();
    names.sort_by_key(rank);
    // A name with a real certificate first: no warning to click through,
    // and passkeys work there.
    let certified = if tls { served.names.clone() } else { Vec::new() };
    certified
        .into_iter()
        .chain(names.into_iter().map(|n| if n.contains(':') { format!("[{n}]") } else { n }))
        .map(|n| format!("{scheme}://{n}:{port}/login?t={token}"))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_with_a_real_certificate_comes_first() {
        let served = crate::server::listen::Served { any: true, addrs: Vec::new(), names: vec!["box.tail1.ts.net".into()] };
        assert_eq!(link_urls(true, 8080, None, "T", &served)[0], "https://box.tail1.ts.net:8080/login?t=T");
        assert!(!link_urls(false, 8080, None, "T", &served).iter().any(|u| u.contains("ts.net")), "not over plain HTTP");
    }
}
