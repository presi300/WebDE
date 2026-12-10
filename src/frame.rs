//! CPU-side image handling: copying shm buffers, flattening a surface tree
//! (root + subsurfaces) into one image per window, diffing against the last
//! frame sent and encoding the changed rectangle for the browser.

use std::sync::Mutex;

use smithay::reexports::wayland_server::protocol::wl_buffer::WlBuffer;
use smithay::reexports::wayland_server::protocol::wl_shm::Format;
use smithay::backend::renderer::buffer_dimensions;
use smithay::reexports::wayland_server::backend::ObjectId;
use smithay::reexports::wayland_server::protocol::wl_output;
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::reexports::wayland_server::Resource;
use smithay::utils::{Logical, Point, Size};
use smithay::wayland::alpha_modifier::AlphaModifierSurfaceCachedState;
use smithay::wayland::compositor::{
    BufferAssignment, Damage, SubsurfaceCachedState, SurfaceAttributes, SurfaceData, TraversalAction, with_states,
    with_surface_tree_upward,
};
use smithay::wayland::shm;
use smithay::wayland::single_pixel_buffer::get_single_pixel_buffer;
use smithay::wayland::viewporter::ViewportCachedState;

/// RGBA pixels, premultiplied alpha.
#[derive(Clone, Debug)]
pub struct Image {
    pub w: u32,
    pub h: u32,
    pub px: Vec<u8>,
}

/// Integer rectangle.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct R {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl R {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> R {
        R { x, y, w, h }
    }

    pub fn union(self, o: R) -> R {
        let (x0, y0) = (self.x.min(o.x), self.y.min(o.y));
        let (x1, y1) = ((self.x + self.w).max(o.x + o.w), (self.y + self.h).max(o.y + o.h));
        R::new(x0, y0, x1 - x0, y1 - y0)
    }

    pub fn intersect(self, o: R) -> Option<R> {
        let (x0, y0) = (self.x.max(o.x), self.y.max(o.y));
        let (x1, y1) = ((self.x + self.w).min(o.x + o.w), (self.y + self.h).min(o.y + o.h));
        (x1 > x0 && y1 > y0).then(|| R::new(x0, y0, x1 - x0, y1 - y0))
    }
}

/// Latest contents of one wl_surface, stored in its data map.
pub type SurfaceBuf = Mutex<Option<Image>>;

pub fn surface_buf(states: &SurfaceData) -> &SurfaceBuf {
    states.data_map.get_or_insert_threadsafe(|| Mutex::new(None))
}

/// What changed on a surface since its window was last composited, in
/// surface-local logical px.
struct PendingDamage(Mutex<Option<R>>);

fn pending_damage(states: &SurfaceData) -> &Mutex<Option<R>> {
    &states.data_map.get_or_insert_threadsafe(|| PendingDamage(Mutex::new(None))).0
}

fn add_damage(states: &SurfaceData, r: R) {
    let mut d = pending_damage(states).lock().unwrap();
    *d = Some(d.map_or(r, |o| o.union(r)));
}

