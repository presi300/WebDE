//! What each surface shows: its latest buffer (shared memory is copied, GPU
//! buffers are kept until they're needed), what changed in it, and where and
//! how big it is in its window.

use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use smithay::reexports::wayland_server::protocol::wl_buffer::WlBuffer;
use smithay::reexports::wayland_server::protocol::wl_shm::Format;
use smithay::backend::allocator::dmabuf::Dmabuf;
use smithay::backend::renderer::buffer_dimensions;
use smithay::backend::renderer::gles::GlesTexture;
use smithay::backend::renderer::sync::SyncPoint;
use smithay::reexports::wayland_server::protocol::wl_output;
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::utils::{Logical, Point, Size};
use smithay::wayland::alpha_modifier::AlphaModifierSurfaceCachedState;
use smithay::wayland::compositor::{
    BufferAssignment, Damage, SubsurfaceCachedState, SurfaceAttributes, SurfaceData, TraversalAction, with_states,
    with_surface_tree_upward,
};
use smithay::wayland::drm_syncobj::{DrmSyncPoint, DrmSyncobjCachedState};
use smithay::wayland::shm;
use smithay::wayland::single_pixel_buffer::get_single_pixel_buffer;
use smithay::wayland::viewporter::ViewportCachedState;

use crate::picture::pixels::{Image, R};

/// Latest contents of one wl_surface, stored in its data map.
pub type SurfaceBuf = Mutex<Option<Content>>;

/// What a surface shows. Shared memory is copied as it's committed; a GPU
/// buffer is kept, and read back when its window is composed (`read_held`):
/// reading takes milliseconds, and an app that draws faster than the frame
/// rate cap, or out of sight, commits many frames nobody will see. A window
/// sent as video isn't read at all: its buffers are drawn as they are
/// (`draw_window`), and stay until newer ones come.
#[derive(Default)]
pub struct Content {
    /// The buffer's size.
    pub(super) w: u32,
    pub(super) h: u32,
    /// Its pixels, behind by what `held` has (none yet: by all of it).
    pub(super) img: Option<Image>,
    pub(super) held: Option<Held>,
    /// `img` on the GPU, if there's no buffer there to draw.
    pub(super) tex: Option<GlesTexture>,
    /// Buffers newer ones have replaced, for `free_spent` to give back.
    pub(super) spent: Vec<Held>,
}

/// A GPU buffer that's still to be read. The app gets it back once this is
/// dropped: read, or gone with its surface. A buffer replaced by a newer one
/// before it was read goes back with `free_spent`.
pub(super) struct Held {
    pub(super) buffer: WlBuffer,
    pub(super) dmabuf: Dmabuf,
    /// Explicit sync: signalled when we're done with the buffer.
    pub(super) release_point: Option<DrmSyncPoint>,
    /// What the image doesn't have yet, also from buffers before this one.
    pub(super) stale: Region,
    /// What changed since it was last drawn on the GPU.
    pub(super) fresh: Parts,
    /// The GPU is done drawing it then.
    pub(super) drawn: Option<SyncPoint>,
    /// The app committed the same buffer again: it's not free yet.
    pub(super) recommitted: bool,
}

impl Drop for Held {
    fn drop(&mut self) {
        if !self.recommitted {
            self.buffer.release();
        }
        signal_release(self.release_point.take());
    }
}

/// A changed part of a buffer, in its pixels: `Some(None)` if nothing did,
/// `None` if unknown (then all of it is compared).
pub(super) type Region = Option<Option<R>>;

pub(super) fn join(a: Region, b: Region) -> Region {
    Some(match (a?, b?) {
        (Some(a), Some(b)) => Some(a.union(b)),
        (a, b) => a.or(b),
    })
}

/// The same, part by part: a video and a blinking caret that change together
/// aren't all that's between them.
pub(super) type Parts = Option<Vec<R>>;

/// More parts than this are taken as one around them all.
const MOST_FRESH: usize = 16;

