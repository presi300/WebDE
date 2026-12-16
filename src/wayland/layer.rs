//! wlr-layer-shell: surfaces apps pin to the desktop's edges or layers
//! (bars, launchers, notifications, wallpapers, overlays). WebDE's own shell
//! is the web page, but apps may need the protocol (Discord's overlay, for
//! one, and launchers such as fuzzel).
//!
//! smithay's `LayerMap` places them on the output (the browser's desktop
//! area): anchors, margins, and exclusive zones, which shrink the area
//! maximized windows fill (the page is told: `work_area`). The page shows
//! each one at the position given, stacked by layer: background and bottom
//! under the windows, top and overlay above them.

use serde_json::{Value, json};
use smithay::desktop::{LayerSurface as MappedLayer, WindowSurfaceType, layer_map_for_output};
use smithay::reexports::wayland_server::protocol::{wl_output::WlOutput, wl_surface::WlSurface};
use smithay::utils::SERIAL_COUNTER;
use smithay::wayland::compositor::with_states;
use smithay::wayland::shell::wlr_layer::{
    KeyboardInteractivity, Layer, LayerSurface, LayerSurfaceCachedState, LayerSurfaceData, WlrLayerShellHandler,
    WlrLayerShellState,
};
use smithay::wayland::shell::xdg::PopupSurface;

use crate::wayland::focus::KbFocus;
use crate::session::state::{State, Win, WinKind};

fn layer_index(l: Layer) -> u8 {
    match l {
        Layer::Background => 0,
        Layer::Bottom => 1,
        Layer::Top => 2,
        Layer::Overlay => 3,
    }
}

fn keyboard(surface: &WlSurface) -> KeyboardInteractivity {
    with_states(surface, |s| s.cached_state.get::<LayerSurfaceCachedState>().current().keyboard_interactivity)
}

impl State {
    /// Where the page shows a layer surface, and how.
    pub fn layer_placement(&self, w: &Win) -> Option<Value> {
        let WinKind::Layer { surface, namespace } = &w.kind else { return None };
        let map = layer_map_for_output(&self.desk_output);
        let mapped = map.layer_for_surface(surface.wl_surface(), WindowSurfaceType::TOPLEVEL)?;
        let geo = map.layer_geometry(mapped)?;
        let kb = match keyboard(surface.wl_surface()) {
            KeyboardInteractivity::None => "none",
            KeyboardInteractivity::Exclusive => "exclusive",
            KeyboardInteractivity::OnDemand => "on_demand",
        };
        Some(json!({"id": w.id, "namespace": namespace, "layer": layer_index(mapped.layer()), "x": geo.loc.x, "y": geo.loc.y, "keyboard": kb}))
    }

    /// Lay the layer surfaces out again (a surface changed, the desktop
    /// was resized) and tell the page what moved.
    pub fn arrange_layers(&mut self) {
        let zone = {
            let mut map = layer_map_for_output(&self.desk_output);
            map.arrange();
            map.non_exclusive_zone()
        };
        let mut msgs = Vec::new();
        for i in 0..self.windows.len() {
            let w = &self.windows[i];
            if !matches!(w.kind, WinKind::Layer { .. }) {
                continue;
            }
            let Some(p) = self.layer_placement(w) else { continue };
            let w = &mut self.windows[i];
            w.pos = (p["x"].as_i64().unwrap_or(0) as i32, p["y"].as_i64().unwrap_or(0) as i32).into();
            if w.mapped && w.sent_geo_layer.as_ref() != Some(&p) {
                let mut m = p.clone();
                m["t"] = "layer_moved".into();
                msgs.push(m);
            }
            w.sent_geo_layer = Some(p);
        }
        let work = json!({"t": "work_area", "x": zone.loc.x, "y": zone.loc.y, "w": zone.size.w, "h": zone.size.h});
        if self.work_area_sent.as_ref() != Some(&work) {
            self.work_area_sent = Some(work.clone());
            self.tell_x11_work_area();
            msgs.push(work);
        }
        for m in msgs {
            self.send_json(m);
        }
    }

    /// Where X11 apps may put their menus and windows: the screen they know
    /// also has the room under the shell's bars.
    pub fn tell_x11_work_area(&self) {
        let zone = layer_map_for_output(&self.desk_output).non_exclusive_zone();
        if let Some(xwm) = &self.xwm {
            let _ = xwm.set_work_area(zone);
        }
    }