/// Apply a commit's buffer to the surface's CPU copy.
///
/// Only the damaged part of the buffer is copied (and, for dmabufs, read
/// back from the GPU): for a big window where a button changes, that's the
/// difference between a few KB and many MB per frame.
/// True if the app drew: the commit came with a buffer.
pub fn apply_commit(states: &SurfaceData, mut gpu: Option<&mut crate::gpu::Gpu>) -> bool {
    let (assignment, damage, scale, transformed) = {
        let mut guard = states.cached_state.get::<SurfaceAttributes>();
        let attrs = guard.current();
        let transformed = attrs.buffer_transform != wl_output::Transform::Normal;
        (attrs.buffer.take(), std::mem::take(&mut attrs.damage), attrs.buffer_scale.max(1), transformed)
    };
    let buffer = match assignment {
        Some(BufferAssignment::NewBuffer(buffer)) => buffer,
        Some(BufferAssignment::Removed) => {
            *surface_buf(states).lock().unwrap() = None;
            return true;
        }
        None => return false,
    };
    let vp = *states.cached_state.get::<ViewportCachedState>().current();
    let size = buffer_dimensions(&buffer);
    // The damaged region in buffer px: `Some(None)` if nothing changed,
    // `None` if unknown (then everything is copied). Viewports and buffer
    // transforms make the mapping non-trivial; just copy everything then.
    let region: Option<Option<R>> = size.filter(|_| !transformed && vp.src.is_none() && vp.dst.is_none()).map(|sz| {
        damage
            .iter()
            .map(|d| match d {
                Damage::Buffer(r) => R::new(r.loc.x, r.loc.y, r.size.w, r.size.h),
                Damage::Surface(r) => R::new(r.loc.x * scale, r.loc.y * scale, r.size.w * scale, r.size.h * scale),
            })
            .reduce(R::union)
            .and_then(|r| r.intersect(R::new(0, 0, sz.w, sz.h)))
    });

    let mut slot = surface_buf(states).lock().unwrap();
    let mut old = slot.take().filter(|img| size.is_some_and(|s| (s.w as u32, s.h as u32) == (img.w, img.h)));
    let mut patched = None; // Some(region) if `old` was updated in place
    if let Some(img) = old.as_mut() {
        // Unknown damage on a same-size buffer: compare everything, which
        // still beats redrawing everything.
        let full = R::new(0, 0, img.w as i32, img.h as i32);
        match region.unwrap_or(Some(full)) {
            None => patched = Some(None),
            Some(r) => patched = read_into(&buffer, gpu.as_deref_mut(), img, r),
        }
    }
    let img = match patched {
        Some(_) => old,
        None => read_full(&buffer, gpu.as_deref_mut()),
    };
    if let (Some(Some(r)), Some(img), true) = (patched, img.as_ref(), check_damage()) {
        // Debug aid (WEBDE_CHECK_DAMAGE=1): compare against a full copy.
        if let Some(full) = read_full(&buffer, gpu) {
            let bad = img.px.as_chunks::<4>().0.iter().zip(full.px.as_chunks::<4>().0).filter(|(a, b)| a != b).count();
            if bad > 0 {
                tracing::warn!("damage check: {bad} pixels differ after partial copy of {r:?}");
            }
        }
    }
    buffer.release();
    // Explicit sync: done with the buffer (its pixels are copied).
    if let Some(point) = states.cached_state.get::<smithay::wayland::drm_syncobj::DrmSyncobjCachedState>().current().release_point.take()
        && let Err(e) = point.signal() {
        tracing::warn!("explicit sync: can't signal release point: {e}");
    }
    let logical = match (patched, img.as_ref()) {
        (Some(None), _) | (_, None) => None,
        (Some(Some(r)), _) if region.is_some() => {
            // Buffer px to surface px, rounding outwards.
            let (x0, y0) = (r.x.div_euclid(scale), r.y.div_euclid(scale));
            let (x1, y1) = ((r.x + r.w + scale - 1).div_euclid(scale), (r.y + r.h + scale - 1).div_euclid(scale));
            Some(R::new(x0, y0, x1 - x0, y1 - y0))
        }
        // Changed, but buffer px don't map simply to surface px.
        (_, Some(img)) => {
            let l = view(states, img).logical;
            Some(R::new(0, 0, l.w, l.h))
        }
    };
    *slot = img;
    drop(slot);
    if let Some(r) = logical {
        add_damage(states, r);
    }
    true
}

/// Debug: check partial updates against full copies (set at startup).
pub static CHECK_DAMAGE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn check_damage() -> bool {
    CHECK_DAMAGE.load(std::sync::atomic::Ordering::Relaxed)
}

/// Copy a whole client buffer (wl_shm, dmabuf or a single pixel) into a new RGBA image.
pub fn read_full(buffer: &WlBuffer, gpu: Option<&mut crate::gpu::Gpu>) -> Option<Image> {
    let size = buffer_dimensions(buffer)?;
    if size.w <= 0 || size.h <= 0 {
        return None;
    }
    let mut img = Image { w: size.w as u32, h: size.h as u32, px: vec![0; size.w as usize * size.h as usize * 4] };
    read_into(buffer, gpu, &mut img, R::new(0, 0, size.w, size.h))?;
    Some(img)
}

/// Copy rectangle `r` of a client buffer into the same place in `img`
/// (which has the buffer's size). Returns what actually changed
/// (`Some(None)`: nothing), or `None` on failure.
fn read_into(buffer: &WlBuffer, gpu: Option<&mut crate::gpu::Gpu>, img: &mut Image, r: R) -> Option<Option<R>> {
    if let Ok(dmabuf) = smithay::wayland::dmabuf::get_dmabuf(buffer) {
        return gpu?.read_into(dmabuf, img, r);
    }
    if let Ok(pixel) = get_single_pixel_buffer(buffer) {
        return Some(copy_rows(img, r, std::iter::once((0, &pixel.rgba8888()[..])), Convert::None));
    }
    shm_into(buffer, img, r)
}

/// A shared memory buffer's size (None if it isn't one).
pub fn shm_size(buffer: &WlBuffer) -> Option<(u32, u32)> {
    shm::with_buffer_contents(buffer, |_, _, d| (d.width.max(0) as u32, d.height.max(0) as u32)).ok()
}