pub(super) fn join_parts(a: Parts, b: Parts) -> Parts {
    let mut parts = a?;
    for r in b? {
        if !parts.iter().any(|p| p.intersect(r) == Some(r)) {
            parts.retain(|p| r.intersect(*p) != Some(*p));
            parts.push(r);
        }
    }
    if parts.len() > MOST_FRESH {
        parts = parts.into_iter().reduce(R::union).into_iter().collect();
    }
    Some(parts)
}

/// Explicit sync: the app may have the buffer back.
fn signal_release(point: Option<DrmSyncPoint>) {
    if let Some(point) = point
        && let Err(e) = point.signal() {
        tracing::warn!("explicit sync: can't signal release point: {e}");
    }
}

pub fn surface_buf(states: &SurfaceData) -> &SurfaceBuf {
    states.data_map.get_or_insert_threadsafe(|| Mutex::new(None))
}

/// What changed on a surface since its window was last composited, in
/// surface-local logical px.
struct PendingDamage(Mutex<Option<R>>);

pub(super) fn pending_damage(states: &SurfaceData) -> &Mutex<Option<R>> {
    &states.data_map.get_or_insert_threadsafe(|| PendingDamage(Mutex::new(None))).0
}

fn add_damage(states: &SurfaceData, r: R) {
    let mut d = pending_damage(states).lock().unwrap();
    *d = Some(d.map_or(r, |o| o.union(r)));
}

/// Take a commit's buffer as the surface's contents: a GPU buffer is kept
/// for `read_held`, others are copied now.
/// True if the app drew: the commit came with a buffer.
pub fn apply_commit(states: &SurfaceData) -> bool {
    let (assignment, damage, transformed) = {
        let mut guard = states.cached_state.get::<SurfaceAttributes>();
        let attrs = guard.current();
        let transformed = attrs.buffer_transform != wl_output::Transform::Normal;
        (attrs.buffer.take(), std::mem::take(&mut attrs.damage), transformed)
    };
    let buffer = match assignment {
        Some(BufferAssignment::NewBuffer(buffer)) => buffer,
        Some(BufferAssignment::Removed) => {
            *surface_buf(states).lock().unwrap() = None;
            return true;
        }
        None => return false,
    };
    let release_point = states.cached_state.get::<DrmSyncobjCachedState>().current().release_point.take();
    let mut slot = surface_buf(states).lock().unwrap();
    let Some((w, h)) = buffer_dimensions(&buffer).filter(|s| s.w > 0 && s.h > 0).map(|s| (s.w as u32, s.h as u32)) else {
        *slot = None;
        buffer.release();
        signal_release(release_point);
        return true;
    };
    // With a buffer transform, what changed is unknown.
    let parts: Parts = (!transformed).then(|| {
        let view = view(states, (w, h));
        damage
            .iter()
            .filter_map(|d| match d {
                Damage::Buffer(r) => R::new(r.loc.x, r.loc.y, r.size.w, r.size.h).intersect(R::new(0, 0, w as i32, h as i32)),
                Damage::Surface(r) => view.to_buffer(R::new(r.loc.x, r.loc.y, r.size.w, r.size.h)),
            })
            .collect()
    });
    let region: Region = parts.as_ref().map(|p| p.iter().copied().reduce(R::union));

    let mut content = match slot.take() {
        Some(c) if (c.w, c.h) == (w, h) => c,
        // (The old buffers may still be in use: they go back in turn.)
        Some(c) => Content { w, h, spent: c.spent.into_iter().chain(c.held).collect(), ..Default::default() },
        None => Content { w, h, ..Default::default() },
    };
    let (region, fresh) = match content.held.take() {
        Some(old) => {
            let both = (join(old.stale, region), join_parts(old.fresh.clone(), parts));
            content.spent.push(old);
            both
        }
        None => (region, join_parts(Some(Vec::new()), parts)),
    };
    content.spent.retain_mut(|b| {
        b.recommitted = b.buffer == buffer;
        !b.recommitted
    });
    if let Ok(dmabuf) = smithay::wayland::dmabuf::get_dmabuf(&buffer) {
        crate::wayland::yuv::describe(states, dmabuf);
        let held = Held { dmabuf: dmabuf.clone(), buffer, release_point, stale: region, fresh, drawn: None, recommitted: false };
        // Nothing to read: the app can have it back at once.
        if content.img.is_none() || region != Some(None) {
            content.held = Some(held);
            content.tex = None;
        }
        *slot = Some(content);
        return true;
    }
    let changed = update(&mut content, region, |img, r| read_into(&buffer, img, r));
    buffer.release();
    signal_release(release_point);
    finish(states, slot, content, region, changed);
    true
}

