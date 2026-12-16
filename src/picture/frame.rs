//! A window as one picture: its surfaces (surfaces.rs) drawn together, by us
//! into an image, or on the GPU (gpu.rs) when it's sent as video from there.

use std::os::fd::{AsRawFd, OwnedFd};
use std::sync::Arc;
use std::time::Duration;

use smithay::backend::allocator::dmabuf::Dmabuf;
use smithay::backend::allocator::Buffer;
use smithay::reexports::wayland_server::Resource;
use smithay::reexports::wayland_server::backend::ObjectId;
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::utils::{Logical, Point, Size};
use smithay::wayland::compositor::{RectangleKind, SurfaceAttributes, SurfaceData, with_states};

use crate::picture::pixels::{Image, Paint, R, Rect, blit, diff_rects, extract, pixel_for_pixel};
use crate::picture::surfaces::{Content, Region, View, check_damage, pending_damage, read_tree, surface_buf, surface_tree, view_of};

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
    /// Set if the browser shows a frame drawn on the GPU: `img` is behind
    /// (`compose_window` catches up), and it was drawn with this layout.
    gpu: Option<(Vec<Placement>, f64)>,
    targets: crate::picture::gpu::Targets,
}

impl Canvas {
    /// What the browser shows was drawn on the GPU: `img` is behind.
    pub fn behind(&self) -> bool {
        self.gpu.is_some()
    }

    /// No video for now: the buffers for it needn't take up the GPU's memory.
    pub fn free_targets(&mut self) {
        self.targets = Default::default();
    }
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
    if let Some((drawn, at)) = &canvas.gpu {
        return *at == scale && *drawn == layout(root) && surface_tree(root).iter().all(|(s, _)| with_states(s, |st| fresh(st) == Some(None)));
    }
    canvas.img.is_some()
        && canvas.scale == scale
        && canvas.layout == layout(root)
        && surface_tree(root).iter().all(|(s, _)| {
            with_states(s, |st| {
                pending_damage(st).lock().unwrap().is_none() && surface_buf(st).lock().unwrap().as_ref().is_none_or(|c| c.held.is_none())
            })
        })
}