fn shm_into(buffer: &WlBuffer, img: &mut Image, r: R) -> Option<Option<R>> {
    shm::with_buffer_contents(buffer, |ptr, len, d| {
        // Little-endian ARGB8888 is B, G, R, A in memory.
        let convert = match d.format {
            Format::Argb8888 => Convert::Bgra,
            Format::Xrgb8888 => Convert::BgrxOpaque,
            _ => return None,
        };
        let (w, h, stride, off) = (d.width as usize, d.height as usize, d.stride as usize, d.offset as usize);
        if (w as u32, h as u32) != (img.w, img.h) || off + stride * h > len || stride < w * 4 {
            return None;
        }
        let src = unsafe { std::slice::from_raw_parts(ptr.add(off), stride * h) };
        let (x, n) = (r.x as usize, r.w as usize);
        let rows = (r.y as usize..(r.y + r.h) as usize).map(|y| (y, &src[y * stride + x * 4..y * stride + (x + n) * 4]));
        Some(copy_rows(img, r, rows, convert))
    })
    .ok()
    .flatten()
}

/// Copy pixel rows into rectangle `r` of `img`, only where they differ, and
/// return the bounding box of what actually changed. Each item is (image
/// row, source pixels for r's columns); `convert` maps a source pixel to
/// RGBA (none: it already is).
///
/// Apps (and Xwayland) often report a whole window as damaged when little
/// changed; finding the real change here keeps the rest of the pipeline
/// (compositing, diffing, encoding) small.
pub fn copy_rows<'a>(img: &mut Image, r: R, rows: impl Iterator<Item = (usize, &'a [u8])>, convert: Convert) -> Option<R> {
    let (mut x0, mut y0, mut x1, mut y1) = (usize::MAX, usize::MAX, 0, 0);
    let stride = img.w as usize * 4;
    // Converted rows go through this, then the same fast compare and copy
    // (a call per pixel cost ~15 ms a frame for a big window).
    let mut tmp: Vec<u8> = Vec::new();
    for (y, src) in rows {
        let src: &[u8] = match convert {
            Convert::None => src,
            _ => {
                tmp.clear();
                tmp.extend_from_slice(src);
                convert.apply(&mut tmp);
                &tmp
            }
        };
        let i = y * stride + r.x as usize * 4;
        let dst = &mut img.px[i..i + src.len()];
        if dst == src {
            continue;
        }
        let first = dst.as_chunks::<4>().0.iter().zip(src.as_chunks::<4>().0).position(|(a, b)| a != b).unwrap();
        let last = src.len() / 4 - 1 - dst.as_chunks::<4>().0.iter().rev().zip(src.as_chunks::<4>().0.iter().rev()).position(|(a, b)| a != b).unwrap();
        dst.copy_from_slice(src);
        x0 = x0.min(first);
        x1 = x1.max(last);
        y0 = y0.min(y);
        y1 = y1.max(y);
    }
    (y0 != usize::MAX).then(|| R::new(r.x + x0 as i32, y0 as i32, (x1 - x0 + 1) as i32, (y1 - y0 + 1) as i32))
}

/// How source pixels become RGBA.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Convert {
    /// Already RGBA.
    None,
    /// RGBX: alpha is undefined, make it opaque.
    Opaque,
    /// BGRA (little-endian ARGB8888).
    Bgra,
    /// BGRX (little-endian XRGB8888).
    BgrxOpaque,
}

impl Convert {
    fn apply(self, row: &mut [u8]) {
        match self {
            Convert::None => {}
            Convert::Opaque => row.as_chunks_mut::<4>().0.iter_mut().for_each(|p| p[3] = 255),
            Convert::Bgra => row.as_chunks_mut::<4>().0.iter_mut().for_each(|p| p.swap(0, 2)),
            Convert::BgrxOpaque => row.as_chunks_mut::<4>().0.iter_mut().for_each(|p| {
                p.swap(0, 2);
                p[3] = 255;
            }),
        }
    }
}

/// Every surface in the tree (root + subsurfaces), bottom to top, with its
/// offset from the root surface.
pub fn surface_tree(root: &WlSurface) -> Vec<(WlSurface, Point<i32, Logical>)> {
    fn own_loc(states: &SurfaceData, parent: Point<i32, Logical>) -> Point<i32, Logical> {
        if states.role == Some("subsurface") {
            parent + states.cached_state.get::<SubsurfaceCachedState>().current().location
        } else {
            parent
        }
    }
    let mut out = Vec::new();
    with_surface_tree_upward(
        root,
        Point::from((0, 0)),
        |_, states, loc| TraversalAction::DoChildren(own_loc(states, *loc)),
        |s, states, loc| out.push((s.clone(), own_loc(states, *loc))),
        |_, _, _| true,
    );
    out
}

/// Where a surface's pixels come from and how it's shown.
#[derive(Clone, Copy, PartialEq)]
struct View {
    /// Source rectangle in buffer pixels.
    src: (f64, f64, f64, f64),
    /// Size in logical (CSS) pixels.
    logical: Size<i32, Logical>,
    /// How opaque the app wants it, on top of its pixels' own alpha
    /// (alpha-modifier): 255 leaves them as they are.
    alpha: u8,
}