/// Read the GPU buffer kept for a surface into its image. True if there
/// was one. Kept (`keep`), it's still there to be drawn from on the GPU.
fn read_held(states: &SurfaceData, gpu: Option<&mut crate::picture::gpu::Gpu>, keep: bool) -> bool {
    let mut slot = surface_buf(states).lock().unwrap();
    let Some(mut held) = slot.as_mut().and_then(|c| c.held.take()) else { return false };
    let mut content = slot.take().unwrap();
    let mut gpu = gpu;
    let stale = held.stale;
    let changed = update(&mut content, stale, |img, r| gpu.as_deref_mut()?.read_into(&held.dmabuf, img, r));
    if keep && changed.is_some() {
        // (The image has all of it now.)
        held.stale = Some(None);
        content.held = Some(held);
    }
    finish(states, slot, content, stale, changed);
    true
}

/// Give an app back the buffers of a surface that newer ones replaced.
/// Not yet those the GPU is still drawing from.
pub fn free_spent(states: &SurfaceData) {
    if let Some(c) = surface_buf(states).lock().unwrap().as_mut() {
        c.spent.retain(|b| b.drawn.as_ref().is_some_and(|d| !d.is_reached()));
    }
}

/// How soon to look again whether the GPU is done with a buffer.
const DRAWN_SOON: Duration = Duration::from_millis(2);

/// Give a window's app back the buffers it has replaced, at most once per
/// `every`. An app that doesn't wait for frame callbacks (a game without
/// VSync) would otherwise draw thousands of frames a second, taking the GPU
/// from the work of showing them: now it draws as many as it has buffers
/// (three or four) per refresh. Returns when the next are due, if any are.
pub fn free_spent_paced(root: &WlSurface, last: &mut Option<Instant>, every: Duration, now: Instant) -> Option<Instant> {
    let (mut unseen, mut drawing) = (false, false);
    let tree = surface_tree(root);
    for (s, _) in &tree {
        with_states(s, |st| {
            let mut slot = surface_buf(st).lock().unwrap();
            let Some(c) = slot.as_mut() else { return };
            // Those that were shown go back at once: an app with only two
            // buffers needs them to draw its next frame.
            c.spent.retain(|b| b.drawn.as_ref().is_none_or(|d| !d.is_reached()));
            unseen |= c.spent.iter().any(|b| b.drawn.is_none());
            drawing |= c.spent.iter().any(|b| b.drawn.is_some());
        });
    }
    let mut due = drawing.then(|| now + DRAWN_SOON);
    if unseen {
        match last.map(|t| t + every).filter(|t| *t > now) {
            Some(t) => due = Some(due.map_or(t, |d| d.min(t))),
            None => {
                *last = Some(now);
                for (s, _) in &tree {
                    with_states(s, free_spent);
                }
            }
        }
    }
    due
}

/// Read what a window's surfaces still have on the GPU: to be done before
/// composing it. True if anything was read.
pub fn read_tree(root: &WlSurface, gpu: Option<&mut crate::picture::gpu::Gpu>) -> bool {
    read_surfaces(root, gpu, false)
}

/// The same, keeping the buffers to draw from on the GPU: for a window
/// that's drawn there, for a look at it on the CPU.
pub fn peek_tree(root: &WlSurface, gpu: Option<&mut crate::picture::gpu::Gpu>) -> bool {
    read_surfaces(root, gpu, true)
}

fn read_surfaces(root: &WlSurface, mut gpu: Option<&mut crate::picture::gpu::Gpu>, keep: bool) -> bool {
    let mut any = false;
    for (s, _) in surface_tree(root) {
        any |= with_states(&s, |st| read_held(st, gpu.as_deref_mut(), keep));
    }
    any
}

