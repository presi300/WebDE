//! The notifications a session keeps for the page's list, and telling apps
//! when theirs close. They come from services/tray.rs and services/portal.rs.

use serde_json::{Value as Json, json};

use crate::session::state::State;

/// How many open notifications a session keeps for its list; past that,
/// the oldest are closed (as expired).
const KEEP_NOTIFICATIONS: usize = 50;

/// A message for the page, on its way: notifications are kept (with the
/// time they came) until they close, for the page's list.
pub fn keep_notification(state: &mut State, mut m: Json) -> Json {
    match m.get("t").and_then(Json::as_str) {
        Some("notify") => {
            let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
            m["time"] = json!(now);
            let id = m["id"].clone();
            state.notifications.retain(|n| n["id"] != id);
            state.notifications.push(m.clone());
            while state.notifications.len() > KEEP_NOTIFICATIONS {
                let old = state.notifications.remove(0);
                if let Some(id) = old["id"].as_u64() {
                    let id = id as u32;
                    state.send_json(json!({"t": "notify_close", "id": id}));
                    notification_closed(state, id, 1);
                }
            }
        }
        Some("notify_close") => {
            let id = m["id"].clone();
            state.notifications.retain(|n| n["id"] != id);
        }
        _ => {}
    }
    m
}

/// The page closed a notification (1 expired, 2 dismissed): tell its app.
pub(super) fn notification_closed(state: &mut State, id: u32, reason: u32) {
    state.notifications.retain(|n| n["id"] != json!(id));
    if id >= crate::services::portal::NOTIFY_BASE {
        if let Some(p) = &state.portal {
            p.send(crate::services::portal::Cmd::NotificationClosed { id });
        }
    } else {
        tray(state, crate::services::tray::Cmd::NotificationClosed { id, reason });
    }
}

pub(super) fn tray(state: &State, cmd: crate::services::tray::Cmd) {
    if let Some(t) = &state.tray {
        t.send(cmd);
    }
}
