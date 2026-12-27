//! The FileChooser portal: apps' file dialogs, drawn by the page (which lists
//! folders through session/files.rs). Part of the backend in portal.rs.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use serde_json::{Value as Json, json};
use zbus::object_server::ObjectServer;
use zbus::{OwnedObjectPath, OwnedVariant, Variant};

use crate::server::polkit::{Slot, Wait};
use crate::services::portal::{Ctx, ReqKind, Request};

/// A file dialog's choice, as the FileChooser portal sends it: id, label,
/// options (id, label; none: a checkbox), the one chosen at first.
type Choice = (String, String, Vec<(String, String)>, String);

pub(super) struct FileChooser {
    pub(super) ctx: Ctx,
}

type Filter = (String, Vec<(u32, String)>);

pub(super) fn opt<T: TryFrom<Variant<'static>>>(o: &HashMap<String, OwnedVariant>, k: &str) -> Option<T> {
    let v: Variant<'static> = o.get(k)?.try_clone().ok()?.into();
    // Options may come wrapped in a variant.
    let v = match v {
        Variant::Variant(inner) => *inner,
        v => v,
    };
    T::try_from(v).ok()
}

/// A path given as bytes (NUL-terminated).
fn bytes_path(o: &HashMap<String, OwnedVariant>, k: &str) -> Option<String> {
    let b: Vec<u8> = opt(o, k)?;
    let b: Vec<u8> = b.into_iter().take_while(|&c| c != 0).collect();
    (!b.is_empty()).then(|| String::from_utf8_lossy(&b).into_owned())
}

fn filters_json(filters: &[Filter]) -> Json {
    Json::Array(
        filters
            .iter()
            .map(|(name, rules)| {
                let globs: Vec<&str> = rules.iter().filter(|(k, _)| *k == 0).map(|(_, p)| p.as_str()).collect();
                let mimes: Vec<&str> = rules.iter().filter(|(k, _)| *k == 1).map(|(_, p)| p.as_str()).collect();
                json!({"name": name, "globs": globs, "mimes": mimes})
            })
            .collect(),
    )
}

impl FileChooser {
    async fn dialog(&self, server: &ObjectServer, handle: OwnedObjectPath, mut msg: Json, filters: Vec<Filter>, choices_in: &[Choice]) -> (u32, HashMap<String, OwnedVariant>) {
        let slot = Arc::new(Slot::new());
        let id = {
            let mut g = self.ctx.shared.lock().unwrap();
            let id = g.next;
            g.next += 1;
            msg["id"] = id.into();
            g.dialogs.insert(id, (msg.clone(), slot.clone()));
            id
        };
        let _ = server.at(&handle, Request { ctx: self.ctx.clone(), kind: ReqKind::Dialog(id) }).await;
        let _ = self.ctx.to_page.send(msg);
        let reply = Wait(slot).await;
        let _ = server.remove::<Request, _>(&handle).await;
        let Some(uris) = reply["uris"].as_array().filter(|u| !u.is_empty()) else {
            return (1, HashMap::new());
        };
        let uris: Vec<String> = uris.iter().filter_map(|u| u.as_str().map(String::from)).collect();
        let mut results: HashMap<String, OwnedVariant> = HashMap::new();
        if let Ok(v) = OwnedVariant::try_from(Variant::from(uris)) {
            results.insert("uris".into(), v);
        }
        if let Some(f) = reply["filter"].as_u64().and_then(|i| filters.get(i as usize))
            && let Ok(v) = OwnedVariant::try_from(Variant::from(f.clone())) {
            results.insert("current_filter".into(), v);
        }
        let chosen: Vec<(String, String)> = choices_in
            .iter()
            .map(|(cid, _, _, default)| (cid.clone(), reply["choices"][cid.as_str()].as_str().map(String::from).unwrap_or_else(|| default.clone())))
            .collect();
        if !chosen.is_empty()
            && let Ok(v) = OwnedVariant::try_from(Variant::from(chosen)) {
            results.insert("choices".into(), v);
        }
        (0, results)
    }