/// Bring a surface's image up to date with `read`, which copies a rectangle
/// of the buffer. Only what changed is copied (and, for GPU buffers, read
/// back): for a big window where a button changes, that's the difference
/// between a few KB and many MB per frame. Returns what actually changed,
/// in buffer pixels (`None`: it can't be read).
fn update(c: &mut Content, region: Region, mut read: impl FnMut(&mut Image, R) -> Option<Option<R>>) -> Region {
    let full = R::new(0, 0, c.w as i32, c.h as i32);
    let blank = || Image { w: c.w, h: c.h, px: vec![0; c.w as usize * c.h as usize * 4] };
    let Some(img) = c.img.as_mut() else {
        let mut img = blank();
        read(&mut img, full)?;
        c.img = Some(img);
        return Some(Some(full));
    };
    // Unknown damage: compare everything, which still beats redrawing
    // everything.
    let Some(r) = region.unwrap_or(Some(full)) else { return Some(None) };
    let changed = read(img, r)?;
    if check_damage() && changed.is_some() {
        // Debug aid (WEBDE_CHECK_DAMAGE=true): compare against a full copy.
        let mut whole = blank();
        if read(&mut whole, full).is_some() {
            let bad = img.px.as_chunks::<4>().0.iter().zip(whole.px.as_chunks::<4>().0).filter(|(a, b)| a != b).count();
            if bad > 0 {
                tracing::warn!("damage check: {bad} pixels differ after partial copy of {r:?}");
            }
        }
    }
    Some(changed)
}

/// Store a surface's updated contents and note the damage.
fn finish(states: &SurfaceData, mut slot: MutexGuard<Option<Content>>, mut content: Content, region: Region, changed: Region) {
    let Some(changed) = changed else {
        *slot = None;
        return;
    };
    let size = (content.w, content.h);
    if changed.is_some() {
        content.tex = None;
    }
    *slot = Some(content);
    drop(slot);
    let Some(r) = changed else { return };
    let view = view(states, size);
    if region.is_none() {
        // Buffer px don't map simply to surface px.
        add_damage(states, R::new(0, 0, view.logical.w, view.logical.h));
    } else if let Some(r) = view.to_surface(r) {
        add_damage(states, r);
    }
}

/// Debug: check partial updates against full copies (set at startup).
pub static CHECK_DAMAGE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub(super) fn check_damage() -> bool {
    CHECK_DAMAGE.load(std::sync::atomic::Ordering::Relaxed)
}

/// Copy a whole client buffer (wl_shm or a single pixel) into a new RGBA image.
pub fn read_full(buffer: &WlBuffer) -> Option<Image> {
    let size = buffer_dimensions(buffer)?;
    if size.w <= 0 || size.h <= 0 {
        return None;
    }
    let mut img = Image { w: size.w as u32, h: size.h as u32, px: vec![0; size.w as usize * size.h as usize * 4] };
    read_into(buffer, &mut img, R::new(0, 0, size.w, size.h))?;
    Some(img)
}

