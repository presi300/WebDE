//! How video players' frames encode colours (color-representation-v1). Their
//! GPU buffers hold brightness and colour apart (YUV), and what RGB that
//! makes depends on the video: the GPU is told when it reads the buffer
//! (`Dmabuf::set_yuv_encoding`, our addition to smithay).
//!
//! smithay 0.7 doesn't have this protocol.

use std::sync::Mutex;

use smithay::backend::allocator::dmabuf::{Dmabuf, YuvEncoding, YuvMatrix};
use smithay::backend::allocator::{Buffer, Fourcc};
use smithay::reexports::wayland_protocols::wp::color_representation::v1::server::wp_color_representation_manager_v1::{self, WpColorRepresentationManagerV1};
use smithay::reexports::wayland_protocols::wp::color_representation::v1::server::wp_color_representation_surface_v1::{self, AlphaMode, Coefficients, Range, WpColorRepresentationSurfaceV1};
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::reexports::wayland_server::{Client, DataInit, Dispatch, DisplayHandle, GlobalDispatch, New, Resource, WEnum, Weak};
use smithay::wayland::compositor::{Cacheable, SurfaceData, with_states};

use crate::session::state::State;

/// The encodings we take. (For RGB there's only one, `Identity`.)
const MATRICES: [(Coefficients, YuvMatrix); 3] =
    [(Coefficients::Bt709, YuvMatrix::Bt709), (Coefficients::Bt601, YuvMatrix::Bt601), (Coefficients::Bt2020, YuvMatrix::Bt2020)];

/// Videos at least this tall are HD, which has its own standard.
const HD_HEIGHT: i32 = 720;

/// What the app said about a surface's buffers, if anything.
#[derive(Clone, Copy, Default)]
struct YuvCachedState(Option<YuvEncoding>);

impl Cacheable for YuvCachedState {
    fn commit(&mut self, _dh: &DisplayHandle) -> Self {
        *self
    }

    fn merge_into(self, into: &mut Self, _dh: &DisplayHandle) {
        *into = self;
    }
}

/// Set if the surface has its `wp_color_representation_surface_v1` (it may
/// have one).
#[derive(Default)]
struct Described(Mutex<bool>);

/// Tell the GPU how a committed buffer encodes colours. If the app didn't
/// say: as videos of its size usually do.
pub fn describe(states: &SurfaceData, buffer: &Dmabuf) {
    if !is_yuv(buffer.format().code) {
        return;
    }
    let told = states.cached_state.get::<YuvCachedState>().current().0;
    let usual = YuvEncoding { matrix: if buffer.size().h >= HD_HEIGHT { YuvMatrix::Bt709 } else { YuvMatrix::Bt601 }, full_range: false };
    buffer.set_yuv_encoding(Some(told.unwrap_or(usual)));
}

fn is_yuv(code: Fourcc) -> bool {
    use Fourcc::*;
    matches!(
        code,
        Nv12 | Nv21 | Nv16 | Nv61 | Nv24 | Nv42 | P010 | P012 | P016 | P210 | Yuv410 | Yvu410 | Yuv411 | Yvu411 | Yuv420 | Yvu420 | Yuv422 | Yvu422 | Yuv444 | Yvu444 | Yuyv | Yvyu | Uyvy | Vyuy | Ayuv | Xyuv8888 | Y210 | Y212 | Y216 | Y410 | Y412 | Y416
    )
}

pub fn init(dh: &DisplayHandle) {
    dh.create_global::<State, WpColorRepresentationManagerV1, _>(1, ());
}

impl GlobalDispatch<WpColorRepresentationManagerV1, ()> for State {
    fn bind(_: &mut State, _: &DisplayHandle, _: &Client, new: New<WpColorRepresentationManagerV1>, _: &(), init: &mut DataInit<'_, State>) {
        let manager = init.init(new, ());
        manager.supported_alpha_mode(AlphaMode::PremultipliedElectrical);
        manager.supported_coefficients_and_ranges(Coefficients::Identity, Range::Full);
        for (c, _) in MATRICES {
            manager.supported_coefficients_and_ranges(c, Range::Limited);
            manager.supported_coefficients_and_ranges(c, Range::Full);
        }
        manager.done();
    }
}

impl Dispatch<WpColorRepresentationManagerV1, ()> for State {
    fn request(_: &mut State, _: &Client, manager: &WpColorRepresentationManagerV1, request: wp_color_representation_manager_v1::Request, _: &(), _: &DisplayHandle, init: &mut DataInit<'_, State>) {
        if let wp_color_representation_manager_v1::Request::GetSurface { id, surface } = request {
            let taken = with_states(&surface, |st| std::mem::replace(&mut *st.data_map.get_or_insert_threadsafe(Described::default).0.lock().unwrap(), true));
            init.init(id, surface.downgrade());
            if taken {
                manager.post_error(wp_color_representation_manager_v1::Error::SurfaceExists, "the surface has a color representation already");
            }
        }
    }
}

impl Dispatch<WpColorRepresentationSurfaceV1, Weak<WlSurface>> for State {
    fn request(_: &mut State, _: &Client, it: &WpColorRepresentationSurfaceV1, request: wp_color_representation_surface_v1::Request, surface: &Weak<WlSurface>, _: &DisplayHandle, _: &mut DataInit<'_, State>) {
        use wp_color_representation_surface_v1::{Error, Request};
        let surface = surface.upgrade().ok();
        let set = |encoding| {
            if let Some(s) = &surface {
                with_states(s, |st| st.cached_state.get::<YuvCachedState>().pending().0 = encoding);
            }
        };
        match request {
            Request::Destroy => {
                set(None);
                if let Some(s) = &surface {
                    with_states(s, |st| *st.data_map.get_or_insert_threadsafe(Described::default).0.lock().unwrap() = false);
                }
            }
            _ if surface.is_none() => it.post_error(Error::Inert, "its surface is gone"),
            Request::SetAlphaMode { alpha_mode } => {
                if alpha_mode != WEnum::Value(AlphaMode::PremultipliedElectrical) {
                    it.post_error(Error::AlphaMode, "only premultiplied (electrical) alpha is supported");
                }
            }
            Request::SetCoefficientsAndRange { coefficients, range } => {
                let full_range = match range {
                    WEnum::Value(Range::Full) => true,
                    WEnum::Value(Range::Limited) => false,
                    _ => return it.post_error(Error::Coefficients, "unknown range"),
                };
                match MATRICES.iter().find(|(c, _)| coefficients == WEnum::Value(*c)) {
                    Some(&(_, matrix)) => set(Some(YuvEncoding { matrix, full_range })),
                    None if coefficients == WEnum::Value(Coefficients::Identity) && full_range => set(None),
                    None => it.post_error(Error::Coefficients, "unsupported coefficients and range"),
                }
            }
            Request::SetChromaLocation { chroma_location } => {
                // Up to half a colour sample's shift, and no say over it in
                // how the GPU reads the buffer: only checked.
                if matches!(chroma_location, WEnum::Unknown(_)) {
                    it.post_error(Error::ChromaLocation, "unknown chroma location");
                }
            }
            _ => {}
        }
    }
}