/// Bring a window's canvas up to date (after `read_tree`). Returns the root surface's logical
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
    // What the browser shows was drawn on the GPU: nothing is known about
    // how it differs.
    let behind = canvas.gpu.take().is_some();
    canvas.layout = layout;
    canvas.scale = scale;

    if !same {
        let mut img = Image { w: dw, h: dh, px: vec![0; (dw * dh * 4) as usize] };
        draw(&entries, root, &mut img, scale, bounds);
        let rects = match canvas.img.as_ref().filter(|p| (p.w, p.h) == (dw, dh)) {
            Some(prev) if !behind => diff_rects(&prev.px, false, &img, bounds),
            _ => vec![(0, 0, dw, dh)],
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
    let whole = vec![(0, 0, dw, dh)];
    let Some(r) = damage else { return Some((root_logical, if behind { whole } else { Vec::new() })) };
    let img = canvas.img.as_mut().unwrap();
    if !exact || behind {
        draw(&entries, root, img, scale, r);
        if behind {
            return Some((root_logical, whole));
        }
        return Some((root_logical, vec![(r.x as u32, r.y as u32, r.w as u32, r.h as u32)]));
    }
    let before = extract(img, r);
    draw(&entries, root, img, scale, r);
    Some((root_logical, diff_rects(&before, true, img, r)))
}

/// What changed on a surface since it was last drawn on the GPU, in its
/// buffer's pixels.
fn fresh(states: &SurfaceData) -> Region {
    match surface_buf(states).lock().unwrap().as_ref() {
        Some(Content { held: Some(h), .. }) => h.fresh,
        Some(Content { tex: None, .. }) => None,
        _ => Some(None),
    }
}

/// A window drawn on the GPU.
pub struct Shot {
    /// The picture, with a column and row repeated if its size is odd (video
    /// sizes are even).
    pub buf: Arc<Dmabuf>,
    /// Its size without those.
    pub w: u32,
    pub h: u32,
    /// How much of the window changed (0 to 1).
    pub share: f32,
    /// Readable once the GPU has drawn it.
    pub done: Option<OwnedFd>,
}

impl Shot {
    /// Wait until the GPU has drawn it; false if it doesn't in time.
    pub fn wait(&self, timeout: Duration) -> bool {
        let Some(done) = &self.done else { return true };
        let mut fd = libc::pollfd { fd: done.as_raw_fd(), events: libc::POLLIN, revents: 0 };
        // SAFETY: one valid pollfd.
        unsafe { libc::poll(&mut fd, 1, timeout.as_millis() as i32) > 0 }
    }
}

/// The root has no see-through parts: its format has no alpha, or the app
/// says so.
fn opaque(states: &SurfaceData, view: &View) -> bool {
    if view.alpha != 255 {
        return false;
    }
    let buf = surface_buf(states).lock().unwrap();
    if buf.as_ref().and_then(|c| c.held.as_ref()).is_some_and(|h| !smithay::backend::allocator::format::has_alpha(h.dmabuf.format().code)) {
        return true;
    }
    let mut guard = states.cached_state.get::<SurfaceAttributes>();
    guard.current().opaque_region.as_ref().is_some_and(|r| {
        let whole = |(k, r): &(RectangleKind, smithay::utils::Rectangle<i32, Logical>)| {
            matches!(k, RectangleKind::Add) && r.loc.x <= 0 && r.loc.y <= 0 && r.loc.x + r.size.w >= view.logical.w && r.loc.y + r.size.h >= view.logical.h
        };
        r.rects.iter().any(whole) && r.rects.iter().all(|r| matches!(r.0, RectangleKind::Add))
    })
}

/// Draw a window on the GPU, to be encoded from there. Only for an opaque
/// window with something in a GPU buffer; `None` if it can't be done: then
/// `compose_window`. Returns the root's logical size and, unless nothing
/// changed, the picture.
pub fn draw_window(root: &WlSurface, scale: f64, canvas: &mut Canvas, gpu: &mut crate::picture::gpu::Gpu) -> Option<(Size<i32, Logical>, Option<Shot>)> {
    let tree = surface_tree(root);
    let layout = layout(root);
    // Subsurfaces below the root are covered by it: only the root's own
    // place in the stack matters.
    let root_view = layout.iter().find(|l| l.0 == root.id())?.2?;
    let on_gpu = |(s, _): &(WlSurface, _)| with_states(s, |st| surface_buf(st).lock().unwrap().as_ref().is_some_and(|c| c.held.is_some()));
    if !tree.iter().any(on_gpu) || !with_states(root, |st| opaque(st, &root_view)) {
        return None;
    }
    let logical = root_view.logical;
    let same = canvas.gpu.as_ref().is_some_and(|(l, s)| *l == layout && *s == scale);
    let mut changed: Option<R> = None;
    for ((s, loc), place) in tree.iter().zip(&layout) {
        let Some(v) = place.2 else { continue };
        let r = match with_states(s, fresh) {
            Some(None) => continue,
            Some(Some(r)) => v.to_surface(r),
            None => Some(R::new(0, 0, v.logical.w, v.logical.h)),
        };
        if let Some(r) = r {
            let r = R::new(r.x + loc.x, r.y + loc.y, r.w, r.h);
            changed = Some(changed.map_or(r, |c| c.union(r)));
        }
    }
    let whole = R::new(0, 0, logical.w, logical.h);
    let share = match changed.and_then(|r| r.intersect(whole)) {
        _ if !same => 1.0,
        Some(r) => (r.w as f32 * r.h as f32) / (logical.w as f32 * logical.h as f32),
        None => return Some((logical, None)),
    };

    let px = |v: i32| (v as f64 * scale).round().max(1.0) as u32;
    let (w, h) = (px(logical.w), px(logical.h));
    let even = ((w + 1) & !1, (h + 1) & !1);
    if w.min(h) < crate::picture::stream::MIN_VIDEO {
        return None;
    }
    let buf = gpu.target(&mut canvas.targets, even)?;
    let mut layers = Vec::new();
    let mut scaled = false;
    for ((s, loc), place) in tree.iter().zip(&layout).skip_while(|((s, _), _)| s != root) {
        let Some(v) = place.2 else { continue };
        let is_root = s == root;
        let tex = with_states(s, |st| {
            let mut slot = surface_buf(st).lock().unwrap();
            let c = slot.as_mut()?;
            if let Some(h) = &c.held {
                return gpu.texture(&h.dmabuf);
            }
            if c.tex.is_none() {
                c.tex = gpu.upload(c.img.as_ref()?);
            }
            c.tex.clone()
        })?;
        let (dw, dh) = (px(v.logical.w), px(v.logical.h));
        let (x, y) = ((loc.x as f64 * scale).round() as i32, (loc.y as f64 * scale).round() as i32);
        let mut layer = crate::picture::gpu::Layer { tex, src: v.src, dst: R::new(x, y, dw as i32, dh as i32), alpha: v.alpha as f32 / 255.0, opaque: is_root };
        if pixel_for_pixel(v.src, dw, dh) {
            let (sw, sh) = (v.src.2.min(dw as f64), v.src.3.min(dh as f64));
            if is_root && (sw, sh) != (even.0 as f64, even.1 as f64) {
                // The repeated column and row: from a copy that fills it all.
                let dst = R::new(0, 0, even.0 as i32, even.1 as i32);
                layers.push(crate::picture::gpu::Layer { tex: layer.tex.clone(), src: v.src, dst, alpha: 1.0, opaque: true });
            }
            (layer.src.2, layer.src.3) = (sw, sh);
            (layer.dst.w, layer.dst.h) = (sw as i32, sh as i32);
        } else {
            scaled = true;
        }
        if scaled && is_root {
            layer.dst = R::new(0, 0, even.0 as i32, even.1 as i32);
        }
        layers.push(layer);
    }
    let drawn = gpu.draw(&buf, &layers)?;
    for (s, _) in &tree {
        with_states(s, |st| {
            if let Some(h) = surface_buf(st).lock().unwrap().as_mut().and_then(|c| c.held.as_mut()) {
                h.fresh = Some(None);
                h.drawn = Some(drawn.clone());
            }
        });
    }
    let done = drawn.export();
    if done.is_none() {
        let _ = drawn.wait();
    }
    // (Scaling, the GPU smooths and the CPU doesn't.)
    if check_damage() && !scaled {
        check_drawn(root, scale, canvas, gpu, &buf, (w, h));
    }
    canvas.gpu = Some((layout, scale));
    Some((logical, Some(Shot { buf, w, h, share, done })))
}

/// Debug aid (WEBDE_CHECK_DAMAGE=true): compare what the GPU drew with what
/// the CPU composes.
fn check_drawn(root: &WlSurface, scale: f64, canvas: &mut Canvas, gpu: &mut crate::picture::gpu::Gpu, buf: &Dmabuf, (w, h): (u32, u32)) {
    let size = buf.size();
    let mut got = Image { w: size.w as u32, h: size.h as u32, px: vec![0; (size.w * size.h * 4) as usize] };
    let read = gpu.read_into(buf, &mut got, R::new(0, 0, size.w, size.h)).is_some();
    read_tree(root, Some(gpu));
    compose_window(root, scale, canvas, true);
    let Some(want) = canvas.img.as_ref().filter(|i| read && (i.w, i.h) == (w, h)) else {
        tracing::warn!("drawing check: nothing to compare for {w}x{h}");
        return;
    };
    let (mut bad, mut worst) = (0, 0);
    for y in 0..h as usize {
        let row = |i: &Image| y * i.w as usize * 4..(y * i.w as usize + w as usize) * 4;
        for (a, b) in got.px[row(&got)].as_chunks::<4>().0.iter().zip(want.px[row(want)].as_chunks::<4>().0) {
            let off = (0..3).map(|i| a[i].abs_diff(b[i])).max().unwrap();
            if off > 2 {
                bad += 1;
                worst = worst.max(off);
            }
        }
    }
    if bad > 0 {
        tracing::warn!("drawing check: {bad} of {} pixels differ, by up to {worst}", w * h);
    } else {
        tracing::debug!("drawing check: {w}x{h} right");
    }
}

/// Flatten a surface tree into a fresh image (used for cursors).
pub fn compose(root: &WlSurface, scale: f64, gpu: Option<&mut crate::picture::gpu::Gpu>) -> Option<(Image, Size<i32, Logical>)> {
    read_tree(root, gpu);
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
            let Some(img) = guard.as_ref().and_then(|c| c.img.as_ref()) else { return };
            let dw = (v.logical.w as f64 * scale).round().max(1.0) as u32;
            let dh = (v.logical.h as f64 * scale).round().max(1.0) as u32;
            let dx = (e.loc.x as f64 * scale).round() as i32;
            let dy = (e.loc.y as f64 * scale).round() as i32;
            let blend = !(i == 0 && root_first);
            blit(canvas, img, v.src, (dx, dy, dw, dh), Paint { blend, alpha: v.alpha }, clip);
        });
    }
}
