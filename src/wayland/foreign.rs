//! Handles for windows (xdg-foreign): an app exports its window and passes
//! the handle to another process, which can put a dialog of its own on that
//! window. Portals get it too, as the window that asks (`parent_window`).
//!
//! smithay 0.7 has this protocol, but doesn't say which window a handle is
//! for, and the file dialog, which the page draws, has to know.

use std::collections::HashMap;

use smithay::reexports::wayland_protocols::xdg::foreign::zv2::server::zxdg_exported_v2::{self, ZxdgExportedV2};
use smithay::reexports::wayland_protocols::xdg::foreign::zv2::server::zxdg_exporter_v2::{self, ZxdgExporterV2};
use smithay::reexports::wayland_protocols::xdg::foreign::zv2::server::zxdg_imported_v2::{self, ZxdgImportedV2};
use smithay::reexports::wayland_protocols::xdg::foreign::zv2::server::zxdg_importer_v2::{self, ZxdgImporterV2};
use smithay::reexports::wayland_server::backend::ClientId;
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::reexports::wayland_server::{Client, DataInit, Dispatch, DisplayHandle, GlobalDispatch, New, Resource};
use smithay::wayland::compositor::with_states;
use smithay::wayland::shell::is_valid_parent;
use smithay::wayland::shell::xdg::{XdgShellHandler, XdgToplevelSurfaceData};

use crate::session::state::State;

/// An exported window.
struct Exported {
    surface: WlSurface,
    /// Those who asked for it by its handle.
    imported: Vec<ZxdgImportedV2>,
}

/// The windows exported now, by handle, and the dialogs put on them.
#[derive(Default)]
pub struct Foreign {
    exported: HashMap<String, Exported>,
    /// Dialogs that have an exported window as their parent, and by which
    /// import.
    dialogs: Vec<(WlSurface, ZxdgImportedV2)>,
}

/// The handle an export or import is about.
pub struct Handle(String);

pub fn init(dh: &DisplayHandle) {
    dh.create_global::<State, ZxdgExporterV2, _>(1, ());
    dh.create_global::<State, ZxdgImporterV2, _>(1, ());
}

impl State {
    /// The window a portal's `parent_window` names: `wayland:` and an
    /// exported handle, or `x11:` and the window's number there.
    pub fn portal_parent(&self, name: &str) -> Option<u32> {
        if let Some(handle) = name.strip_prefix("wayland:") {
            return self.win_for_surface(&self.foreign.exported.get(handle)?.surface);
        }
        let xid = u32::from_str_radix(name.strip_prefix("x11:")?.trim_start_matches("0x"), 16).ok()?;
        self.windows.iter().find(|w| w.x11().is_some_and(|x| x.window_id() == xid)).map(|w| w.id)
    }

    /// Make a window another's dialog, or (None) no longer one.
    fn set_foreign_parent(&mut self, child: &WlSurface, parent: Option<&WlSurface>) {
        let changed = with_states(child, |st| {
            let Some(data) = st.data_map.get::<XdgToplevelSurfaceData>() else { return false };
            let mut role = data.lock().unwrap();
            let changed = role.parent.as_ref() != parent;
            role.parent = parent.cloned();
            changed
        });
        let toplevel = self.xdg_shell_state.toplevel_surfaces().iter().find(|t| t.wl_surface() == child).cloned();
        if let Some(t) = toplevel.filter(|_| changed) {
            self.parent_changed(t);
        }
    }

    /// The dialogs these imports put on a window are on their own again.
    fn orphan(&mut self, imports: &[ZxdgImportedV2]) {
        let (gone, kept) = std::mem::take(&mut self.foreign.dialogs).into_iter().partition(|(_, by)| imports.contains(by));
        self.foreign.dialogs = kept;
        let gone: Vec<(WlSurface, ZxdgImportedV2)> = gone;
        for (child, _) in gone {
            if child.is_alive() {
                self.set_foreign_parent(&child, None);
            }
        }
    }
}