/// Copy rectangle `r` of a client buffer into the same place in `img`
/// (which has the buffer's size). Returns what actually changed
/// (`Some(None)`: nothing), or `None` on failure. (GPU buffers: gpu.rs.)
fn read_into(buffer: &WlBuffer, img: &mut Image, r: R) -> Option<Option<R>> {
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
pub(super) struct View {
    /// Source rectangle in buffer pixels.
    pub(super) src: (f64, f64, f64, f64),
    /// Size in logical (CSS) pixels.
    pub(super) logical: Size<i32, Logical>,
    /// How opaque the app wants it, on top of its pixels' own alpha
    /// (alpha-modifier): 255 leaves them as they are.
    pub(super) alpha: u8,
}

impl View {
    /// A rectangle of the surface in its buffer's pixels, rounded outwards.
    /// None: it's outside of what the surface shows.
    pub(super) fn to_buffer(self, r: R) -> Option<R> {
        map_rect(r, (0.0, 0.0, self.logical.w as f64, self.logical.h as f64), self.src)
    }

    /// The other way around.
    pub(super) fn to_surface(self, r: R) -> Option<R> {
        map_rect(r, self.src, (0.0, 0.0, self.logical.w as f64, self.logical.h as f64))
    }
}

/// Where `r` is once `from` (x, y, width, height) is stretched over `to`,
/// rounded outwards; None if it's outside of `from`.
fn map_rect(r: R, from: (f64, f64, f64, f64), to: (f64, f64, f64, f64)) -> Option<R> {
    // (Apps mark "all of it" as damaged with huge sizes.)
    let axis = |at: i32, len: i32, (f0, fl): (f64, f64), (t0, tl): (f64, f64)| {
        let a = (at as f64).max(f0);
        let b = (at as f64 + len as f64).min(f0 + fl);
        (b > a).then(|| {
            let a = (t0 + (a - f0) * tl / fl + 1e-6).floor() as i32;
            let b = (t0 + (b - f0) * tl / fl - 1e-6).ceil() as i32;
            (a, b.max(a + 1) - a)
        })
    };
    let (x, w) = axis(r.x, r.w, (from.0, from.2), (to.0, to.2))?;
    let (y, h) = axis(r.y, r.h, (from.1, from.3), (to.1, to.3))?;
    Some(R::new(x, y, w, h))
}

pub(super) fn view(states: &SurfaceData, (w, h): (u32, u32)) -> View {
    // `client`: X11 apps count in pixels of their own, at the screen's
    // scale (xwayland.rs, `x11_scale`).
    let (scale, client) = {
        let mut attrs = states.cached_state.get::<SurfaceAttributes>();
        let attrs = attrs.current();
        (attrs.buffer_scale.max(1) as f64, attrs.client_scale)
    };
    let vp = *states.cached_state.get::<ViewportCachedState>().current();
    // wp_viewport.src is in surface coordinates (buffer px / buffer_scale).
    let src = match vp.src {
        Some(r) => (r.loc.x * scale, r.loc.y * scale, r.size.w * scale, r.size.h * scale),
        None => (0.0, 0.0, w as f64, h as f64),
    };
    let logical = match (vp.dst, vp.src) {
        (Some(d), _) => d,
        (None, Some(r)) => Size::from(((r.size.w / client).round() as i32, (r.size.h / client).round() as i32)),
        (None, None) => Size::from(((w as f64 / scale / client).round() as i32, (h as f64 / scale / client).round() as i32)),
    };
    let alpha = states.cached_state.get::<AlphaModifierSurfaceCachedState>().current().multiplier_f64().map_or(255, |a| (a * 255.0).round() as u8);
    View { src, logical, alpha }
}

pub(super) fn view_of(states: &SurfaceData) -> Option<View> {
    surface_buf(states).lock().unwrap().as_ref().map(|c| view(states, (c.w, c.h)))
}

/// A surface's size in logical pixels, if it has content.
pub fn logical_size(states: &SurfaceData) -> Option<Size<i32, Logical>> {
    view_of(states).map(|v| v.logical)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn damage_through_a_viewport() {
        // 1.5x: 150x90 pixels shown at 100x60.
        let v = View { src: (0.0, 0.0, 150.0, 90.0), logical: (100, 60).into(), alpha: 255 };
        assert_eq!(v.to_surface(R::new(15, 30, 3, 3)), Some(R::new(10, 20, 2, 2)));
        assert_eq!(v.to_buffer(R::new(11, 20, 1, 2)), Some(R::new(16, 30, 2, 3)));
        assert_eq!(v.to_buffer(R::new(0, 0, i32::MAX, i32::MAX)), Some(R::new(0, 0, 150, 90)));
        // A cut-out: what's outside of it isn't seen.
        let v = View { src: (50.0, 0.0, 50.0, 50.0), logical: (50, 50).into(), alpha: 255 };
        assert_eq!(v.to_surface(R::new(0, 0, 40, 40)), None);
        assert_eq!(v.to_surface(R::new(40, 10, 20, 5)), Some(R::new(0, 10, 10, 5)));
    }
}