    fn common(&self, mode: &str, app_id: &str, parent: &str, title: &str, options: &HashMap<String, OwnedVariant>) -> (Json, Vec<Filter>, Vec<Choice>) {
        let filters: Vec<Filter> = opt(options, "filters").unwrap_or_default();
        let current: Option<Filter> = opt(options, "current_filter");
        let choices: Vec<Choice> = opt(options, "choices").unwrap_or_default();
        let current_index = current.and_then(|c| filters.iter().position(|f| *f == c));
        let msg = json!({
            "t": "file_chooser", "mode": mode, "app": app_id, "parent": parent, "title": title,
            "accept": opt::<String>(options, "accept_label"),
            "multiple": opt::<bool>(options, "multiple").unwrap_or(false),
            "directory": opt::<bool>(options, "directory").unwrap_or(false),
            "filters": filters_json(&filters), "filter": current_index,
            "choices": choices.iter().map(|(id, label, opts, def)| json!({"id": id, "label": label, "options": opts, "default": def})).collect::<Vec<_>>(),
            "folder": bytes_path(options, "current_folder"),
            "name": opt::<String>(options, "current_name"),
            "file": bytes_path(options, "current_file"),
            "home": std::env::var("HOME").unwrap_or_default(),
        });
        (msg, filters, choices)
    }
}

#[zbus::interface(name = "org.freedesktop.impl.portal.FileChooser")]
impl FileChooser {
    async fn open_file(
        &self,
        #[zbus(object_server)] server: &ObjectServer,
        handle: OwnedObjectPath,
        app_id: String,
        parent_window: String,
        title: String,
        options: HashMap<String, OwnedVariant>,
    ) -> (u32, HashMap<String, OwnedVariant>) {
        let (msg, filters, choices) = self.common("open", &app_id, &parent_window, &title, &options);
        self.dialog(server, handle, msg, filters, &choices).await
    }

    async fn save_file(
        &self,
        #[zbus(object_server)] server: &ObjectServer,
        handle: OwnedObjectPath,
        app_id: String,
        parent_window: String,
        title: String,
        options: HashMap<String, OwnedVariant>,
    ) -> (u32, HashMap<String, OwnedVariant>) {
        let (mut msg, filters, choices) = self.common("save", &app_id, &parent_window, &title, &options);
        // Saving over a file: start where it is, with its name.
        if let Some(f) = msg["file"].as_str().map(PathBuf::from) {
            if msg["folder"].is_null() {
                msg["folder"] = f.parent().map(|p| p.display().to_string()).into();
            }
            if msg["name"].is_null() {
                msg["name"] = f.file_name().map(|n| n.to_string_lossy().into_owned()).into();
            }
        }
        self.dialog(server, handle, msg, filters, &choices).await
    }

    async fn save_files(
        &self,
        #[zbus(object_server)] server: &ObjectServer,
        handle: OwnedObjectPath,
        app_id: String,
        parent_window: String,
        title: String,
        options: HashMap<String, OwnedVariant>,
    ) -> (u32, HashMap<String, OwnedVariant>) {
        let (mut msg, filters, choices) = self.common("save_files", &app_id, &parent_window, &title, &options);
        let files: Vec<Vec<u8>> = opt(&options, "files").unwrap_or_default();
        msg["files"] = files.iter().map(|b| String::from_utf8_lossy(&b.iter().copied().take_while(|&c| c != 0).collect::<Vec<u8>>()).into_owned()).collect::<Vec<_>>().into();
        msg["directory"] = true.into();
        self.dialog(server, handle, msg, filters, &choices).await
    }

    #[zbus(property)]
    fn version(&self) -> u32 {
        4
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folder_options_are_paths() {
        // Apps send folders as NUL-terminated byte arrays (`ay`), sometimes in a variant.
        let bytes = b"/tmp/some folder\0".to_vec();
        for v in [Variant::from(bytes.clone()), Variant::Variant(Box::new(Variant::from(bytes.clone())))] {
            let o = HashMap::from([("current_folder".to_string(), OwnedVariant::try_from(v).unwrap())]);
            assert_eq!(bytes_path(&o, "current_folder").as_deref(), Some("/tmp/some folder"));
        }
    }
}