fn view(states: &SurfaceData, img: &Image) -> View {
    let scale = states.cached_state.get::<SurfaceAttributes>().current().buffer_scale.max(1) as f64;
    let vp = *states.cached_state.get::<ViewportCachedState>().current();
    // wp_viewport.src is in surface coordinates (buffer px / buffer_scale).
    let src = match vp.src {
        Some(r) => (r.loc.x * scale, r.loc.y * scale, r.size.w * scale, r.size.h * scale),
        None => (0.0, 0.0, img.w as f64, img.h as f64),
    };
    let logical = match (vp.dst, vp.src) {
        (Some(d), _) => d,
        (None, Some(r)) => Size::from((r.size.w.round() as i32, r.size.h.round() as i32)),
        (None, None) => Size::from(((img.w as f64 / scale).round() as i32, (img.h as f64 / scale).round() as i32)),
    };
    let alpha = states.cached_state.get::<AlphaModifierSurfaceCachedState>().current().multiplier_f64().map_or(255, |a| (a * 255.0).round() as u8);
    View { src, logical, alpha }
}

fn view_of(states: &SurfaceData) -> Option<View> {
    surface_buf(states).lock().unwrap().as_ref().map(|img| view(states, img))
}

/// A surface's size in logical pixels, if it has content.
pub fn logical_size(states: &SurfaceData) -> Option<Size<i32, Logical>> {
    view_of(states).map(|v| v.logical)
}

/// A changed area: x, y, width, height, in device pixels.
pub type Rect = (u32, u32, u32, u32);
/// A surface of a window's tree as drawn: which, where, and how (if it has
/// content).
type Placement = (ObjectId, Point<i32, Logical>, Option<View>);

/// A window's composited image, kept between frames so only damaged
/// regions need redrawing.
#[derive(Default)]
pub struct Canvas {
    /// What the browser currently shows.
    pub img: Option<Image>,
    /// The surfaces as it was drawn with them; any change there (a size, a
    /// viewport, a fade) means a full redraw.
    layout: Vec<Placement>,
    scale: f64,
}

struct Entry {
    surface: WlSurface,
    loc: Point<i32, Logical>,
    view: Option<View>,
    damage: Option<R>,
}

fn layout(root: &WlSurface) -> Vec<Placement> {
    surface_tree(root).into_iter().map(|(s, loc)| (s.id(), loc, with_states(&s, view_of))).collect()
}

/// Whether the canvas already shows the window as it is.
pub fn up_to_date(root: &WlSurface, scale: f64, canvas: &Canvas) -> bool {
    canvas.img.is_some()
        && canvas.scale == scale
        && canvas.layout == layout(root)
        && surface_tree(root).iter().all(|(s, _)| with_states(s, |st| pending_damage(st).lock().unwrap().is_none()))
}

/// Bring a window's canvas up to date. Returns the root surface's logical
/// size and the device-pixel rectangle that changed (if any), or `None` if
/// the root has no buffer (window not mapped).
/// `exact`: find exactly which pixels changed (for still images). A window
/// sent as video is encoded whole anyway: then the damaged area is redrawn
/// without comparing (two passes less over a frame, the bulk of composing
/// a big window).
pub fn compose_window(root: &WlSurface, scale: f64, canvas: &mut Canvas, exact: bool) -> Option<(Size<i32, Logical>, Vec<Rect>)> {
    let entries: Vec<Entry> = surface_tree(root)
        .into_iter()
        .map(|(surface, loc)| {
            with_states(&surface, |st| Entry {
                view: view_of(st),
                damage: pending_damage(st).lock().unwrap().take(),
                surface: surface.clone(),
                loc,
            })
        })
        .collect();
    let root_logical = entries.iter().find(|e| &e.surface == root)?.view?.logical;
    let dw = (root_logical.w as f64 * scale).round().max(1.0) as u32;
    let dh = (root_logical.h as f64 * scale).round().max(1.0) as u32;
    let bounds = R::new(0, 0, dw as i32, dh as i32);
    let layout: Vec<_> = entries.iter().map(|e| (e.surface.id(), e.loc, e.view)).collect();
    let same = canvas.img.as_ref().is_some_and(|i| (i.w, i.h) == (dw, dh)) && canvas.layout == layout && canvas.scale == scale;
    canvas.layout = layout;
    canvas.scale = scale;

    if !same {
        let mut img = Image { w: dw, h: dh, px: vec![0; (dw * dh * 4) as usize] };
        draw(&entries, root, &mut img, scale, bounds);
        let rects = match canvas.img.as_ref().filter(|p| (p.w, p.h) == (dw, dh)) {
            Some(prev) => diff_rects(&prev.px, false, &img, bounds),
            None => vec![(0, 0, dw, dh)],
        };
        canvas.img = Some(img);
        return Some((root_logical, rects));
    }

    // Logical damage to device px, rounded outwards, plus a pixel of margin
    // for nearest-neighbour scaling.
    let to_dev = |loc: Point<i32, Logical>, r: R| {
        let x0 = ((loc.x + r.x) as f64 * scale).floor() as i32 - 1;
        let y0 = ((loc.y + r.y) as f64 * scale).floor() as i32 - 1;
        let x1 = ((loc.x + r.x + r.w) as f64 * scale).ceil() as i32 + 1;
        let y1 = ((loc.y + r.y + r.h) as f64 * scale).ceil() as i32 + 1;
        R::new(x0, y0, x1 - x0, y1 - y0)
    };
    let damage = entries
        .iter()
        .filter_map(|e| e.damage.map(|d| to_dev(e.loc, d)))
        .reduce(R::union)
        .and_then(|r| r.intersect(bounds));
    let Some(r) = damage else { return Some((root_logical, Vec::new())) };
    let img = canvas.img.as_mut().unwrap();
    if !exact {
        draw(&entries, root, img, scale, r);
        return Some((root_logical, vec![(r.x as u32, r.y as u32, r.w as u32, r.h as u32)]));
    }
    let before = extract(img, r);
    draw(&entries, root, img, scale, r);
    Some((root_logical, diff_rects(&before, true, img, r)))
}