    /// A layer surface committed (its root), after `refresh_mapped`.
    pub fn layer_commit(&mut self, id: u32) {
        let Some(w) = self.win(id) else { return };
        let WinKind::Layer { surface, namespace } = &w.kind else { return };
        let (surface, namespace, mapped, shown) = (surface.clone(), namespace.clone(), w.mapped, w.layer_shown);
        let wl = surface.wl_surface().clone();
        let initial_sent = || {
            with_states(&wl, |s| s.data_map.get::<LayerSurfaceData>().map(|d| d.lock().unwrap().initial_configure_sent)).unwrap_or(true)
        };

        // Shown, then a commit without a buffer: hidden. It leaves the
        // layout (its exclusive zone frees up), and starts over like a new
        // surface: its next commit gets a configure first.
        if !mapped && shown {
            self.win_mut(id).unwrap().layer_shown = false;
            {
                let mut map = layer_map_for_output(&self.desk_output);
                if let Some(l) = map.layer_for_surface(&wl, WindowSurfaceType::TOPLEVEL).cloned() {
                    map.unmap_layer(&l);
                }
            }
            with_states(&wl, |s| {
                if let Some(d) = s.data_map.get::<LayerSurfaceData>() {
                    d.lock().unwrap().initial_configure_sent = false;
                }
            });
            let had_keyboard = self.seat.get_keyboard().and_then(|k| k.current_focus()) == Some(KbFocus::Wayland(wl.clone()));
            self.arrange_layers();
            if had_keyboard {
                self.restore_focus();
            }
            return;
        }
        {
            let mut map = layer_map_for_output(&self.desk_output);
            if map.layer_for_surface(&wl, WindowSurfaceType::TOPLEVEL).is_none() {
                let _ = map.map_layer(&MappedLayer::new(surface.clone(), namespace));
            }
        }
        let configured = initial_sent();
        self.arrange_layers();
        if !configured {
            // The first commit is answered with the size it gets.
            surface.send_configure();
        }
        if !mapped {
            return;
        }
        let first = !shown;
        self.win_mut(id).unwrap().layer_shown = true;
        // Exclusive keyboard on the top layers (a launcher, an overlay
        // that wants typing): it gets the keyboard when it appears.
        let exclusive = keyboard(&wl) == KeyboardInteractivity::Exclusive
            && layer_map_for_output(&self.desk_output)
                .layer_for_surface(&wl, WindowSurfaceType::TOPLEVEL)
                .is_some_and(|l| matches!(l.layer(), Layer::Top | Layer::Overlay));
        let kb = self.seat.get_keyboard().unwrap();
        if exclusive && (first || kb.current_focus().is_none()) && kb.current_focus() != Some(KbFocus::Wayland(wl.clone())) {
            kb.set_focus(self, Some(KbFocus::Wayland(wl)), SERIAL_COUNTER.next_serial());
        }
    }

    /// The pointer pressed a button on window `id`: a layer surface that
    /// takes the keyboard on demand gets it; clicking anything else gives it
    /// back to the focused window.
    pub fn layer_click(&mut self, id: Option<u32>) {
        let kb = self.seat.get_keyboard().unwrap();
        let clicked = id.and_then(|id| self.win(id));
        match clicked.map(|w| &w.kind) {
            Some(WinKind::Layer { surface, .. }) => {
                let wl = surface.wl_surface().clone();
                if keyboard(&wl) != KeyboardInteractivity::None && kb.current_focus() != Some(KbFocus::Wayland(wl.clone())) {
                    kb.set_focus(self, Some(KbFocus::Wayland(wl)), SERIAL_COUNTER.next_serial());
                }
            }
            Some(WinKind::Popup { .. }) => {}
            _ => {
                if self.layer_has_keyboard() {
                    self.restore_focus();
                }
            }
        }
    }

    /// A layer surface has the keyboard.
    fn layer_has_keyboard(&self) -> bool {
        let Some(KbFocus::Wayland(f)) = self.seat.get_keyboard().and_then(|k| k.current_focus()) else { return false };
        self.win_for_surface(&f).and_then(|id| self.win(id)).is_some_and(|w| matches!(w.kind, WinKind::Layer { .. }))
    }

    /// Keyboard back to the window the page has focused.
    fn restore_focus(&mut self) {
        let id = self.focused;
        crate::session::browser::set_focus(self, id);
    }
}

impl WlrLayerShellHandler for State {
    fn shell_state(&mut self) -> &mut WlrLayerShellState {
        &mut self.layer_shell_state
    }

    fn new_layer_surface(&mut self, surface: LayerSurface, _output: Option<WlOutput>, _layer: Layer, namespace: String) {
        tracing::debug!("layer surface \"{namespace}\"");
        let wl = surface.wl_surface().clone();
        let mapped = MappedLayer::new(surface.clone(), namespace.clone());
        if let Err(e) = layer_map_for_output(&self.desk_output).map_layer(&mapped) {
            tracing::warn!("layer surface \"{namespace}\": {e}");
        }
        self.add_window(WinKind::Layer { surface, namespace }, wl);
    }

    fn new_popup(&mut self, parent: LayerSurface, popup: PopupSurface) {
        // A layer surface's popups are made without a parent and given one
        // here, before their first commit: place them now.
        let (Some(parent), Some(id)) = (self.win_for_surface(parent.wl_surface()), self.win_for_surface(popup.wl_surface())) else { return };
        let positioner = popup.with_pending_state(|s| s.positioner);
        let geo = self.place_popup(parent, positioner);
        popup.with_pending_state(|s| s.geometry = geo);
        if let Some(Win { kind: WinKind::Popup { parent: p, geo: g, .. }, .. }) = self.win_mut(id) {
            *p = parent;
            *g = geo;
        }
    }

    fn layer_destroyed(&mut self, surface: LayerSurface) {
        let wl = surface.wl_surface().clone();
        {
            let mut map = layer_map_for_output(&self.desk_output);
            if let Some(l) = map.layer_for_surface(&wl, WindowSurfaceType::TOPLEVEL).cloned() {
                map.unmap_layer(&l);
            }
        }
        let had_keyboard = self.seat.get_keyboard().and_then(|k| k.current_focus()) == Some(KbFocus::Wayland(wl.clone()));
        self.remove_window(&wl);
        self.arrange_layers();
        if had_keyboard {
            self.restore_focus();
        }
    }
}

smithay::delegate_layer_shell!(State);
