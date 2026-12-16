//! Icons apps give their windows (xdg-toplevel-icon): a name in the icon
//! theme, or pixels. Shown instead of the app's own icon (see
//! `State::refresh_icon`).
//!
//! smithay 0.7 has this protocol, but raises a protocol error when a client
//! destroys an icon and then its buffer (the order the protocol asks for),
//! which kills Chromium and Electron apps. Here the pixels are copied when
//! they're given: the protocol forbids changing them afterwards.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use smithay::reexports::wayland_protocols::xdg::toplevel_icon::v1::server::xdg_toplevel_icon_manager_v1::{self, XdgToplevelIconManagerV1};
use smithay::reexports::wayland_protocols::xdg::toplevel_icon::v1::server::xdg_toplevel_icon_v1::{self, XdgToplevelIconV1};
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::reexports::wayland_server::{Client, DataInit, Dispatch, DisplayHandle, GlobalDispatch, New, Resource};
use smithay::wayland::compositor::{Cacheable, with_states};

use crate::picture::pixels::Image;
use crate::picture::surfaces;
use crate::icons;
use crate::session::state::State;

/// The size asked for: big enough for the largest place an icon is shown
/// (a resize's placeholder, 48 px) on a high-density screen.
const WANTED: u32 = 128;
/// Bigger ones are ignored.
const MAX: u32 = 1024;

/// An icon as the app described it.
#[derive(Debug)]
pub struct WindowIcon {
    /// Tells icons apart.
    id: u64,
    name: Option<String>,
    /// The best of the pixels given.
    pixels: Option<Image>,
}

impl WindowIcon {
    pub fn key(&self) -> String {
        format!("own:{}", self.id)
    }

    /// Its image, for the page: by name if the theme has it.
    pub fn image(&self) -> Option<icons::Icon> {
        // (A path isn't a name: it would read any file.)
        let named = self.name.as_deref().filter(|n| !n.contains('/')).and_then(icons::by_name);
        named.or_else(|| self.pixels.as_ref().and_then(|p| crate::picture::encoder::png(p).ok()).map(|data| icons::Icon { mime: "image/png", data }))
    }
}

/// An icon being put together.
#[derive(Default)]
struct Draft {
    name: Option<String>,
    pixels: Option<Image>,
    /// What it became: it can't change after it's on a window.
    used: Option<Arc<WindowIcon>>,
}

#[derive(Default)]
pub struct IconData(Mutex<Draft>);

/// Of two sizes, the one nearer to what's wanted, from above if possible.
fn better(new: u32, old: u32) -> bool {
    if new >= WANTED { old < WANTED || new <= old } else { old < WANTED && new >= old }
}

/// The icon a commit brings: None if it doesn't change, Some(None) for the
/// app's own again.
#[derive(Default)]
struct IconCachedState(Option<Option<Arc<WindowIcon>>>);

impl Cacheable for IconCachedState {
    fn commit(&mut self, _dh: &DisplayHandle) -> Self {
        IconCachedState(self.0.take())
    }

    fn merge_into(self, into: &mut Self, _dh: &DisplayHandle) {
        if self.0.is_some() {
            *into = self;
        }
    }
}

pub fn init(dh: &DisplayHandle) {
    dh.create_global::<State, XdgToplevelIconManagerV1, _>(1, ());
}

impl State {
    /// A window's root surface was committed: its new icon, if it came
    /// with one.
    pub fn icon_commit(&mut self, id: u32, surface: &WlSurface) {
        let Some(icon) = with_states(surface, |st| st.cached_state.get::<IconCachedState>().current().0.take()) else { return };
        if let Some(w) = self.win_mut(id) {
            w.icon = icon;
            self.refresh_icon(id);
        }
    }
}

impl GlobalDispatch<XdgToplevelIconManagerV1, ()> for State {
    fn bind(_: &mut State, _: &DisplayHandle, _: &Client, new: New<XdgToplevelIconManagerV1>, _: &(), init: &mut DataInit<'_, State>) {
        let manager = init.init(new, ());
        manager.icon_size(WANTED as i32);
        manager.done();
    }
}

impl Dispatch<XdgToplevelIconManagerV1, ()> for State {
    fn request(state: &mut State, _: &Client, _: &XdgToplevelIconManagerV1, request: xdg_toplevel_icon_manager_v1::Request, _: &(), _: &DisplayHandle, init: &mut DataInit<'_, State>) {
        match request {
            xdg_toplevel_icon_manager_v1::Request::CreateIcon { id } => {
                init.init(id, IconData::default());
            }
            xdg_toplevel_icon_manager_v1::Request::SetIcon { toplevel, icon } => {
                let icon = icon.and_then(|i| {
                    static NEXT: AtomicU64 = AtomicU64::new(1);
                    let mut d = i.data::<IconData>()?.0.lock().unwrap();
                    if d.used.is_none() {
                        let id = NEXT.fetch_add(1, Ordering::Relaxed);
                        d.used = Some(Arc::new(WindowIcon { id, name: d.name.take(), pixels: d.pixels.take() }));
                    }
                    // (Nothing in it: the app's own.)
                    d.used.clone().filter(|i| i.name.is_some() || i.pixels.is_some())
                });
                if let Some(t) = state.xdg_shell_state.get_toplevel(&toplevel) {
                    with_states(t.wl_surface(), |st| st.cached_state.get::<IconCachedState>().pending().0 = Some(icon));
                }
            }
            _ => {}
        }
    }
}

impl Dispatch<XdgToplevelIconV1, IconData> for State {
    fn request(_: &mut State, _: &Client, icon: &XdgToplevelIconV1, request: xdg_toplevel_icon_v1::Request, data: &IconData, _: &DisplayHandle, _: &mut DataInit<'_, State>) {
        let mut d = data.0.lock().unwrap();
        if d.used.is_some() && !matches!(request, xdg_toplevel_icon_v1::Request::Destroy) {
            icon.post_error(xdg_toplevel_icon_v1::Error::Immutable, "the icon is on a window already");
            return;
        }
        match request {
            xdg_toplevel_icon_v1::Request::SetName { icon_name } => d.name = Some(icon_name),
            xdg_toplevel_icon_v1::Request::AddBuffer { buffer, .. } => match surfaces::shm_size(&buffer) {
                Some((w, h)) if w == h && w > 0 => {
                    if w <= MAX && d.pixels.as_ref().is_none_or(|p| better(w, p.w)) {
                        d.pixels = surfaces::read_full(&buffer).or(d.pixels.take());
                    }
                }
                _ => icon.post_error(xdg_toplevel_icon_v1::Error::InvalidBuffer, "an icon's buffer must be square, and wl_shm"),
            },
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_size_nearest_to_the_wanted_one() {
        let pick = |sizes: &[u32]| sizes.iter().copied().reduce(|old, new| if better(new, old) { new } else { old }).unwrap();
        assert_eq!(pick(&[16, 48, 32]), 48);
        assert_eq!(pick(&[512, 128, 16, 256]), 128);
        assert_eq!(pick(&[64, 512, 256]), 256);
    }
}