/// Flatten a surface tree into a fresh image (used for cursors).
pub fn compose(root: &WlSurface, scale: f64) -> Option<(Image, Size<i32, Logical>)> {
    let mut c = Canvas::default();
    let (logical, _) = compose_window(root, scale, &mut c, true)?;
    Some((c.img?, logical))
}

/// Draw the surface tree into `clip` of the canvas, bottom to top.
/// Subsurfaces are blended on top and clipped to the root.
fn draw(entries: &[Entry], root: &WlSurface, canvas: &mut Image, scale: f64, clip: R) {
    // The root covers the whole canvas, so when it's the bottom surface it
    // can just be copied; otherwise start from transparent.
    let root_first = entries.first().is_some_and(|e| &e.surface == root);
    if !root_first {
        for y in clip.y..clip.y + clip.h {
            let i = ((y as u32 * canvas.w + clip.x as u32) * 4) as usize;
            canvas.px[i..i + clip.w as usize * 4].fill(0);
        }
    }
    for (i, e) in entries.iter().enumerate() {
        let Some(v) = e.view else { continue };
        with_states(&e.surface, |st| {
            let guard = surface_buf(st).lock().unwrap();
            let Some(img) = guard.as_ref() else { return };
            let dw = (v.logical.w as f64 * scale).round().max(1.0) as u32;
            let dh = (v.logical.h as f64 * scale).round().max(1.0) as u32;
            let dx = (e.loc.x as f64 * scale).round() as i32;
            let dy = (e.loc.y as f64 * scale).round() as i32;
            let blend = !(i == 0 && root_first);
            blit(canvas, img, v.src, (dx, dy, dw, dh), Paint { blend, alpha: v.alpha }, clip);
        });
    }
}

/// The source pixels a destination pixel covers along one axis, with their
/// shares in 256ths: `d` of `dn` destination pixels over `sn` source pixels
/// from `s0`. Scaling down, each destination pixel averages the source
/// pixels under it (a box filter: picking one of them made small text
/// unreadable); scaling up, it's the nearest one.
fn taps(d: i32, s0: f64, sn: f64, dn: u32, max: u32) -> Vec<(u32, u32)> {
    let k = sn / dn as f64;
    let a = s0 + d as f64 * k;
    if k <= 1.0 {
        return vec![(((a + 0.5 * k) as u32).min(max - 1), 256)];
    }
    let b = a + k;
    let mut out: Vec<(u32, u32)> = Vec::new();
    for i in a.floor() as i64..b.ceil() as i64 {
        let cover = (b.min(i as f64 + 1.0) - a.max(i as f64)).max(0.0);
        let w = (cover / k * 256.0).round() as u32;
        if w > 0 {
            out.push(((i.max(0) as u32).min(max - 1), w));
        }
    }
    // The shares add up to exactly 256.
    let sum: u32 = out.iter().map(|t| t.1).sum();
    if let Some(big) = out.iter_mut().max_by_key(|t| t.1) {
        big.1 = (big.1 + 256).saturating_sub(sum);
    }
    out
}

/// How `blit` puts pixels down.
#[derive(Clone, Copy)]
struct Paint {
    /// Blend with what's there (otherwise replace it).
    blend: bool,
    /// Fade the source by this much; 255 doesn't.
    alpha: u8,
}

