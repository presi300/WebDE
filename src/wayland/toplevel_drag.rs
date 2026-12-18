//! Windows that move with a drag and drop (xdg-toplevel-drag): a browser
//! tab or a dock pulled out of its window becomes a window under the
//! pointer, and goes back in where it's dropped on a tab bar.
//!
//! The app runs an ordinary drag (see dnd.rs) and says which window goes
//! with it. The page moves it, as it does any window: it's told which one
//! and where the pointer holds it, once the window is shown and the drag
//! is on, and keeps it out of the pointer's way, so the drag's target is
//! what's below.

use serde_json::{Value, json};
use smithay::reexports::wayland_protocols::xdg::toplevel_drag::v1::server::xdg_toplevel_drag_manager_v1::{self, XdgToplevelDragManagerV1};
use smithay::reexports::wayland_protocols::xdg::toplevel_drag::v1::server::xdg_toplevel_drag_v1::{self, XdgToplevelDragV1};
use smithay::reexports::wayland_server::backend::ClientId;
use smithay::reexports::wayland_server::protocol::wl_data_device_manager::DndAction;
use smithay::reexports::wayland_server::protocol::wl_data_source::{EVT_DND_DROP_PERFORMED_SINCE, WlDataSource};
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::reexports::wayland_server::{Client, DataInit, Dispatch, DisplayHandle, GlobalDispatch, New, Resource};

use crate::session::state::State;

pub struct ToplevelDrag {
    object: XdgToplevelDragV1,
    source: WlDataSource,
    /// The window that goes with it, and where the pointer holds it (from
    /// its geometry's corner).
    window: Option<(WlSurface, i32, i32)>,
    /// The drag is on.
    active: bool,
    /// What the app under the pointer would do with a drop.
    action: DndAction,
}

pub fn init(dh: &DisplayHandle) {
    dh.create_global::<State, XdgToplevelDragManagerV1, _>(1, ());
}

impl State {
    fn active_drag(&mut self) -> Option<&mut ToplevelDrag> {
        self.toplevel_drags.iter_mut().find(|d| d.active)
    }

    /// Where the pointer holds a window that goes with the drag in
    /// progress (None if it doesn't).
    pub fn dragged_at(&self, surface: &WlSurface) -> Option<Value> {
        let (w, x, y) = self.toplevel_drags.iter().find(|d| d.active)?.window.as_ref()?;
        (w == surface).then(|| json!({"x": x, "y": y}))
    }

    /// Tell the page to move the drag's window, if it's shown already
    /// (otherwise it hears when the window is announced).
    fn send_dragged(&mut self) {
        let Some((surface, ..)) = self.active_drag().and_then(|d| d.window.clone()) else { return };
        if let Some(id) = self.win_for_surface(&surface).filter(|id| self.win(*id).is_some_and(|w| w.mapped)) {
            let at = self.dragged_at(&surface);
            self.send_to(id, json!({"t": "drag_window", "id": id, "drag": at}));
        }
    }

    pub fn toplevel_drag_started(&mut self, source: Option<&WlDataSource>) {
        for d in &mut self.toplevel_drags {
            d.active = Some(&d.source) == source;
        }
        self.send_dragged();
    }

    pub fn toplevel_drag_ended(&mut self) {
        for d in &mut self.toplevel_drags {
            d.active = false;
        }
    }

    /// The drag reached another surface, or one said what it would do with
    /// a drop.
    pub fn toplevel_drag_action(&mut self, action: DndAction) {
        if let Some(d) = self.active_drag() {
            d.action = action;
        }
    }

    /// The drag is about to be dropped. smithay calls a drop nobody takes
    /// cancelled, and the app would put the tab back where it came from;
    /// with a window in hand, it was dropped right here. (The protocol
    /// has both events one after the other in that case.)
    pub fn toplevel_drag_drop(&mut self) {
        if let Some(d) = self.active_drag()
            && d.window.is_some()
            && d.action.is_empty()
            && d.source.version() >= EVT_DND_DROP_PERFORMED_SINCE {
            d.source.dnd_drop_performed();
        }
    }

    /// A window was hidden or closed: it no longer goes with a drag.
    pub fn toplevel_drag_detach(&mut self, surface: &WlSurface) {
        for d in &mut self.toplevel_drags {
            if d.window.as_ref().is_some_and(|(w, ..)| w == surface) {
                d.window = None;
            }
        }
    }
}

impl GlobalDispatch<XdgToplevelDragManagerV1, ()> for State {
    fn bind(_: &mut State, _: &DisplayHandle, _: &Client, new: New<XdgToplevelDragManagerV1>, _: &(), init: &mut DataInit<'_, State>) {
        init.init(new, ());
    }
}

impl Dispatch<XdgToplevelDragManagerV1, ()> for State {
    fn request(state: &mut State, _: &Client, manager: &XdgToplevelDragManagerV1, request: xdg_toplevel_drag_manager_v1::Request, _: &(), _: &DisplayHandle, init: &mut DataInit<'_, State>) {
        if let xdg_toplevel_drag_manager_v1::Request::GetXdgToplevelDrag { id, data_source } = request {
            let object = init.init(id, ());
            if state.toplevel_drags.iter().any(|d| d.source == data_source) {
                manager.post_error(xdg_toplevel_drag_manager_v1::Error::InvalidSource, "the source has a toplevel drag already");
                return;
            }
            state.toplevel_drags.push(ToplevelDrag { object, source: data_source, window: None, active: false, action: DndAction::empty() });
        }
    }
}

impl Dispatch<XdgToplevelDragV1, ()> for State {
    fn request(state: &mut State, _: &Client, object: &XdgToplevelDragV1, request: xdg_toplevel_drag_v1::Request, _: &(), _: &DisplayHandle, _: &mut DataInit<'_, State>) {
        let Some(i) = state.toplevel_drags.iter().position(|d| d.object == *object) else { return };
        match request {
            xdg_toplevel_drag_v1::Request::Attach { toplevel, x_offset, y_offset } => {
                let mapped = |s: &WlSurface| state.windows.iter().any(|w| w.surface() == s && w.mapped);
                if state.toplevel_drags[i].window.as_ref().is_some_and(|(s, ..)| mapped(s)) {
                    object.post_error(xdg_toplevel_drag_v1::Error::ToplevelAttached, "the drag has a window already");
                    return;
                }
                if let Some(t) = state.xdg_shell_state.get_toplevel(&toplevel) {
                    state.toplevel_drags[i].window = Some((t.wl_surface().clone(), x_offset, y_offset));
                    state.send_dragged();
                }
            }
            xdg_toplevel_drag_v1::Request::Destroy if state.toplevel_drags[i].active => {
                object.post_error(xdg_toplevel_drag_v1::Error::OngoingDrag, "the drag is still on");
            }
            _ => {}
        }
    }

    fn destroyed(state: &mut State, _: ClientId, object: &XdgToplevelDragV1, _: &()) {
        state.toplevel_drags.retain(|d| d.object != *object);
    }
}
