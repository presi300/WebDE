//! A window as one picture: its surfaces (surfaces.rs) drawn together, by us
//! into an image, or on the GPU (gpu.rs) when it's sent as video from there.

use std::os::fd::{AsRawFd, OwnedFd};
use std::sync::{Arc, mpsc};
use std::time::{Duration, Instant};

use smithay::backend::allocator::dmabuf::Dmabuf;
use smithay::backend::allocator::Buffer;
use smithay::reexports::wayland_server::Resource;
use smithay::reexports::wayland_server::backend::ObjectId;
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::utils::{Logical, Point, Size};
use smithay::wayland::compositor::{RectangleKind, SurfaceAttributes, SurfaceData, with_states};

use crate::picture::gpu::{Fetched, Gpu, Layer, Readback};
use crate::picture::net::Net;
use crate::picture::shape::{Needs, Shape};
use crate::picture::stream::WinStream;
use crate::picture::pixels::{Image, Paint, R, Rect, blit, diff_rects, extract, pixel_for_pixel};
use crate::picture::surfaces::{Content, Parts, View, check_damage, peek_tree, pending_damage, read_tree, surface_buf, surface_tree, view_of};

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
    /// Parts of the last frame drawn on the GPU that may be see-through, and
    /// that frame's size: for the window's shape (`update_shape`).
    edges: ((u32, u32), Vec<Readback>),
    /// Parts of it that had held still, to be sent exactly.
    pub settled: Option<Settled>,
    /// Some were, though the GPU scales the window's content, smoother than
    /// we do: sent by us, what's next to them wouldn't match.
    smoothed: bool,
    /// The last frame drawn on the GPU.
    last: Option<Arc<Dmabuf>>,
    /// Whether it may be compared with the next (`note_changes`). Not a
    /// game's: the GPU is busy with it, and most of it moves.
    pub compare: bool,
    /// Not before this...
    compare_after: Option<Instant>,
    /// ...or if nothing in it is known to hold still, this.
    look_again: Option<Instant>,
}

/// Parts of a window drawn on the GPU, being read back.
pub struct Settled {
    /// When it was drawn.
    pub at: Instant,
    parts: Vec<Readback>,
    /// It's solid, whatever its pixels say.
    opaque: bool,
}

impl Settled {
    /// The parts and their pixels. (By the next frame the GPU is done:
    /// nothing waits for it.)
    pub fn images(&self, gpu: &mut Gpu) -> Vec<(R, Image)> {
        let read = |p: &Readback| {
            let mut px: Vec<u8> = Vec::with_capacity((p.r.w * p.r.h * 4) as usize);
            gpu.rows(p)?.for_each(|row| px.extend_from_slice(row));
            if self.opaque {
                px.as_chunks_mut::<4>().0.iter_mut().for_each(|p| p[3] = 255);
            }
            Some((p.r, Image { w: p.r.w as u32, h: p.r.h as u32, px }))
        };
        self.parts.iter().filter_map(read).collect()
    }
}

impl Canvas {
    /// What the browser shows was drawn on the GPU: `img` is behind.
    pub fn behind(&self) -> bool {
        self.gpu.is_some()
    }

    /// Take the window's shape from the last frame, if it was drawn on the
    /// GPU and its edges were. (By now it's done: nothing waits for it.)
    pub fn update_shape(&mut self, gpu: &mut Gpu, shape: &mut Shape, now: Instant) {
        let (size, parts) = std::mem::take(&mut self.edges);
        if !parts.is_empty() {
            shape.update(size, parts.iter().filter_map(|p| Some((p.r, gpu.rows(p)?))), now);
        }
    }