impl GlobalDispatch<ZxdgExporterV2, ()> for State {
    fn bind(_: &mut State, _: &DisplayHandle, _: &Client, new: New<ZxdgExporterV2>, _: &(), init: &mut DataInit<'_, State>) {
        init.init(new, ());
    }
}

impl Dispatch<ZxdgExporterV2, ()> for State {
    fn request(state: &mut State, _: &Client, exporter: &ZxdgExporterV2, request: zxdg_exporter_v2::Request, _: &(), _: &DisplayHandle, init: &mut DataInit<'_, State>) {
        let zxdg_exporter_v2::Request::ExportToplevel { id, surface } = request else { return };
        // (It can't be guessed: whoever has it may put dialogs on the window.)
        let handle = crate::login::access::random_hex(16);
        let exported = init.init(id, Handle(handle.clone()));
        if !with_states(&surface, |st| st.data_map.get::<XdgToplevelSurfaceData>().is_some()) {
            exporter.post_error(zxdg_exporter_v2::Error::InvalidSurface, "only a window can be exported");
            return;
        }
        exported.handle(handle.clone());
        state.foreign.exported.insert(handle, Exported { surface, imported: Vec::new() });
    }
}

impl Dispatch<ZxdgExportedV2, Handle> for State {
    fn request(_: &mut State, _: &Client, _: &ZxdgExportedV2, _: zxdg_exported_v2::Request, _: &Handle, _: &DisplayHandle, _: &mut DataInit<'_, State>) {}

    fn destroyed(state: &mut State, _: ClientId, _: &ZxdgExportedV2, handle: &Handle) {
        let Some(e) = state.foreign.exported.remove(&handle.0) else { return };
        state.orphan(&e.imported);
        for i in &e.imported {
            i.destroyed();
        }
    }
}

impl GlobalDispatch<ZxdgImporterV2, ()> for State {
    fn bind(_: &mut State, _: &DisplayHandle, _: &Client, new: New<ZxdgImporterV2>, _: &(), init: &mut DataInit<'_, State>) {
        init.init(new, ());
    }
}

impl Dispatch<ZxdgImporterV2, ()> for State {
    fn request(state: &mut State, _: &Client, _: &ZxdgImporterV2, request: zxdg_importer_v2::Request, _: &(), _: &DisplayHandle, init: &mut DataInit<'_, State>) {
        let zxdg_importer_v2::Request::ImportToplevel { id, handle } = request else { return };
        let imported = init.init(id, Handle(handle.clone()));
        match state.foreign.exported.get_mut(&handle) {
            Some(e) => e.imported.push(imported),
            None => imported.destroyed(),
        }
    }
}

impl Dispatch<ZxdgImportedV2, Handle> for State {
    fn request(state: &mut State, _: &Client, imported: &ZxdgImportedV2, request: zxdg_imported_v2::Request, handle: &Handle, _: &DisplayHandle, _: &mut DataInit<'_, State>) {
        let zxdg_imported_v2::Request::SetParentOf { surface } = request else { return };
        // (Taken back meanwhile: `destroyed` was sent.)
        let Some(parent) = state.foreign.exported.get(&handle.0).map(|e| e.surface.clone()) else { return };
        let is_window = with_states(&surface, |st| st.data_map.get::<XdgToplevelSurfaceData>().is_some());
        // (The window itself may be gone, with its handle still held.)
        if !is_window || (parent.is_alive() && !is_valid_parent(&surface, &parent)) {
            imported.post_error(zxdg_imported_v2::Error::InvalidSurface, "it can't be that window's dialog");
            return;
        }
        if !parent.is_alive() {
            return;
        }
        state.foreign.dialogs.retain(|(s, _)| *s != surface);
        state.foreign.dialogs.push((surface.clone(), imported.clone()));
        state.set_foreign_parent(&surface, Some(&parent));
    }

    fn destroyed(state: &mut State, _: ClientId, imported: &ZxdgImportedV2, handle: &Handle) {
        if let Some(e) = state.foreign.exported.get_mut(&handle.0) {
            e.imported.retain(|i| i != imported);
        }
        state.orphan(std::slice::from_ref(imported));
    }
}
