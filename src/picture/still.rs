//! A window as one still picture, with what's open over it (menus,
//! tooltips): what an AI assistant sees of it (session/assistant.rs).

use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::utils::{Logical, Point, Size};

use crate::picture::frame;
use crate::picture::gpu::Gpu;
use crate::picture::pixels::{Image, Paint, R, blit};

/// Where there's no window (beside a menu that reaches out of it): a grey
/// that's neither a light nor a dark app's own.
const NOTHING: u8 = 128;

/// Draw `parts` (each a window's surface, and where its corner is in the
/// picture) on top of each other, into a picture of `size`, `scale` times as
/// big. None if the first of them has nothing to show.
pub fn still(parts: &[(WlSurface, Point<i32, Logical>)], size: Size<i32, Logical>, scale: f64, mut gpu: Option<&mut Gpu>) -> Option<Image> {
    let px = |v: i32| (v as f64 * scale).round() as i32;
    let (w, h) = (px(size.w).max(1), px(size.h).max(1));
    let mut out = Image { w: w as u32, h: h as u32, px: vec![255; w as usize * h as usize * 4] };
    out.px.as_chunks_mut::<4>().0.iter_mut().for_each(|p| p[..3].fill(NOTHING));
    for (i, (surface, at)) in parts.iter().enumerate() {
        let img = match frame::look(surface, scale, gpu.as_deref_mut()) {
            Some(img) => img,
            None if i == 0 => return None,
            None => continue,
        };
        let whole = (0.0, 0.0, img.w as f64, img.h as f64);
        blit(&mut out, &img, whole, (px(at.x), px(at.y), img.w, img.h), Paint { blend: true, alpha: 255 }, R::new(0, 0, w, h));
    }
    Some(out)
}