impl Paint {
    #[inline]
    fn put(self, dst: &mut [u8], src: [u8; 4]) {
        // (Premultiplied: a fade applies to every channel.)
        let src = if self.alpha == 255 { src } else { src.map(|v| ((v as u32 * self.alpha as u32 + 127) / 255) as u8) };
        let alpha = src[3] as u32;
        if !self.blend || alpha == 255 {
            dst.copy_from_slice(&src);
        } else if alpha > 0 {
            for (d, v) in dst.iter_mut().zip(src) {
                *d = (v as u32 + *d as u32 * (255 - alpha) / 255).min(255) as u8;
            }
        }
    }
}

/// Copy (or alpha-blend) `src_rect` of `src` into `dst_rect` of `dst`,
/// limited to `clip`: as is at the same size, averaging when smaller
/// (`taps`), nearest-neighbour when bigger.
fn blit(dst: &mut Image, src: &Image, src_rect: (f64, f64, f64, f64), dst_rect: (i32, i32, u32, u32), paint: Paint, clip: R) {
    let (sx0, sy0, sw, sh) = src_rect;
    let (dx0, dy0, dw, dh) = dst_rect;
    let Some(a) = R::new(dx0, dy0, dw as i32, dh as i32)
        .intersect(clip)
        .and_then(|r| r.intersect(R::new(0, 0, dst.w as i32, dst.h as i32)))
    else {
        return;
    };
    if src.w == 0 || src.h == 0 {
        return;
    }
    let identity = sx0 == 0.0 && sy0 == 0.0 && sw as u32 == dw && sh as u32 == dh && dw == src.w && dh == src.h;
    if !identity && (sw > dw as f64 + 0.5 || sh > dh as f64 + 0.5) {
        let cols: Vec<Vec<(u32, u32)>> = (a.x..a.x + a.w).map(|tx| taps(tx - dx0, sx0, sw, dw, src.w)).collect();
        for ty in a.y..a.y + a.h {
            let rows = taps(ty - dy0, sy0, sh, dh, src.h);
            let drow = ((ty as u32 * dst.w + a.x as u32) * 4) as usize;
            for (i, col) in cols.iter().enumerate() {
                let mut acc = [0u32; 4];
                for &(sy, wy) in &rows {
                    let srow = (sy * src.w) as usize * 4;
                    for &(sx, wx) in col {
                        let si = srow + sx as usize * 4;
                        let w = wy * wx;
                        for (a, &v) in acc.iter_mut().zip(&src.px[si..si + 4]) {
                            *a += v as u32 * w;
                        }
                    }
                }
                let p = acc.map(|v| ((v + 32768) >> 16).min(255) as u8);
                let di = drow + i * 4;
                paint.put(&mut dst.px[di..di + 4], p);
            }
        }
        return;
    }
    let sample = |d: i32, s0: f64, sn: f64, dn: u32, max: u32| {
        if identity { d as u32 } else { ((s0 + (d as f64 + 0.5) * sn / dn as f64) as u32).min(max - 1) }
    };
    let cols: Vec<usize> = (a.x..a.x + a.w).map(|tx| sample(tx - dx0, sx0, sw, dw, src.w) as usize * 4).collect();
    for ty in a.y..a.y + a.h {
        let srow = (sample(ty - dy0, sy0, sh, dh, src.h) * src.w) as usize * 4;
        let drow = ((ty as u32 * dst.w + a.x as u32) * 4) as usize;
        if identity && !paint.blend && paint.alpha == 255 {
            let s = srow + cols[0];
            let n = a.w as usize * 4;
            dst.px[drow..drow + n].copy_from_slice(&src.px[s..s + n]);
            continue;
        }
        for (i, &c) in cols.iter().enumerate() {
            let si = srow + c;
            let di = drow + i * 4;
            paint.put(&mut dst.px[di..di + 4], [src.px[si], src.px[si + 1], src.px[si + 2], src.px[si + 3]]);
        }
    }
}

/// The pixels of rectangle `r`, row by row.
pub fn extract(img: &Image, r: R) -> Vec<u8> {
    let mut out = Vec::with_capacity((r.w * r.h * 4) as usize);
    for y in r.y..r.y + r.h {
        let i = ((y as u32 * img.w + r.x as u32) * 4) as usize;
        out.extend_from_slice(&img.px[i..i + r.w as usize * 4]);
    }
    out
}

