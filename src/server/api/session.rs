//! Sessions: list, start, rename, end; closing apps (here or on the host).

use super::*;
use crate::login::assistants::{CHAT, CHAT_NAME};

/// The largest still taken: a few hundred pixels wide, as WebP it's some
/// 10–40 KB; this leaves room for PNG (browsers without a WebP encoder).
const PREVIEW_MAX: usize = 256 << 10;

/// The image's type from its first bytes, if it's one a still may be (what
/// the page says isn't trusted: it's served back as this type).
fn image_type(b: &[u8]) -> Option<&'static str> {
    if b.len() >= 12 && &b[..4] == b"RIFF" && &b[8..12] == b"WEBP" {
        Some("image/webp")
    } else if b.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if b.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("image/jpeg")
    } else {
        None
    }
}

pub(super) fn route(stream: &mut Conn, a: &Api) -> Answer {
    let Api { server, req, parts, body, ctx, device } = *a;
    let single_instance = &ctx.config.session.single_instance_apps;
    let bad = |stream: &mut Conn, e: String| json_response(stream, "400 Bad Request", &json!({"error": e}));
    match (req.method.as_str(), parts) {
        ("GET", ["sessions"]) => {
            let live = sessions::list(&server.dir);
            // Stills of sessions that ended go with them.
            let mut previews = server.previews.lock().unwrap();
            previews.retain(|id, _| live.iter().any(|s| &s.meta.id == id));
            let assistants = server.assistants.list(ctx.config.assistants.expire_days);
            let list: Vec<Value> = live
                .into_iter()
                .map(|s| {
                    let mut v = serde_json::to_value(&s).unwrap();
                    v["preview_at"] = previews.get(&s.meta.id).map(|p| p.at).into();
                    let viewers = viewers(server, &s.meta.id, &device.id);
                    v["attached"] = viewers.as_array().map_or(0, Vec::len).into();
                    v["viewers"] = viewers;
                    // Its assistant's name, while it's still there.
                    v["assistant_name"] = s.meta.assistant.as_ref().and_then(|id| if id == CHAT { Some(CHAT_NAME) } else { assistants.iter().find(|a| a.id == *id).map(|a| a.name.as_str()) }).into();
                    let groups = sessions::apps(&server.dir, &s.meta.id);
                    // All the names, for matching; and per app, for following one.
                    let mut names: Vec<&str> = groups.as_array().into_iter().flatten().flat_map(|g| g["names"].as_array().into_iter().flatten().filter_map(|n| n.as_str())).collect();
                    names.sort();
                    names.dedup();
                    v["apps"] = json!(names);
                    v["app_groups"] = groups.clone();
                    v
                })
                .collect();
            drop(previews);
            let ids: Vec<String> = list.iter().filter_map(|s| s["id"].as_str().map(String::from)).collect();
            let shared = server.sharing.list(&server.dir, &ids, &device.id);
            // Saved layouts of sessions not running (layout.rs).
            let live: Vec<&str> = list.iter().filter_map(|s| s["id"].as_str()).collect();
            let restorable: Vec<Value> = crate::session::layout::saved()
                .into_iter()
                .filter(|l| !live.contains(&l.id.as_str()))
                .map(|l| json!({"id": l.id, "name": l.name, "saved": l.saved, "mobile": l.mobile, "apps": l.apps.iter().map(|a| &a.name).collect::<Vec<_>>()}))
                .collect();
            json_renewing(stream, a, &json!({"sessions": list, "restorable": restorable, "build": sessions::BUILD, "host_apps": crate::server::hostapps::running(&server.dir, single_instance), "single_instance_apps": single_instance, "server_start": server.start_id, "shared_devices": shared, "chat": chat::is_on(&ctx.config), "shell_saved": super::system::shell_saved(server)}))
        }
        // Use a shared device's microphone and speakers in a session, or stop.
        ("POST", ["shared-devices", id, "use"]) => {
            let args: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
            let session = args["session"].as_str().unwrap_or_default();
            if sessions::get(&server.dir, session).is_none() {
                return json_response(stream, "404 Not Found", &json!({"error": "This session has ended."}));
            }
            match server.sharing.choose(&server.dir, id, session, sharing::Parts::from(&args), &device.name) {
                Ok(()) => json_response(stream, "200 OK", &json!({"ok": true})),
                Err(e) => json_response(stream, "409 Conflict", &json!({"error": e})),
            }
        }
        // Asked every few seconds while a Sessions list is open: it reads
        // every process, so it isn't part of GET sessions (asked by every tab).
        ("GET", ["sessions", "usage"]) => json_response(stream, "200 OK", &json!({"usage": crate::server::monitor::usage(&server.dir)})),
        ("POST", ["sessions"]) => {
            let args: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
            let config = match session_config(server) {
                Ok(c) => c,
                Err(e) => return bad(stream, e),
            };
            let base = if args["mobile"].as_bool() == Some(true) { "Phone" } else { "Session" };
            let name = args["name"].as_str().map(String::from).unwrap_or_else(|| {
                let names: Vec<String> = sessions::list(&server.dir).into_iter().map(|s| s.meta.name).collect();
                (1..).map(|i| format!("{base} {i}")).find(|n| !names.contains(n)).unwrap()
            });
            let created = {
                let _guard = server.creating.lock().unwrap();
                sessions::create(&server.dir, &name, args["mobile"].as_bool().unwrap_or(false), &config)
            };
            match created {
                Ok(s) => {
                    print_session(&s);
                    json_response(stream, "200 OK", &serde_json::to_value(&s)?)
                }
                Err(e) => json_response(stream, "500 Internal Server Error", &json!({"error": e.to_string()})),
            }
        }
        ("POST" | "PATCH", ["sessions", id]) => {
            let args: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
            match args["name"].as_str() {
                Some(name) if sessions::rename(&server.dir, id, name) => json_response(stream, "200 OK", &json!({"ok": true})),
                Some(_) => json_response(stream, "404 Not Found", &json!({"error": "This session has ended."})),
                None => bad(stream, "expected a name".into()),
            }
        }
        // Single-instance apps running outside WebDE: ask them to quit.
        ("POST", ["host-apps", "close"]) => {
            let args: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
            let names: Vec<String> = args["names"].as_array().into_iter().flatten().filter_map(|n| n.as_str().map(String::from)).collect();
            let n = crate::server::hostapps::close(&server.dir, single_instance, &names);
            json_response(stream, "200 OK", &json!({"closed": n}))
        }
        ("POST", ["sessions", id, "close-apps"]) => {
            let args: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
            if sessions::get(&server.dir, id).is_none() {
                return json_response(stream, "404 Not Found", &json!({"error": "This session has ended."}));
            }
            let msg = json!({"t": "close_apps", "names": args["names"], "pids": args["pids"], "mode": args["mode"]}).to_string();
            match control(server, id, &msg) {
                Ok(()) => json_response(stream, "200 OK", &json!({"ok": true})),
                Err(e) => json_response(stream, "500 Internal Server Error", &json!({"error": e.to_string()})),
            }
        }
        // A still of its desktop, from the page showing it.
        ("POST", ["sessions", id, "preview"]) => {
            if sessions::get(&server.dir, id).is_none() {
                return json_response(stream, "404 Not Found", &json!({"error": "This session has ended."}));
            }
            let Some(ctype) = image_type(body).filter(|_| body.len() <= PREVIEW_MAX) else {
                return bad(stream, format!("expected a WebP, PNG or JPEG image of at most {} KB", PREVIEW_MAX >> 10));
            };
            let preview = Preview { image: body.to_vec(), ctype, at: crate::login::access::now() };
            server.previews.lock().unwrap().insert(id.to_string(), preview);
            json_response(stream, "200 OK", &json!({"ok": true}))
        }
        ("GET", ["sessions", id, "preview"]) => {
            // A copy: not locked while it's sent (a slow link).
            let found = server.previews.lock().unwrap().get(*id).map(|p| (p.ctype, p.image.clone()));
            match found {
                Some((ctype, image)) => respond(stream, "200 OK", ctype, &image, &[("Cache-Control", "no-store"), ("X-Content-Type-Options", "nosniff")]),
                None => json_response(stream, "404 Not Found", &json!({"error": "no preview"})),
            }
        }
        ("POST", ["sessions", id, "restore"]) => {
            let config = match session_config(server) {
                Ok(c) => c,
                Err(e) => return bad(stream, e),
            };
            let restored = {
                let _guard = server.creating.lock().unwrap();
                sessions::restore(&server.dir, id, &config)
            };
            match restored {
                Ok(s) => {
                    tracing::info!("session {id} restored from the web client");
                    print_session(&s);
                    json_response(stream, "200 OK", &serde_json::to_value(&s)?)
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => json_response(stream, "404 Not Found", &json!({"error": e.to_string()})),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => json_response(stream, "409 Conflict", &json!({"error": e.to_string()})),
                Err(e) => json_response(stream, "500 Internal Server Error", &json!({"error": e.to_string()})),
            }
        }
        // Forget a saved layout.
        ("DELETE", ["sessions", id, "layout"]) => {
            crate::session::layout::remove(id);
            json_response(stream, "200 OK", &json!({"ok": true}))
        }
        ("DELETE", ["sessions", id]) => {
            if sessions::end(&server.dir, id) {
                tracing::info!("session {id} ended from the web client");
                server.previews.lock().unwrap().remove(*id);
                json_response(stream, "200 OK", &json!({"ok": true}))
            } else {
                json_response(stream, "404 Not Found", &json!({"error": "This session has ended."}))
            }
        }
        _ => Err(Box::new(NoRoute)),
    }
}
