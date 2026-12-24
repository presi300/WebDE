//! AI assistants: adding them, what they may use, removing them. What they
//! do is in server/mcp.rs.

use super::*;

const NO_PASSWORD: &str = "Set a WebDE password first, under Devices & login in Settings.";

/// The addresses an assistant connects to: on this machine, and from other
/// devices, likeliest to work first.
fn addresses(server: &Server) -> Value {
    // (Over plain HTTP here: programs don't trust the server's own
    // certificate, and it stays on the machine.)
    let here = format!("http://127.0.0.1:{}/mcp", server.port);
    let there: Vec<String> = if server.tls.is_some() && server.served().reachable() {
        let links = link_urls(true, server.port, None, "", &server.served());
        links.iter().filter_map(|u| u.strip_suffix("/login?t=")).map(|u| format!("{u}/mcp")).collect()
    } else {
        Vec::new()
    };
    json!({"here": here, "there": there})
}

pub(super) fn route(stream: &mut Conn, a: &Api) -> Answer {
    let Api { server, req, parts, body, device, ctx } = *a;
    let days = ctx.config.assistants.expire_days;
    let failed = |stream: &mut Conn, e: String| json_response(stream, "500 Internal Server Error", &json!({"error": e}));
    let not_found = json!({"error": "This assistant no longer exists."});
    match (req.method.as_str(), parts) {
        ("GET", ["assistants"]) => {
            let list: Vec<Value> = server
                .assistants
                .list(days)
                .iter()
                .map(|a| json!({"id": a.id, "name": a.name, "created": a.created, "used": a.used, "expires": a.expires(days), "working": a.working(), "user_sessions": a.user_sessions}))
                .collect();
            json_response(stream, "200 OK", &json!({"assistants": list, "addresses": addresses(server), "password": ctx.status.source}))
        }
        // The programs there are for the chat (Settings → Assistants).
        ("GET", ["assistants", "programs"]) => json_response(stream, "200 OK", &{
            let mut found = chat::known::found();
            found["install"] = server.chat.installs.job();
            // (Where one is logged in to.)
            found["terminal"] = json!(icons::terminal(&super::system::apps_cached(), &ctx.config.assistants.apps.terminal));
            found
        }),
        // Those that can be installed: it asks the network, so only when the
        // user looks for them.
        ("GET", ["assistants", "programs", "offers"]) => match server.chat.installs.list() {
            Ok(offers) => json_response(stream, "200 OK", &offers),
            Err(e) => json_response(stream, "502 Bad Gateway", &json!({"error": e})),
        },
        // {id, version, password}: a new program on the server, so the
        // password is asked for.
        ("POST", ["assistants", "programs"]) => {
            if ctx.status.source == crate::login::password::Source::None {
                return json_response(stream, "403 Forbidden", &json!({"error": NO_PASSWORD}));
            }
            let args: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
            if let Err(e) = try_password(server, device, &ctx.config, args["password"].as_str().unwrap_or("")) {
                return password_refused(server, stream, e);
            }
            match server.chat.install(args["id"].as_str().unwrap_or(""), args["version"].as_str().unwrap_or("")) {
                Ok(()) => json_response(stream, "200 OK", &json!({"ok": true})),
                Err(e) => json_response(stream, "409 Conflict", &json!({"error": e})),
            }
        }
        // Also stops installing it.
        ("DELETE", ["assistants", "programs", id]) => match server.chat.uninstall(id) {
            Ok(true) => json_response(stream, "200 OK", &json!({"ok": true})),
            Ok(false) => json_response(stream, "404 Not Found", &json!({"error": "This program no longer exists."})),
            Err(e) => failed(stream, e),
        },
        // {name, password}: it stays logged in, so the password is asked for.
        ("POST", ["assistants"]) => {
            if ctx.status.source == crate::login::password::Source::None {
                return json_response(stream, "403 Forbidden", &json!({"error": NO_PASSWORD}));
            }
            let args: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
            let name = args["name"].as_str().unwrap_or("").trim();
            if name.is_empty() {
                return json_response(stream, "400 Bad Request", &json!({"error": "Give the assistant a name."}));
            }
            if let Err(e) = try_password(server, device, &ctx.config, args["password"].as_str().unwrap_or("")) {
                return password_refused(server, stream, e);
            }
            match server.assistants.add(name) {
                Ok((a, key)) => json_response(stream, "200 OK", &json!({"id": a.id, "name": a.name, "key": key, "addresses": addresses(server)})),
                Err(e) => failed(stream, e),
            }
        }
        ("POST" | "PATCH", ["assistants", id]) => {
            let args: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
            match server.assistants.change(id, args["name"].as_str().filter(|n| !n.trim().is_empty()), args["user_sessions"].as_bool()) {
                Ok(true) => json_response(stream, "200 OK", &json!({"ok": true})),
                Ok(false) => json_response(stream, "404 Not Found", &not_found),
                Err(e) => failed(stream, e),
            }
        }
        ("DELETE", ["assistants", id]) => match server.assistants.remove(id) {
            Ok(true) => json_response(stream, "200 OK", &json!({"ok": true})),
            Ok(false) => json_response(stream, "404 Not Found", &not_found),
            Err(e) => failed(stream, e),
        },
        _ => Err(Box::new(NoRoute)),
    }
}