/// Bounding box of the pixels that differ between two sets of rows.
/// `rows(i)` gives the i-th row of each.
fn diff_rows<'a>(n: u32, w: u32, rows: impl Fn(u32) -> (&'a [u8], &'a [u8])) -> Option<(u32, u32, u32, u32)> {
    let (mut x0, mut y0, mut x1, mut y1) = (u32::MAX, u32::MAX, 0, 0);
    for y in 0..n {
        let (a, b) = rows(y);
        if a == b {
            continue;
        }
        y0 = y0.min(y);
        y1 = y;
        let first = a.as_chunks::<4>().0.iter().zip(b.as_chunks::<4>().0).position(|(p, q)| p != q).unwrap() as u32;
        let last = w - 1 - a.as_chunks::<4>().0.iter().rev().zip(b.as_chunks::<4>().0.iter().rev()).position(|(p, q)| p != q).unwrap() as u32;
        x0 = x0.min(first);
        x1 = x1.max(last);
    }
    (y0 != u32::MAX).then(|| (x0, y0, x1 - x0 + 1, y1 - y0 + 1))
}

/// Rectangle list (x, y, w, h) covering the pixels that differ in `r`
/// between `old` (rows of `r` only, if `old_is_region`, else a whole image
/// like `img`) and `img`. Separate changes (a spinner here, a hover
/// highlight there) give separate rectangles rather than one box spanning
/// both, as long as that saves a good part of the area.
fn diff_rects(old: &[u8], old_is_region: bool, img: &Image, r: R) -> Vec<Rect> {
    const T: u32 = 64; // tile size
    let (rw, rh) = (r.w as u32, r.h as u32);
    let (tw, th) = (rw.div_ceil(T), rh.div_ceil(T));
    let row_len = rw as usize * 4;
    let old_row = |y: u32| -> &[u8] {
        if old_is_region {
            &old[y as usize * row_len..(y as usize + 1) * row_len]
        } else {
            let i = (((r.y as u32 + y) * img.w + r.x as u32) * 4) as usize;
            &old[i..i + row_len]
        }
    };
    let new_row = |y: u32| -> &[u8] {
        let i = (((r.y as u32 + y) * img.w + r.x as u32) * 4) as usize;
        &img.px[i..i + row_len]
    };
    // Changed tiles.
    let mut tiles = vec![false; (tw * th) as usize];
    let mut any = false;
    for y in 0..rh {
        let (a, b) = (old_row(y), new_row(y));
        if a == b {
            continue;
        }
        for tx in 0..tw {
            let s = (tx * T * 4) as usize;
            let e = (((tx + 1) * T).min(rw) * 4) as usize;
            if a[s..e] != b[s..e] {
                tiles[((y / T) * tw + tx) as usize] = true;
                any = true;
            }
        }
    }
    if !any {
        return Vec::new();
    }
    // Connected groups of changed tiles → bounding boxes (in tiles).
    let mut seen = vec![false; tiles.len()];
    let mut boxes: Vec<(u32, u32, u32, u32)> = Vec::new(); // x0, y0, x1, y1 inclusive
    for start in 0..tiles.len() {
        if !tiles[start] || seen[start] {
            continue;
        }
        let mut stack = vec![start];
        seen[start] = true;
        let (mut x0, mut y0, mut x1, mut y1) = (u32::MAX, u32::MAX, 0, 0);
        while let Some(i) = stack.pop() {
            let (x, y) = (i as u32 % tw, i as u32 / tw);
            (x0, y0, x1, y1) = (x0.min(x), y0.min(y), x1.max(x), y1.max(y));
            let mut visit = |nx: u32, ny: u32| {
                let j = (ny * tw + nx) as usize;
                if tiles[j] && !seen[j] {
                    seen[j] = true;
                    stack.push(j);
                }
            };
            if x > 0 { visit(x - 1, y); }
            if x + 1 < tw { visit(x + 1, y); }
            if y > 0 { visit(x, y - 1); }
            if y + 1 < th { visit(x, y + 1); }
        }
        boxes.push((x0, y0, x1, y1));
    }
    // Merge boxes while that costs little (or there are too many).
    let area = |b: (u32, u32, u32, u32)| ((b.2 - b.0 + 1) * (b.3 - b.1 + 1)) as i64;
    let union = |a: (u32, u32, u32, u32), b: (u32, u32, u32, u32)| (a.0.min(b.0), a.1.min(b.1), a.2.max(b.2), a.3.max(b.3));
    loop {
        let mut best: Option<(usize, usize, i64)> = None;
        for i in 0..boxes.len() {
            for j in i + 1..boxes.len() {
                let extra = area(union(boxes[i], boxes[j])) - area(boxes[i]) - area(boxes[j]);
                if best.is_none_or(|(_, _, e)| extra < e) {
                    best = Some((i, j, extra));
                }
            }
        }
        match best {
            Some((i, j, extra)) if extra <= 1 || boxes.len() > 8 => {
                let u = union(boxes[i], boxes[j]);
                boxes.swap_remove(j);
                boxes[i] = u;
            }
            _ => break,
        }
    }
    // Tighten each box to the pixels that actually changed.
    boxes
        .into_iter()
        .filter_map(|(x0, y0, x1, y1)| {
            let (bx, by) = (x0 * T, y0 * T);
            let (bw, bh) = (((x1 + 1) * T).min(rw) - bx, ((y1 + 1) * T).min(rh) - by);
            let off = (bx * 4) as usize..((bx + bw) * 4) as usize;
            diff_rows(bh, bw, |y| (&old_row(by + y)[off.clone()], &new_row(by + y)[off.clone()]))
                .map(|(x, y, w, h)| (x + bx + r.x as u32, y + by + r.y as u32, w, h))
        })
        .collect()
}