    /// No video for now: the buffers for it needn't take up the GPU's memory.
    /// True if what was sharpened meanwhile has to be sent again.
    pub fn leave_gpu(&mut self) -> bool {
        self.targets = Default::default();
        self.last = None;
        std::mem::take(&mut self.smoothed)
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

/// From this share of the screen's pixels on, a window has all of them: what
/// it's short of is rounding (each side rounds a fractional size its way),
/// and shown a pixel smaller it would only be blurred.
const ALL_PIXELS: f64 = 0.95;
/// A picture never has less than this share of the screen's pixels each way:
/// a plain colour may be a single one, stretched.
const FEWEST_PIXELS: f64 = 0.25;

/// The scale a full-screen window's picture is worth: the screen's, or less
/// if nothing in it has that many pixels (a game at a lower resolution, a
/// film). Then it's drawn and sent at its own size, and the page enlarges it:
/// enlarged here, it would cost more to encode and send, and show no more.
pub fn own_scale(root: &WlSurface, scale: f64) -> f64 {
    let density = |v: View| (v.src.2 / v.logical.w.max(1) as f64).max(v.src.3 / v.logical.h.max(1) as f64);
    let own = layout(root).iter().filter_map(|l| l.2).map(density).fold(0.0, f64::max);
    if own < scale * ALL_PIXELS { own.max(scale * FEWEST_PIXELS) } else { scale }
}

/// Whether the canvas already shows the window as it is.
pub fn up_to_date(root: &WlSurface, scale: f64, canvas: &Canvas) -> bool {
    if let Some((drawn, at)) = &canvas.gpu {
        return *at == scale && *drawn == layout(root) && surface_tree(root).iter().all(|(s, _)| with_states(s, |st| fresh(st).is_some_and(|p| p.is_empty())));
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

/// These parts, with those that overlap joined. (Not all of them in one: what
/// lies between two videos would go rough with them.)
fn apart(parts: impl Iterator<Item = R>) -> Vec<R> {
    let mut out: Vec<R> = Vec::new();
    for mut r in parts {
        // (Joined, it may reach others.)
        while let Some(i) = out.iter().position(|o| o.intersect(r).is_some()) {
            r = r.union(out.swap_remove(i));
        }
        out.push(r);
    }
    out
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
    canvas.settled = None;
    canvas.last = None;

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
    let damage = apart(entries.iter().filter_map(|e| to_dev(e.loc, e.damage?).intersect(bounds)));
    let whole = vec![(0, 0, dw, dh)];
    let Some(r) = damage.iter().copied().reduce(R::union) else { return Some((root_logical, if behind { whole } else { Vec::new() })) };
    let img = canvas.img.as_mut().unwrap();
    if !exact || behind {
        draw(&entries, root, img, scale, r);
        if behind {
            return Some((root_logical, whole));
        }
        return Some((root_logical, damage.iter().map(|r| (r.x as u32, r.y as u32, r.w as u32, r.h as u32)).collect()));
    }
    let before = extract(img, r);
    draw(&entries, root, img, scale, r);
    Some((root_logical, diff_rects(&before, true, img, r)))
}

/// What changed on a surface since it was last drawn on the GPU, in its
/// buffer's pixels.
fn fresh(states: &SurfaceData) -> Parts {
    match surface_buf(states).lock().unwrap().as_ref() {
        Some(Content { held: Some(h), .. }) => h.fresh.clone(),
        Some(Content { tex: None, .. }) => None,
        _ => Some(Vec::new()),
    }
}

/// What changed on a surface since its window was last composed by us, if it
/// hasn't been drawn on the GPU since.
fn fresh_since_composed(states: &SurfaceData, view: &View) -> Parts {
    let mut parts = match surface_buf(states).lock().unwrap().as_ref() {
        Some(Content { held: Some(h), .. }) => h.fresh.clone()?,
        _ => Vec::new(),
    };
    parts.extend(pending_damage(states).lock().unwrap().and_then(|r| view.to_buffer(r)));
    Some(parts)
}

/// Where a window's surfaces were drawn on since they were last drawn on the
/// GPU, or `composed`, in the pixels of its picture, `whole`.
fn drawn_on(tree: &[(WlSurface, Point<i32, Logical>)], layout: &[Placement], scale: f64, whole: R, composed: bool) -> Vec<R> {
    let mut out = Vec::new();
    for ((s, loc), place) in tree.iter().zip(layout) {
        let Some(v) = place.2 else { continue };
        let parts = match with_states(s, |st| if composed { fresh_since_composed(st, &v) } else { fresh(st) }) {
            Some(parts) => parts.into_iter().filter_map(|r| v.to_surface(r)).collect(),
            None => vec![R::new(0, 0, v.logical.w, v.logical.h)],
        };
        // (Scaled, its edges reach a pixel further.)
        out.extend(parts.into_iter().filter_map(|r| {
            let (x, y) = (loc.x + r.x, loc.y + r.y);
            let (x0, y0) = ((x as f64 * scale).floor() as i32 - 1, (y as f64 * scale).floor() as i32 - 1);
            let (x1, y1) = (((x + r.w) as f64 * scale).ceil() as i32 + 1, ((y + r.h) as f64 * scale).ceil() as i32 + 1);
            R::new(x0, y0, x1 - x0, y1 - y0).intersect(whole)
        }));
    }
    out
}

/// What changed in a window since what the page shows was drawn on the GPU.
/// None: all of it may have, or that was drawn by us. (Before `read_tree`.)
pub fn changed_since_drawn(root: &WlSurface, scale: f64, canvas: &Canvas) -> Option<Vec<R>> {
    let layout = layout(root);
    let last = canvas.last.as_ref().filter(|_| canvas.gpu.as_ref().is_some_and(|(l, s)| *l == layout && *s == scale))?.size();
    Some(drawn_on(&surface_tree(root), &layout, scale, R::new(0, 0, last.w, last.h), false))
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
    /// It has see-through edges; the shape has been told (or will be, by
    /// `Canvas::update_shape`).
    pub see_through: bool,
    /// Readable once the GPU has drawn it.
    pub done: Option<OwnedFd>,
    /// For an encoder that takes none from the GPU: its pixels come here.
    pub pixels: Option<mpsc::Receiver<Fetched>>,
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

/// Many apps say that all between two things that change does too: between a
/// blinking caret and a video, say. If this many tiles (lossy.rs) that held
/// still are said to change, the frame is compared with the last one, so text
/// there stays sharp. (Fewer aren't worth the wait for the GPU.)
const WORTH_COMPARING: usize = 32;
/// So are tiles said to change all along, once in this time: if they don't,
/// they hold still from then on.
const LOOK_AGAIN: Duration = Duration::from_millis(250);
/// After waiting for the GPU (about half a millisecond), not again for this
/// many times as long: nothing else in the session goes on meanwhile.
const REST: u32 = 4;

/// Tell `stream.lossy` what changed in the window's picture in `buf`. False:
/// nothing did.
fn note_changes(canvas: &mut Canvas, stream: &mut WinStream, gpu: &mut Gpu, buf: &Dmabuf, drawn_on: &[R], unsure: &[R], now: Instant) -> bool {
    let (still, all) = stream.lossy.tiles_on(drawn_on);
    let due = |after: Option<Instant>| after.is_none_or(|t| now >= t);
    let worth = stream.is_quiet() || canvas.compare && due(canvas.compare_after) && (still >= WORTH_COMPARING || all >= WORTH_COMPARING && due(canvas.look_again));
    if let Some(last) = canvas.last.as_ref().filter(|_| worth) {
        let t0 = Instant::now();
        let different = gpu.different_tiles(last, buf);
        let took = t0.elapsed();
        tracing::trace!("{all} tiles ({still} still) compared with the last frame in {took:?}");
        canvas.compare_after = Some(now + took * REST);
        canvas.look_again = Some(now + LOOK_AGAIN);
        if let Some(different) = different {
            stream.lossy.mark_different(drawn_on, &different, unsure, now);
            if !different.contains(&true) {
                return false;
            }
            stream.changed();
            return true;
        }
        stream.incomparable = true;
    }
    drawn_on.iter().for_each(|r| stream.lossy.mark(*r, now));
    true
}

/// More pixels than this that may be see-through aren't read back while a
/// window is drawn on the GPU: then it's as well drawn by us.
const MOST_UNSURE: i32 = 1_000_000;
/// ...nor in more pieces (an app may describe round corners row by row).
const MOST_PIECES: usize = 16;

/// Where a surface is drawn, in the window's pixels.
fn drawn_at(v: &View, loc: Point<i32, Logical>, scale: f64) -> R {
    let px = |v: i32| (v as f64 * scale).round().max(1.0) as u32;
    let (w, h) = (px(v.logical.w), px(v.logical.h));
    let (x, y) = ((loc.x as f64 * scale).round() as i32, (loc.y as f64 * scale).round() as i32);
    if pixel_for_pixel(v.src, w, h) {
        return R::new(x, y, v.src.2.min(w as f64) as i32, v.src.3.min(h as f64) as i32);
    }
    R::new(x, y, w as i32, h as i32)
}

/// The parts of a window of `whole` pixels that may be see-through: those no
/// surface covers that's solid there. Not only the root counts: a game in
/// Wine draws on a surface of its own, over a window that's empty. (What's
/// below the root doesn't: a solid window is drawn without it.)
fn unsure(tree: &[(WlSurface, Point<i32, Logical>)], layout: &[Placement], root: &WlSurface, scale: f64, whole: R) -> Vec<R> {
    let mut solid = Vec::new();
    for ((s, loc), place) in tree.iter().zip(layout).skip_while(|((s, _), _)| s != root) {
        let Some(v) = place.2.filter(|v| v.alpha == 255) else { continue };
        // (The root is all of the window, however it's rounded.)
        let at = if s == root { whole } else { drawn_at(&v, *loc, scale) };
        solid.extend(with_states(s, |st| solid_parts(st, scale, at)).into_iter().filter_map(|r| r.intersect(whole)));
    }
    let rest = solid.iter().fold(vec![whole], |rest, s| rest.into_iter().flat_map(|r| r.without(*s)).collect());
    if rest.len() <= MOST_PIECES {
        return rest;
    }
    solid.into_iter().max_by_key(|r| r.w * r.h).map_or(vec![whole], |s| whole.without(s))
}

/// The parts of a surface drawn at `at` that are solid for sure: all, if its
/// buffer's format has no alpha, or else what its app says is (not shadows
/// and round corners).
fn solid_parts(states: &SurfaceData, scale: f64, at: R) -> Vec<R> {
    let buf = surface_buf(states).lock().unwrap();
    if buf.as_ref().and_then(|c| c.held.as_ref()).is_some_and(|h| !smithay::backend::allocator::format::has_alpha(h.dmabuf.format().code)) {
        return vec![at];
    }
    let mut guard = states.cached_state.get::<SurfaceAttributes>();
    let Some(region) = guard.current().opaque_region.as_ref().filter(|r| r.rects.iter().all(|r| matches!(r.0, RectangleKind::Add))) else {
        return Vec::new();
    };
    region
        .rects
        .iter()
        .filter_map(|(_, r)| {
            // Rounded inwards; what reaches the surface's end is all of it.
            let (x0, y0) = ((r.loc.x as f64 * scale).ceil() as i32, (r.loc.y as f64 * scale).ceil() as i32);
            let (x1, y1) = (((r.loc.x + r.size.w) as f64 * scale).floor() as i32, ((r.loc.y + r.size.h) as f64 * scale).floor() as i32);
            let end = |v: i32, end: i32| if v >= end - 1 { end } else { v };
            R::new(at.x + x0, at.y + y0, end(x1, at.w) - x0, end(y1, at.h) - y0).intersect(at)
        })
        .collect()
}

/// Draw a window on the GPU, to be encoded from there (or fetched: gpu.rs). Only for a window
/// that's solid apart from its edges, with something in a GPU buffer;
/// `None` if it can't be done: then `compose_window`. Returns the root's logical size and, unless nothing
/// changed, the picture. `stream` is told what did, and what it wants
/// sharpened is read back (`Canvas::settled`).
pub fn draw_window(root: &WlSurface, scale: f64, canvas: &mut Canvas, stream: &mut WinStream, net: &Net, gpu: &mut Gpu, now: Instant) -> Option<(Size<i32, Logical>, Option<Shot>)> {
    let tree = surface_tree(root);
    let layout = layout(root);
    let root_view = layout.iter().find(|l| l.0 == root.id())?.2?;
    let on_gpu = |(s, _): &(WlSurface, _)| with_states(s, |st| surface_buf(st).lock().unwrap().as_ref().is_some_and(|c| c.held.is_some()));
    if !tree.iter().any(on_gpu) || root_view.alpha != 255 {
        return None;
    }
    let logical = root_view.logical;
    let px = |v: i32| (v as f64 * scale).round().max(1.0) as u32;
    let (w, h) = (px(logical.w), px(logical.h));
    let unsure = unsure(&tree, &layout, root, scale, R::new(0, 0, w as i32, h as i32));
    let see_through = !unsure.is_empty();
    if unsure.iter().map(|r| r.w * r.h).sum::<i32>() > MOST_UNSURE {
        return None;
    }
    let same = canvas.gpu.as_ref().is_some_and(|(l, s)| *l == layout && *s == scale);
    // Or composed by us since: then that's what the page shows.
    let composed = canvas.gpu.is_none() && canvas.img.is_some() && canvas.layout == layout && canvas.scale == scale;
    let drawn_on = drawn_on(&tree, &layout, scale, R::new(0, 0, w as i32, h as i32), composed);
    if same && drawn_on.is_empty() {
        return Some((logical, None));
    }
    // (Parts may overlap.)
    let share = if same || composed { (drawn_on.iter().map(|r| r.w as f32 * r.h as f32).sum::<f32>() / (w as f32 * h as f32)).min(1.0) } else { 1.0 };

    let even = ((w + 1) & !1, (h + 1) & !1);
    if w.min(h) < crate::picture::stream::MIN_VIDEO {
        return None;
    }
    let buf = gpu.target(&mut canvas.targets, even)?;
    let mut layers = Vec::new();
    let mut scaled = false;
    // Subsurfaces below the root of a solid window are covered, by it or by
    // those above it.
    for ((s, loc), place) in tree.iter().zip(&layout).skip_while(|((s, _), _)| !see_through && s != root) {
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
        let mut layer = Layer { tex, src: v.src, dst: R::new(x, y, dw as i32, dh as i32), alpha: v.alpha as f32 / 255.0, opaque: is_root && !see_through };
        if pixel_for_pixel(v.src, dw, dh) {
            let (sw, sh) = (v.src.2.min(dw as f64), v.src.3.min(dh as f64));
            if is_root && !see_through && (sw, sh) != (even.0 as f64, even.1 as f64) {
                // The repeated column and row: from a copy that fills it all.
                let dst = R::new(0, 0, even.0 as i32, even.1 as i32);
                layers.push(Layer { tex: layer.tex.clone(), src: v.src, dst, alpha: 1.0, opaque: true });
            }
            (layer.src.2, layer.src.3) = (sw, sh);
            (layer.dst.w, layer.dst.h) = (sw as i32, sh as i32);
        } else {
            scaled = true;
        }
        if scaled && is_root && !see_through {
            layer.dst = R::new(0, 0, even.0 as i32, even.1 as i32);
        }
        layers.push(layer);
    }
    stream.lossy.resize(w, h);
    // (What turns out to have changed in this frame isn't sent after all.)
    let settled = if (same || composed) && canvas.settled.is_none() { stream.settled_parts(net, now) } else { Vec::new() };
    let (drawn, settled) = if see_through {
        // Look only at the edges that were drawn on.
        let shape = &mut stream.shape;
        let needs = shape.needs((w, h), now);
        let edges: Vec<R> = match (needs, drawn_on.iter().copied().reduce(R::union)) {
            (Needs::Changed, on) if same => unsure.iter().filter_map(|r| r.intersect(on?)).collect(),
            _ => vec![R::new(0, 0, w as i32, h as i32)],
        };
        let parts = [&edges[..], &settled].concat();
        let (drawn, mut read) = gpu.draw_see_through(&mut canvas.targets, &buf, (w, h), &layers, &parts)?;
        let settled = read.split_off(edges.len());
        canvas.edges = ((w, h), read);
        if needs == Needs::AllNow {
            canvas.update_shape(gpu, shape, now);
        }
        (drawn, settled)
    } else {
        gpu.draw(&buf, &layers, &settled)?
    };
    let news = if same || composed {
        note_changes(canvas, stream, gpu, &buf, &drawn_on, &unsure, now)
    } else {
        stream.lossy.mark_all(now);
        true
    };
    for (s, _) in &tree {
        with_states(s, |st| {
            if let Some(h) = surface_buf(st).lock().unwrap().as_mut().and_then(|c| c.held.as_mut()) {
                h.fresh = Some(Vec::new());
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
        let read = canvas.settled.take(); // (composing forgets it)
        check_drawn(root, scale, canvas, gpu, &buf, (w, h));
        canvas.settled = read;
    }
    if !settled.is_empty() {
        canvas.settled = Some(Settled { at: now, parts: settled, opaque: !see_through });
        canvas.smoothed |= scaled;
    }
    canvas.gpu = Some((layout, scale));
    canvas.last = Some(buf.clone());
    if !news {
        return Some((logical, None));
    }
    Some((logical, Some(Shot { buf, w, h, share, see_through, done, pixels: None })))
}

/// Debug aid (WEBDE_CHECK_DAMAGE=true): compare what the GPU drew with what
/// the CPU composes.
fn check_drawn(root: &WlSurface, scale: f64, canvas: &mut Canvas, gpu: &mut crate::picture::gpu::Gpu, buf: &Dmabuf, (w, h): (u32, u32)) {
    let size = buf.size();
    let mut got = Image { w: size.w as u32, h: size.h as u32, px: vec![0; (size.w * size.h * 4) as usize] };
    let read = gpu.read_into(buf, &mut got, R::new(0, 0, size.w, size.h)).is_some();
    // (Its buffers stay: frames are drawn from them as if this weren't.)
    peek_tree(root, Some(gpu));
    compose_window(root, scale, canvas, true);
    let Some(want) = canvas.img.as_ref().filter(|i| read && (i.w, i.h) == (w, h)) else {
        tracing::warn!("drawing check: nothing to compare for {w}x{h}");
        return;
    };
    let (mut bad, mut worst) = (0, 0);
    for y in 0..h as usize {
        let row = |i: &Image| y * i.w as usize * 4..(y * i.w as usize + w as usize) * 4;
        for (a, b) in got.px[row(&got)].as_chunks::<4>().0.iter().zip(want.px[row(want)].as_chunks::<4>().0) {
            // (Drawn as bright as without its opacity.)
            let off = (0..3).map(|i| ((a[i] as u32 * b[3] as u32 + 127) / 255).abs_diff(b[i] as u32)).max().unwrap();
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

/// The same for a window that may be streaming as well: what the stream has
/// yet to send of it stays noted.
pub fn look(root: &WlSurface, scale: f64, gpu: Option<&mut crate::picture::gpu::Gpu>) -> Option<Image> {
    peek_tree(root, gpu);
    let entries: Vec<Entry> = surface_tree(root)
        .into_iter()
        .map(|(surface, loc)| Entry { view: with_states(&surface, view_of), damage: None, surface, loc })
        .collect();
    let size = entries.iter().find(|e| &e.surface == root)?.view?.logical;
    let (w, h) = ((size.w as f64 * scale).round().max(1.0) as u32, (size.h as f64 * scale).round().max(1.0) as u32);
    let mut img = Image { w, h, px: vec![0; (w * h * 4) as usize] };
    draw(&entries, root, &mut img, scale, R::new(0, 0, w as i32, h as i32));
    Some(img)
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_parts_that_overlap_are_joined() {
        let (a, b) = (R::new(330, 170, 140, 80), R::new(10, 266, 140, 80));
        assert_eq!(apart([a, b].into_iter()), [a, b]);
        assert_eq!(apart([a, b, R::new(0, 0, 640, 400)].into_iter()), [R::new(0, 0, 640, 400)]);
        // The last one reaches both.
        let row = [R::new(0, 0, 10, 10), R::new(20, 0, 10, 10), R::new(5, 0, 20, 10)];
        assert_eq!(apart(row.into_iter()), [R::new(0, 0, 30, 10)]);
        assert!(apart(std::iter::empty()).is_empty());
    }
}
