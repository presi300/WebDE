//! The Access portal: a question to the user for another portal, such as
//! whether an app may use the camera. The page asks it. Part of the backend
//! in portal.rs.
//!
//! The answer is kept by the portal itself, in its permission store, per app;
//! apps it can't name share one entry, "". Settings lists and forgets the
//! camera's.

use std::collections::HashMap;
use std::sync::Arc;

use serde_json::{Value as Json, json};
use zbus::object_server::ObjectServer;
use zbus::zvariant::{OwnedObjectPath, OwnedValue, Value};

use crate::logging::OrLog;
use crate::server::polkit::{Slot, Wait};
use crate::services::portal::{Ctx, ReqKind, Request};
use crate::services::portal_files::opt;

/// A choice in the dialog: id, label, options (id, label; none: a checkbox),
/// the one chosen at first.
type Choice = (String, String, Vec<(String, String)>, String);

pub(super) struct Access {
    pub(super) ctx: Ctx,
}

#[zbus::interface(name = "org.freedesktop.impl.portal.Access")]
impl Access {
    #[allow(clippy::too_many_arguments)] // The portal's.
    async fn access_dialog(
        &self,
        #[zbus(object_server)] server: &ObjectServer,
        handle: OwnedObjectPath,
        app_id: String,
        _parent_window: String,
        title: String,
        subtitle: String,
        body: String,
        options: HashMap<String, OwnedValue>,
    ) -> zbus::fdo::Result<(u32, HashMap<String, OwnedValue>)> {
        let text = |k: &str| opt::<String>(&options, k).unwrap_or_default();
        let choices: Vec<Choice> = opt(&options, "choices").unwrap_or_default();
        let slot = Arc::new(Slot::new());
        let (id, msg) = {
            let mut g = self.ctx.shared.lock().unwrap();
            let id = g.next;
            g.next += 1;
            let msg = json!({
                "t": "access", "id": id, "app": app_id, "title": title, "subtitle": subtitle, "body": body,
                // The portal says what it's about only with its icon.
                "camera": text("icon").starts_with("camera-web"), "allow": text("grant_label"), "deny": text("deny_label"),
                "choices": choices.iter().map(|(id, label, opts, def)| json!({"id": id, "label": label, "options": opts, "default": def})).collect::<Vec<_>>(),
            });
            g.dialogs.insert(id, (msg.clone(), slot.clone()));
            (id, msg)
        };
        let _ = server.at(&handle, Request { ctx: self.ctx.clone(), kind: ReqKind::Access(id) }).await;
        let _ = self.ctx.to_page.send(msg);
        let reply = Wait(slot).await;
        let _ = server.remove::<Request, _>(&handle).await;
        match reply["allow"].as_bool() {
            Some(true) => {}
            Some(false) => return Ok((1, HashMap::new())),
            // Closed without an answer. An error, because the portal keeps
            // any other answer for good: this way it asks again next time.
            None => return Err(zbus::fdo::Error::Failed("the user didn't answer".into())),
        }
        let chosen: Vec<(String, String)> = choices
            .iter()
            .map(|(id, _, _, default)| (id.clone(), reply["choices"][id.as_str()].as_str().unwrap_or(default).to_string()))
            .collect();
        let mut results = HashMap::new();
        if let Ok(v) = OwnedValue::try_from(Value::from(chosen)) {
            results.insert("choices".to_string(), v);
        }
        Ok((0, results))
    }
}

const STORE: &str = "org.freedesktop.impl.portal.PermissionStore";
const STORE_PATH: &str = "/org/freedesktop/impl/portal/PermissionStore";
/// The camera's place in it.
const CAMERA: (&str, &str) = ("devices", "camera");

/// Tell the page which apps were allowed or refused the camera, having
/// forgotten one first with `forget`. On a thread of its own: the store may
/// have to be started.
pub(super) fn camera_apps(conn: &zbus::blocking::Connection, ctx: &Ctx, forget: Option<String>) {
    let (conn, ctx) = (conn.clone(), ctx.clone());
    std::thread::spawn(move || {
        if let Some(app) = forget {
            conn.call_method(Some(STORE), STORE_PATH, Some(STORE), "DeletePermission", &(CAMERA.0, CAMERA.1, app)).or_warn("camera permissions: forgetting an app");
        }
        // (An error when nothing was ever kept.)
        let kept: HashMap<String, Vec<String>> = conn
            .call_method(Some(STORE), STORE_PATH, Some(STORE), "Lookup", &CAMERA)
            .ok()
            .and_then(|m| m.body().deserialize::<(HashMap<String, Vec<String>>, OwnedValue)>().ok())
            .map(|(apps, _)| apps)
            .unwrap_or_default();
        let mut apps: Vec<(String, bool)> = kept.into_iter().filter_map(|(app, p)| Some((app, p.first()? == "yes"))).collect();
        apps.sort();
        let apps: Vec<Json> = apps.into_iter().map(|(app, allowed)| json!({"app": app, "allowed": allowed})).collect();
        let _ = ctx.to_page.send(json!({"t": "camera_apps", "apps": apps}));
    });
}