pub fn unpremultiply(p: &[u8], out: &mut Vec<u8>) {
    let a = p[3] as u32;
    if a == 255 || a == 0 {
        out.extend_from_slice(p);
    } else {
        let un = |c: u8| ((c as u32 * 255 + a / 2) / a).min(255) as u8;
        out.extend_from_slice(&[un(p[0]), un(p[1]), un(p[2]), p[3]]);
    }
}

/// Binary cursor message:
/// u8 kind=2 | u32 w | u32 h | i32 hotspot x | i32 hotspot y | RGBA (straight alpha)
pub fn encode_cursor(img: &Image, hotspot: Point<i32, Logical>) -> Vec<u8> {
    let mut out = vec![2u8];
    for v in [img.w, img.h, hotspot.x as u32, hotspot.y as u32] {
        out.extend_from_slice(&v.to_le_bytes());
    }
    for p in img.px.as_chunks::<4>().0 {
        unpremultiply(p, &mut out);
    }
    out
}


#[cfg(test)]
mod tests {
    use super::*;

    const COPY: Paint = Paint { blend: false, alpha: 255 };

    fn checker(w: u32, h: u32) -> Image {
        let mut px = Vec::new();
        for y in 0..h {
            for x in 0..w {
                let v = if (x + y) % 2 == 0 { 255 } else { 0 };
                px.extend_from_slice(&[v, v, v, 255]);
            }
        }
        Image { w, h, px }
    }

    #[test]
    fn scaling_down_averages() {
        // One-pixel black and white squares, at half size: grey, not one
        // of the two (which made text unreadable at a lower resolution).
        let src = checker(8, 8);
        let mut dst = Image { w: 4, h: 4, px: vec![0; 64] };
        blit(&mut dst, &src, (0.0, 0.0, 8.0, 8.0), (0, 0, 4, 4), COPY, R::new(0, 0, 4, 4));
        for p in dst.px.chunks(4) {
            assert!((120..=135).contains(&p[0]), "grey, got {p:?}");
            assert_eq!(p[3], 255);
        }
        // At 75 %, still no pure black or white.
        let mut dst = Image { w: 6, h: 6, px: vec![0; 144] };
        blit(&mut dst, &src, (0.0, 0.0, 8.0, 8.0), (0, 0, 6, 6), COPY, R::new(0, 0, 6, 6));
        assert!(dst.px.chunks(4).all(|p| (64..=192).contains(&p[0])), "{:?}", dst.px);
    }

    #[test]
    fn same_size_and_scaling_up_copy() {
        let src = checker(4, 4);
        let mut dst = Image { w: 4, h: 4, px: vec![0; 64] };
        blit(&mut dst, &src, (0.0, 0.0, 4.0, 4.0), (0, 0, 4, 4), COPY, R::new(0, 0, 4, 4));
        assert_eq!(dst.px, src.px);
        let mut dst = Image { w: 8, h: 8, px: vec![0; 256] };
        blit(&mut dst, &src, (0.0, 0.0, 4.0, 4.0), (0, 0, 8, 8), COPY, R::new(0, 0, 8, 8));
        assert_eq!(&dst.px[0..8], &[255, 255, 255, 255, 255, 255, 255, 255]);
    }

    #[test]
    fn fading() {
        let one = |px: [u8; 4]| Image { w: 1, h: 1, px: px.to_vec() };
        let (whole, at) = ((0.0, 0.0, 1.0, 1.0), (0, 0, 1, 1));
        let clip = R::new(0, 0, 1, 1);
        // Half green over blue, then half of nothing but green.
        let mut dst = one([0, 0, 255, 255]);
        blit(&mut dst, &one([0, 255, 0, 255]), whole, at, Paint { blend: true, alpha: 128 }, clip);
        assert_eq!(dst.px, [0, 128, 127, 255]);
        blit(&mut dst, &one([0, 255, 0, 255]), whole, at, Paint { blend: false, alpha: 128 }, clip);
        assert_eq!(dst.px, [0, 128, 0, 128]);
        // Faded out: what's below shows.
        let mut dst = one([0, 0, 255, 255]);
        blit(&mut dst, &one([0, 255, 0, 255]), whole, at, Paint { blend: true, alpha: 0 }, clip);
        assert_eq!(dst.px, [0, 0, 255, 255]);
    }
}
