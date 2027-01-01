//! This device, the password and locking, other devices, login services.

use super::*;

pub(super) fn device_json(server: &Server, d: &crate::login::access::Device, current: &crate::login::access::Device, lock: &crate::login::access::Lock) -> Value {
    let open = server.conns.lock().unwrap().get(&d.id).map_or(0, Vec::len);
    let locks = d.kind != crate::login::access::Kind::Ticket;
    json!({
        "id": d.id, "name": d.name, "kind": d.kind, "browser": d.browser, "created": d.created, "last_seen": d.last_seen,
        "current": d.id == current.id, "open": open, "user": d.user, "method": d.method, "service": d.service, "expires": d.expires,
        "state": d.state(lock, crate::login::access::now()),
        "lock_after": if locks { d.lock_secs(lock) } else { 0 }, "lock_custom": d.lock_after != 0,
        "active": d.active.max(d.created),
        "tailnet": server.tailscale.owner(&d.id),
    })
}

pub(super) fn route(stream: &mut Conn, a: &Api) -> Answer {
    use crate::login::access::State;
    use crate::login::password::Source;
    let Api { server, req, parts, body, device, ctx } = *a;
    let local = ctx.local;
    let bad = |stream: &mut Conn, e: String| json_response(stream, "400 Bad Request", &json!({"error": e}));
    match (req.method.as_str(), parts) {
        ("GET", ["me"]) => {
            let retry = server.access.get(&device.id).map_or(0, |d| d.retry_at());
            json_renewing(
                stream,
                a,
                &json!({"device": device_json(server, device, device, &ctx.lock), "local": local, "state": ctx.state, "password": ctx.status.source, "retry_at": retry, "min_password": crate::login::password::MIN_LEN}),
            )
        }
        // The password, on a locked device.
        ("POST", ["unlock"]) => {
            if ctx.state == State::Setup {
                return json_response(stream, "409 Conflict", &json!({"error": "No password is set yet."}));
            }
            if ctx.state == State::Ok {
                return json_response(stream, "200 OK", &json!({"ok": true}));
            }
            let args: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
            if let Err(e) = try_password(server, device, &ctx.config, args["password"].as_str().unwrap_or("")) {
                return password_refused(server, stream, e);
            }
            server.access.unlock(&device.id, ctx.status.epoch.unwrap_or(0));
            tracing::info!("{} unlocked", device.name);
            json_response(stream, "200 OK", &json!({"ok": true}))
        }
        // Set the first password, or change it ({current, new}). Every other
        // device locks (and stays paired).
        ("POST", ["password"]) => {
            let args: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
            let new = args["new"].as_str().unwrap_or("");
            match ctx.status.source {
                Source::Config => {
                    return json_response(stream, "409 Conflict", &json!({"error": "The password is set by the system (password_file, password_hash or WEBDE_PASSWORD) and can only be changed there."}));
                }
                Source::Stored => {
                    if ctx.state != State::Ok {
                        return json_response(stream, "401 Unauthorized", &json!({"error": "locked"}));
                    }
                    if let Err(e) = try_password(server, device, &ctx.config, args["current"].as_str().unwrap_or("")) {
                        return password_refused(server, stream, e);
                    }
                }
                Source::None => {}
            }
            if let Err(e) = crate::login::password::check_new(new) {
                return bad(stream, e);
            }
            let epoch = match server.password.set(new) {
                Ok(e) => e,
                Err(e) => return json_response(stream, "500 Internal Server Error", &json!({"error": e})),
            };
            server.access.unlock(&device.id, epoch);
            sweep(server);
            json_response(stream, "200 OK", &json!({"ok": true}))
        }
        // Input on the kiosk (it locks when left idle).
        ("POST", ["active"]) => {
            server.access.touch(&device.id, &ctx.lock);
            json_response(stream, "200 OK", &json!({"ok": true}))
        }
        ("GET", ["devices"]) => {
            let list: Vec<Value> = server.access.list().iter().map(|d| device_json(server, d, device, &ctx.lock)).collect();
            let services: Vec<Value> = server.trust.services().iter().map(|s| json!({"id": s.id, "name": s.name, "url": s.url, "paired": s.paired})).collect();
            let links = ctx.config.device_links;
            json_response(
                stream,
                "200 OK",
                &json!({"devices": list, "reachable": server.served().reachable(), "services": services, "device_links": links, "password": ctx.status.source, "lock_defaults": {"device": ctx.lock.device_secs, "kiosk": ctx.lock.kiosk_secs}}),
            )
        }
        // A one-time link for another device.
        ("POST", ["devices"]) => {
            if !ctx.config.device_links {
                return json_response(stream, "403 Forbidden", &json!({"error": "Login links for other devices are turned off."}));
            }
            if ctx.status.source == Source::None {
                return json_response(stream, "403 Forbidden", &json!({"error": "Set a WebDE password first, under Devices & login in Settings."}));
            }
            let args: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
            let name = args["name"].as_str().unwrap_or("");
            let token = match crate::login::access::new_link(&server.dir, name, crate::login::access::Kind::Device) {
                Ok(t) => t,
                Err(e) => return json_response(stream, "500 Internal Server Error", &json!({"error": e.to_string()})),
            };
            let urls = link_urls(server.tls.is_some(), server.port, req.header("host"), &token, &server.served());
            let qr = urls.first().and_then(|u| crate::login::access::qr_svg(u));
            tracing::info!("login link made for a device named {name:?}");
            let code = crate::login::access::show_code(&token);
            json_response(stream, "200 OK", &json!({"urls": urls, "qr": qr, "code": code, "expires": crate::login::access::now() + crate::login::access::LINK_TTL.as_secs(), "reachable": server.served().reachable()}))
        }
        ("POST" | "PATCH", ["devices", id]) => {
            let args: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
            // Its lock time: needs the password (a stolen, unlocked device
            // mustn't be able to keep itself unlocked).
            if let Some(secs) = args["lock_after"].as_u64() {
                if let Err(e) = try_password(server, device, &ctx.config, args["password"].as_str().unwrap_or("")) {
                    return password_refused(server, stream, e);
                }
                server.access.unlock(&device.id, ctx.status.epoch.unwrap_or(0));
                return if server.access.set_lock_after(id, secs) {
                    json_response(stream, "200 OK", &json!({"ok": true}))
                } else {
                    json_response(stream, "404 Not Found", &json!({"error": "This device is no longer logged in."}))
                };
            }
            match args["name"].as_str() {
                Some(name) if server.access.rename(id, name) => json_response(stream, "200 OK", &json!({"ok": true})),
                Some(_) => json_response(stream, "404 Not Found", &json!({"error": "This device is no longer logged in."})),
                None => bad(stream, "expected a name".into()),
            }
        }
        // Log a device out (this one too), closing what it has open.
        ("DELETE", ["devices", id]) => {
            if !server.access.remove(id) {
                return json_response(stream, "404 Not Found", &json!({"error": "This device is no longer logged in."}));
            }
            drop_device(server, id);
            if *id == device.id {
                let [old, new] = server.access.clear_cookies();
                return respond(stream, "200 OK", "application/json", b"{\"ok\":true}", &[("Set-Cookie", &old), ("Set-Cookie", &new)]);
            }
            json_response(stream, "200 OK", &json!({"ok": true}))
        }
        // A pairing code for a login service (see trust.rs).
        ("POST", ["login-services"]) => match crate::login::trust::new_code(&server.dir) {
            Ok(code) => json_response(stream, "200 OK", &json!({"code": code, "instance": server.trust.instance(), "expires": crate::login::access::now() + crate::login::trust::CODE_TTL.as_secs()})),
            Err(e) => json_response(stream, "500 Internal Server Error", &json!({"error": e.to_string()})),
        },
        // Unpair one: it can't log anyone in any more, and the devices it
        // logged in are logged out.
        ("DELETE", ["login-services", id]) => {
            if !server.trust.unpair(id) {
                return json_response(stream, "404 Not Found", &json!({"error": "This login service is no longer paired."}));
            }
            let gone = server.access.remove_from_service(id, None);
            for d in &gone {
                drop_device(server, d);
            }
            tracing::info!("login service {id} unpaired; {} devices logged out", gone.len());
            if gone.contains(&device.id) {
                let [old, new] = server.access.clear_cookies();
                return respond(stream, "200 OK", "application/json", b"{\"ok\":true}", &[("Set-Cookie", &old), ("Set-Cookie", &new)]);
            }
            json_response(stream, "200 OK", &json!({"ok": true}))
        }
        _ => Err(Box::new(NoRoute)),
    }
}
