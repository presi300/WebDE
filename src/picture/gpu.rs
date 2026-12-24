//! GPU client buffers (linux-dmabuf).
//!
//! Hardware-accelerated clients (GTK4's GL renderer, browsers, games, Qt
//! apps…) hand us dmabufs: GPU memory, not CPU-readable shared memory. We
//! import them on the host's render node with a GLES renderer and read the
//! pixels back. Without a GPU (e.g. in a container) this module reports
//! unavailable and clients fall back to wl_shm.
//!
//! Windows sent as video aren't read back: they're drawn into GPU buffers of
//! ours (`Targets`), which the video encoder takes as they are, or which are
//! copied to memory for it while the session goes on (`Fetch`).

use std::fs::OpenOptions;
use std::os::fd::OwnedFd;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::{Arc, mpsc};
use std::time::{Duration, Instant};

use smithay::backend::allocator::Fourcc;
use smithay::backend::allocator::dmabuf::Dmabuf;
use smithay::backend::allocator::gbm::{GbmAllocator, GbmBufferFlags, GbmDevice};
use smithay::backend::allocator::{Allocator, Buffer, Modifier};
use smithay::backend::drm::DrmNode;
use smithay::backend::egl::fence::EGLFence;
use smithay::backend::egl::{EGLContext, EGLDisplay};
use smithay::backend::renderer::gles::{GlesError, GlesFrame, GlesMapping, GlesRenderer, GlesTarget, GlesTexProgram, GlesTexture, Uniform, UniformName, UniformType, ffi};
use smithay::backend::allocator::dmabuf::AsDmabuf;
use smithay::backend::renderer::sync::SyncPoint;
use smithay::backend::renderer::{Bind, Color32F, ExportMem, Frame, ImportDma, ImportMem, Offscreen, Renderer, Texture, TextureFilter, TextureMapping};
use smithay::utils::{Buffer as BufferCoord, Physical, Rectangle, Size, Transform};

use crate::picture::lossy::TILE;
use crate::picture::pixels::{Image, R};

/// What windows are drawn into for the video encoder.
pub const TARGET_FORMAT: Fourcc = Fourcc::Argb8888;

/// How the encoder takes our buffers on this machine: in the layout the GPU
/// likes best, or else only plain rows, or else not at all (then windows are
/// read back for it).
static TARGETS: AtomicU8 = AtomicU8::new(NATIVE);
const NATIVE: u8 = 0;
const LINEAR: u8 = 1;
const NONE: u8 = 2;

/// Can windows be drawn for the encoder?
pub fn targets_work() -> bool {
    TARGETS.load(Ordering::Relaxed) != NONE
}

/// The encoder couldn't take this one.
pub fn target_refused(buf: &Dmabuf) {
    let next = if buf.format().modifier == Modifier::Linear { NONE } else { LINEAR };
    if TARGETS.fetch_max(next, Ordering::Relaxed) < next {
        tracing::warn!("the video encoder can't take windows from the GPU {}", if next == NONE { "directly; they're read back for it" } else { "in its own layout; trying a plain one" });
    }
}

/// Set once a drawn window couldn't be fetched (`Gpu::fetch`).
static NO_FETCHING: AtomicBool = AtomicBool::new(false);

/// One never came: windows are drawn by us for such encoders from now on.
pub fn fetch_failed() {
    if !NO_FETCHING.swap(true, Ordering::Relaxed) {
        tracing::warn!("windows drawn on the GPU can't be fetched for the video encoder; they're drawn on the CPU for it");
    }
}

/// Can drawn windows be fetched for an encoder that takes none from the GPU?
pub fn fetching_works() -> bool {
    !NO_FETCHING.load(Ordering::Relaxed)
}

/// One with the encoder, one waiting for it, one being drawn, the last one to
/// compare that with, and one over.
const MAX_TARGETS: usize = 5;

/// A window's buffers to be drawn into for its video, in turn. One is free
/// again once the encoder has let go of its clone.
#[derive(Default)]
pub struct Targets {
    size: (u32, u32),
    level: u8,
    bufs: Vec<Arc<Dmabuf>>,
    /// What a window with see-through parts is drawn into first.
    blended: Option<GlesTexture>,
}

/// Part of a drawn window, read back once the GPU gets to it.
pub struct Readback {
    pub r: R,
    mapping: GlesMapping,
}

/// A drawn window on its way to memory, for an encoder that takes pixels only.
/// The GPU copies it while the session goes on; the encoder's thread waits.
pub struct Fetch {
    all: Readback,
    to: mpsc::Sender<Fetched>,
}

impl Fetch {
    /// Hand it over. Waits for the GPU, unless it's done by now.
    pub fn deliver(self, gpu: &mut Gpu) {
        let (w, h) = (self.all.r.w as usize, self.all.r.h as usize);
        let mapped = gpu.renderer.map_texture(&self.all.mapping).map(|d| (d.as_ptr(), d.len()));
        match (mapped, gpu.rows_flipped) {
            (Ok((px, len)), Some(flipped)) if len >= w * h * 4 => {
                let _ = self.to.send(Fetched { w: w as u32, h: h as u32, flipped, px, len, _mapping: self.all.mapping, _of: gpu.fetched.clone() });
            }
            // (The encoder notices, and the window is drawn by us.)
            _ => fetch_failed(),
        }
    }
}

/// A window in memory the GPU has copied it to. Reading it there is for the
/// encoder's thread: copying it once more held the main loop up for 7 ms a
/// frame at 1440p, longer than the GPU takes.
pub struct Fetched {
    pub w: u32,
    pub h: u32,
    /// Its first row is the lowest.
    pub flipped: bool,
    px: *const u8,
    len: usize,
    /// Keeps `px` mapped: the renderer unmaps it only once this is dropped.
    _mapping: GlesMapping,
    _of: Arc<()>,
}

// SAFETY: `px` is memory of this process, whichever thread reads it, and
// nobody writes to it any more (the GPU is done: mapping it waited for that).
// Dropping the mapping only sends the renderer a message.
unsafe impl Send for Fetched {}

impl Fetched {
    /// R, G, B, A, without gaps between the rows.
    pub fn px(&self) -> &[u8] {
        // SAFETY: mapped as long as `_mapping` lives, with this length.
        unsafe { std::slice::from_raw_parts(self.px, self.len) }
    }
}

/// Video has no transparency: this takes the colours as they are without
/// it, not darkened by their opacity (the page applies that: shape.rs).
const STRAIGHT: &str = "#version 100
//_DEFINES_
precision highp float;
uniform sampler2D tex;
uniform float alpha;
varying vec2 v_coords;
void main() {
    vec4 c = texture2D(tex, v_coords);
    gl_FragColor = vec4(c.a > 0.0 ? min(c.rgb / c.a, 1.0) : c.rgb, 1.0);
}
";

/// Draws a pixel for each square of `SQUARE` of two pictures of `size`: white
/// if they differ there. (For whole tiles at once it took the GPU ten times as
/// long: it's quick at many pixels, not at much work for each.)
const DIFFERENCE: &str = "#version 100
//_DEFINES_
precision highp float;
uniform sampler2D tex;
uniform sampler2D before;
uniform vec2 size;
uniform float flipped;
uniform float alpha;
varying vec2 v_coords;
const int SQUARE = 8;
void main() {
    // (Counted from the picture's top.)
    vec2 corner = floor(gl_FragCoord.xy) * float(SQUARE);
    float off = 0.0;
    for (int y = 0; y < SQUARE; y++) {
        for (int x = 0; x < SQUARE; x++) {
            vec2 at = corner + vec2(float(x), float(y)) + 0.5;
            if (at.x < size.x && at.y < size.y) {
                if (flipped > 0.5) at.y = size.y - at.y;
                vec3 d = abs(texture2D(tex, at / size).rgb - texture2D(before, at / size).rgb);
                off = max(off, max(d.r, max(d.g, d.b)));
            }
        }
    }
    gl_FragColor = vec4(vec3(off > 0.002 ? 1.0 : 0.0), 1.0);
}
";
/// As in `DIFFERENCE`.
const SQUARE: i32 = 8;

/// A picture to be drawn into a target.
pub struct Layer {
    pub tex: GlesTexture,
    /// x, y, width, height in the texture's pixels.
    pub src: (f64, f64, f64, f64),
    pub dst: R,
    pub alpha: f32,
    pub opaque: bool,
}

pub struct Gpu {
    pub renderer: GlesRenderer,
    pub node: DrmNode,
    /// The render node, for explicit sync (DRM syncobj timelines).
    pub drm: smithay::backend::drm::DrmDeviceFd,
    /// The render node's path (also used for VAAPI video encoding).
    pub path: PathBuf,
    /// Offscreen RGBA texture dmabufs are drawn into for readback.
    scratch: Option<(Size<i32, BufferCoord>, GlesTexture)>,
    /// Whether readback rows come out bottom-up, learned from the first full
    /// readback (partial readbacks need it to pick the right rows).
    rows_flipped: Option<bool>,
    /// For `Targets`, and the buffer layouts (modifiers) we can draw into.
    allocator: GbmAllocator<std::fs::File>,
    layouts: Vec<Modifier>,
    /// `STRAIGHT`, unless the GPU doesn't take it.
    straight: Option<GlesTexProgram>,
    /// `DIFFERENCE`, likewise.
    difference: Option<GlesTexProgram>,
    /// Each `Fetched` has one of these: they're read from this GPU's memory.
    fetched: Arc<()>,
    // Keep the EGL display (and thus the GBM device) alive.
    _display: EGLDisplay,
}

/// The end of a session waits this long for encoders still at a frame. (One
/// that takes longer hangs in its driver, and reads nothing any more.)
const LAST_FRAMES: Duration = Duration::from_secs(5);

impl Drop for Gpu {
    /// What was fetched is gone with the renderer: not while it's being read.
    fn drop(&mut self) {
        let t0 = Instant::now();
        while Arc::strong_count(&self.fetched) > 1 && t0.elapsed() < LAST_FRAMES {
            std::thread::sleep(Duration::from_millis(1));
        }
    }
}

impl Gpu {
    /// Open the configured render node, or the first usable one.
    pub fn new(cfg: &crate::config::Session) -> Option<Gpu> {
        if !cfg.gpu {
            tracing::info!("GPU disabled in the settings; clients will use wl_shm");
            return None;
        }
        let candidates: Vec<PathBuf> = match &cfg.render_node {
            Some(p) => vec![p.clone()],
            None => {
                let mut v: Vec<PathBuf> = std::fs::read_dir("/dev/dri")
                    .ok()?
                    .flatten()
                    .map(|e| e.path())
                    .filter(|p| p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("renderD")))
                    .collect();
                v.sort();
                v
            }
        };
        for path in candidates {
            match Self::open(&path) {
                Ok(gpu) => {
                    tracing::info!("GPU buffers enabled on {}", path.display());
                    return Some(gpu);
                }
                Err(e) => tracing::warn!("can't use {}: {e}", path.display()),
            }
        }
        tracing::warn!("no usable render node; GPU clients will fall back to wl_shm");
        None
    }

    fn open(path: &std::path::Path) -> Result<Gpu, Box<dyn std::error::Error>> {
        let file = OpenOptions::new().read(true).write(true).open(path)?;
        let node = DrmNode::from_path(path)?;
        let drm = smithay::backend::drm::DrmDeviceFd::new(smithay::utils::DeviceFd::from(std::os::fd::OwnedFd::from(file.try_clone()?)));
        let own = file.try_clone()?;
        let gbm = GbmDevice::new(file)?;
        let allocator = GbmAllocator::new(GbmDevice::new(own)?, GbmBufferFlags::RENDERING);
        // Safety: the GBM device is moved into the display and outlives it.
        let display = unsafe { EGLDisplay::new(gbm)? };
        let context = EGLContext::new(&display)?;
        let mut renderer = unsafe { GlesRenderer::new(context)? };
        // Scaled down (a resolution below 100 %), averaging keeps text legible.
        let _ = renderer.downscale_filter(TextureFilter::Linear);
        let layouts = renderer.egl_context().dmabuf_render_formats().iter().filter(|f| f.code == TARGET_FORMAT).map(|f| f.modifier).collect();
        let straight = renderer.compile_custom_texture_shader(STRAIGHT, &[]).map_err(|e| tracing::warn!("windows with see-through parts are drawn on the CPU: {e}")).ok();
        let uniforms = [UniformName::new("before", UniformType::_1i), UniformName::new("size", UniformType::_2f), UniformName::new("flipped", UniformType::_1f)];
        let difference = renderer.compile_custom_texture_shader(DIFFERENCE, &uniforms).map_err(|e| tracing::warn!("frames can't be compared on the GPU: {e}")).ok();
        Ok(Gpu { straight, difference, renderer, node, drm, path: path.to_path_buf(), scratch: None, rows_flipped: None, allocator, layouts, fetched: Arc::new(()), _display: display })
    }

    /// A buffer of `size` that nobody uses. None: the encoder is behind, or
    /// the GPU gives us none.
    pub fn target(&mut self, t: &mut Targets, size: (u32, u32)) -> Option<Arc<Dmabuf>> {
        let level = TARGETS.load(Ordering::Relaxed);
        if (t.size, t.level) != (size, level) {
            *t = Targets { size, level, ..Default::default() };
        }
        if let Some(b) = t.bufs.iter().find(|b| Arc::strong_count(b) == 1) {
            return Some(b.clone());
        }
        if t.bufs.len() >= MAX_TARGETS {
            return None;
        }
        let buf = self.allocator.create_buffer(size.0, size.1, TARGET_FORMAT, if level == NATIVE { &self.layouts } else { &[Modifier::Linear] }).map_err(|e| tracing::warn!("GPU buffer: {e}")).ok()?;
        let buf = Arc::new(buf.export().map_err(|e| tracing::warn!("GPU buffer: {e}")).ok()?);
        t.bufs.push(buf.clone());
        Some(buf)
    }

    pub fn texture(&mut self, dmabuf: &Dmabuf) -> Option<GlesTexture> {
        self.renderer.import_dmabuf(dmabuf, None).map_err(|e| tracing::warn!("dmabuf import: {e}")).ok()
    }

    pub fn upload(&mut self, img: &Image) -> Option<GlesTexture> {
        self.renderer.import_memory(&img.px, Fourcc::Abgr8888, (img.w as i32, img.h as i32).into(), false).map_err(|e| tracing::warn!("texture: {e}")).ok()
    }

    /// Draw `layers`, bottom to top, into `target`. Doesn't wait for the
    /// GPU: the result says when it's done. Also gives back how `parts` of it
    /// came out.
    pub fn draw(&mut self, target: &Dmabuf, layers: &[Layer], parts: &[R]) -> Option<(SyncPoint, Vec<Readback>)> {
        let size = target.size();
        let parts = if self.rows_flipped.is_some() { parts } else { &[] };
        let flipped = self.rows_flipped.unwrap_or_default();
        let mut target = target.clone();
        let whole = target.clone();
        let mut fb = self.renderer.bind(&mut target).map_err(|e| cant_draw_into(&whole, e)).ok()?;
        let phys = Size::<i32, Physical>::from((size.w, size.h));
        let mut draw = || {
            let mut frame = self.renderer.render(&mut fb, phys, Transform::Normal)?;
            draw_layers(&mut frame, layers, None)?;
            let done = frame.finish()?;
            Ok::<_, GlesError>((done, read_parts(&mut self.renderer, &fb, size.h, flipped, parts)?))
        };
        draw().map_err(|e| tracing::warn!("drawing a window: {e}")).ok()
    }

    /// `draw` for a window of `size` with see-through parts. Also gives
    /// back how `parts` of it came out.
    pub fn draw_see_through(&mut self, t: &mut Targets, target: &Dmabuf, size: (u32, u32), layers: &[Layer], parts: &[R]) -> Option<(SyncPoint, Vec<Readback>)> {
        let program = self.straight.clone()?;
        let flipped = self.rows_flipped?;
        let (w, h) = (size.0 as i32, size.1 as i32);
        if t.blended.as_ref().is_none_or(|b| (b.width(), b.height()) != size) {
            t.blended = self.renderer.create_buffer(Fourcc::Abgr8888, (w, h).into()).map_err(|e| tracing::warn!("GPU texture: {e}")).ok();
        }
        let blended = t.blended.as_mut()?;
        let phys = Size::<i32, Physical>::from((w, h));
        let mut blend = || {
            let mut fb = self.renderer.bind(blended)?;
            let mut frame = self.renderer.render(&mut fb, phys, Transform::Normal)?;
            frame.clear(Color32F::TRANSPARENT, &[Rectangle::from_size(phys)])?;
            draw_layers(&mut frame, layers, None)?;
            let _ = frame.finish()?;
            read_parts(&mut self.renderer, &fb, h, flipped, parts)
        };
        let parts = blend().map_err(|e| tracing::warn!("drawing a window: {e}")).ok()?;

        let full = target.size();
        let src = (0.0, 0.0, w as f64, h as f64);
        let layer = |w, h| Layer { tex: blended.clone(), src, dst: R::new(0, 0, w, h), alpha: 1.0, opaque: true };
        // (An odd size: the repeated column and row are from one that fills it.)
        let layers = if (full.w, full.h) == (w, h) { vec![layer(w, h)] } else { vec![layer(full.w, full.h), layer(w, h)] };
        let whole = target.clone();
        let mut target = target.clone();
        let mut draw = || {
            let mut fb = self.renderer.bind(&mut target).inspect_err(|_| target_refused(&whole))?;
            let mut frame = self.renderer.render(&mut fb, (full.w, full.h).into(), Transform::Normal)?;
            draw_layers(&mut frame, &layers, Some(&program))?;
            frame.finish()
        };
        let done = draw().map_err(|e| tracing::warn!("drawing a window: {e}")).ok()?;
        Some((done, parts))
    }

    /// Start copying a drawn target to memory. Doesn't wait for the GPU: it's
    /// to be delivered once the file descriptor is readable (none: at once),
    /// and comes out at the receiver.
    pub fn fetch(&mut self, target: &Dmabuf) -> Option<(Fetch, Option<OwnedFd>, mpsc::Receiver<Fetched>)> {
        let started = self.start_fetch(target).map_err(|e| {
            tracing::warn!("fetching a window: {e}");
            fetch_failed();
        });
        let (all, done) = started.ok()?;
        let (to, pixels) = mpsc::channel();
        Some((Fetch { all, to }, done, pixels))
    }

    fn start_fetch(&mut self, target: &Dmabuf) -> Result<(Readback, Option<OwnedFd>), Box<dyn std::error::Error>> {
        let flipped = self.rows_flipped.ok_or("its rows' order isn't known")?;
        let size = target.size();
        let mut target = target.clone();
        let fb = self.renderer.bind(&mut target)?;
        let all = read_parts(&mut self.renderer, &fb, size.h, flipped, &[R::new(0, 0, size.w, size.h)])?.pop().ok_or("nothing was read")?;
        drop(fb);
        let fence = EGLFence::create(self.renderer.egl_context().display());
        // SAFETY: only sends off what was asked for (the fence with it).
        self.renderer.with_context(|gl| unsafe { gl.Flush() })?;
        Ok((all, fence.ok().and_then(|f| f.export().ok())))
    }

    /// Which tiles (lossy.rs) of two targets differ, row by row from the top.
    /// Waits for the GPU, until it has drawn them too.
    pub fn different_tiles(&mut self, before: &Dmabuf, after: &Dmabuf) -> Option<Vec<bool>> {
        let program = self.difference.clone()?;
        let flipped = self.rows_flipped?;
        let size = after.size();
        // (Others may have to be drawn from in a way the shader doesn't know.)
        let plain = |b: &Dmabuf| b.size() == size && self.renderer.egl_context().dmabuf_render_formats().contains(&b.format());
        if !plain(before) || !plain(after) {
            return None;
        }
        let (columns, rows) = ((size.w + SQUARE - 1) / SQUARE, (size.h + SQUARE - 1) / SQUARE);
        let (before, after) = (self.texture(before)?, self.texture(after)?);
        let squares = Size::<i32, Physical>::from((columns, rows));
        let mut compare = || {
            let mut grid: GlesTexture = self.renderer.create_buffer(Fourcc::Abgr8888, (columns, rows).into())?;
            let mut fb = self.renderer.bind(&mut grid)?;
            let mut frame = self.renderer.render(&mut fb, squares, Transform::Normal)?;
            // SAFETY: binds a texture that lives, to a unit nothing else uses.
            let bind = |frame: &mut GlesFrame<'_, '_>, id| frame.with_context(|gl| unsafe {
                gl.ActiveTexture(ffi::TEXTURE1);
                gl.BindTexture(ffi::TEXTURE_2D, id);
                gl.TexParameteri(ffi::TEXTURE_2D, ffi::TEXTURE_MIN_FILTER, ffi::NEAREST as i32);
                gl.TexParameteri(ffi::TEXTURE_2D, ffi::TEXTURE_MAG_FILTER, ffi::NEAREST as i32);
                gl.ActiveTexture(ffi::TEXTURE0);
            });
            bind(&mut frame, before.tex_id())?;
            let all = [Rectangle::from_size(squares)];
            let uniforms = [Uniform::new("before", 1), Uniform::new("size", (size.w as f32, size.h as f32)), Uniform::new("flipped", flipped as i32 as f32)];
            let src = Rectangle::from_size((size.w as f64, size.h as f64).into());
            frame.render_texture_from_to(&after, src, all[0], &all, &all, Transform::Normal, 1.0, Some(&program), &uniforms)?;
            bind(&mut frame, 0)?;
            let _ = frame.finish()?;
            let mapping = self.renderer.copy_framebuffer(&fb, Rectangle::from_size((columns, rows).into()), Fourcc::Abgr8888)?;
            drop(fb);
            let squares = self.renderer.map_texture(&mapping)?.as_chunks::<4>().0;
            let per_tile = (TILE / SQUARE) as usize;
            let tiles = squares.chunks(columns as usize * per_tile).flat_map(|rows| {
                (0..columns as usize).step_by(per_tile).map(move |x| rows.chunks(columns as usize).any(|row| row[x..].iter().take(per_tile).any(|p| p[0] > 0)))
            });
            Ok::<_, GlesError>(tiles.collect())
        };
        compare().map_err(|e| tracing::warn!("comparing frames: {e}")).ok()
    }

    /// The rows of `part`, from its top: R, G, B, A, as blended.
    pub fn rows<'a>(&mut self, part: &'a Readback) -> Option<impl Iterator<Item = &'a [u8]> + use<'a>> {
        let flipped = self.rows_flipped?;
        let data = self.renderer.map_texture(&part.mapping).map_err(|e| tracing::warn!("reading a window's edge: {e}")).ok()?;
        let (row, h) = (part.r.w as usize * 4, part.r.h as usize);
        if data.len() < row * h {
            return None;
        }
        Some((0..h).map(move |y| {
            let y = if flipped { h - 1 - y } else { y };
            &data[y * row..][..row]
        }))
    }

    /// Called when a client creates a dmabuf-backed wl_buffer: can we use it?
    pub fn can_import(&mut self, dmabuf: &Dmabuf) -> bool {
        self.renderer.import_dmabuf(dmabuf, None).is_ok()
    }

    /// Read rectangle `r` of a dmabuf back into the same place in `img`
    /// (premultiplied RGBA, the dmabuf's size). Returns the part that
    /// actually changed (`Some(None)`: nothing did), or `None` on failure.
    ///
    /// Imported dmabufs can't always be read directly (they may be
    /// external-only textures, or YUV), so draw them into an RGBA
    /// offscreen texture on the GPU and read that back.
    pub fn read_into(&mut self, dmabuf: &Dmabuf, img: &mut Image, r: R) -> Option<Option<R>> {
        let size = dmabuf.size();
        if (img.w, img.h) != (size.w as u32, size.h as u32) {
            return None;
        }
        let t0 = Instant::now();
        // Until we know the row order, read everything.
        let r = if self.rows_flipped.is_none() { R::new(0, 0, size.w, size.h) } else { r };
        let Ok(tex) = self.renderer.import_dmabuf(dmabuf, None).map_err(|e| tracing::warn!("dmabuf import: {e}")) else {
            return None;
        };
        let buf_size = Size::<i32, BufferCoord>::from((size.w, size.h));
        if self.scratch.as_ref().is_none_or(|(s, _)| *s != buf_size) {
            let Ok(t) = self.renderer.create_buffer(Fourcc::Abgr8888, buf_size) else { return None };
            self.scratch = Some((buf_size, t));
        }
        let (_, target) = self.scratch.as_mut().unwrap();
        let Ok(mut fb) = self.renderer.bind(target).map_err(|e| tracing::warn!("bind: {e}")) else { return None };
        let phys = Size::<i32, Physical>::from((size.w, size.h));
        let full = Rectangle::from_size(phys);
        // Drawing the whole texture is cheap; reading it back is what costs.
        let drawn = (|| {
            let mut frame = self.renderer.render(&mut fb, phys, Transform::Normal).ok()?;
            frame.clear(Color32F::TRANSPARENT, &[full]).ok()?;
            Frame::render_texture_from_to(
                &mut frame,
                &tex,
                Rectangle::from_size(buf_size.to_f64()),
                full,
                &[full],
                &[],
                Transform::Normal,
                1.0,
            )
            .ok()?;
            frame.finish().ok()
        })();
        drawn.as_ref()?;
        // GL framebuffers are bottom-up. Smithay's offscreen render already
        // compensates in a way `flipped()` doesn't reflect, so the rows we
        // get are the opposite of what it reports (verified with
        // eglgears_wayland: without this the image is upside down).
        let gl_y = if self.rows_flipped == Some(true) { size.h - r.y - r.h } else { r.y };
        let region = Rectangle::<i32, BufferCoord>::new((r.x, gl_y).into(), (r.w, r.h).into());
        // Abgr8888 is R, G, B, A in memory.
        let Ok(mapping) = self
            .renderer
            .copy_framebuffer(&fb, region, Fourcc::Abgr8888)
            .map_err(|e| tracing::warn!("dmabuf readback: {e}"))
        else {
            return None;
        };
        drop(fb);
        let t1 = t0.elapsed();
        let flipped = !mapping.flipped();
        if self.rows_flipped.is_none() {
            self.rows_flipped = Some(flipped); // `r` was the full buffer
        }
        let Ok(data) = self.renderer.map_texture(&mapping) else { return None };
        let t2 = t0.elapsed();
        let row = r.w as usize * 4;
        if data.len() < row * r.h as usize {
            return None;
        }
        // Formats without alpha (XRGB…) may read back undefined alpha.
        let opaque = format!("{:?}", dmabuf.format().code).starts_with('X');
        let rows = (0..r.h as usize).map(|y| {
            let src_y = if flipped { r.h as usize - 1 - y } else { y };
            (r.y as usize + y, &data[src_y * row..(src_y + 1) * row])
        });
        let convert = if opaque { crate::picture::surfaces::Convert::Opaque } else { crate::picture::surfaces::Convert::None };
        let changed = crate::picture::surfaces::copy_rows(img, r, rows, convert);
        tracing::trace!("gpu read {r:?}: draw+readback {t1:?}, map {t2:?}, total {:?}", t0.elapsed());
        Some(changed)
    }
}

/// The GPU doesn't draw into a target of this layout: another is tried.
fn cant_draw_into(target: &Dmabuf, e: GlesError) {
    tracing::warn!("bind: {e}");
    target_refused(target);
}

/// Have `parts` of what was drawn, `h` rows high, read back.
fn read_parts(renderer: &mut GlesRenderer, fb: &GlesTarget<'_>, h: i32, flipped: bool, parts: &[R]) -> Result<Vec<Readback>, GlesError> {
    let read = |r: &R| {
        // (Rows: see `read_into`.)
        let y = if flipped { h - r.y - r.h } else { r.y };
        let mapping = renderer.copy_framebuffer(fb, Rectangle::new((r.x, y).into(), (r.w, r.h).into()), Fourcc::Abgr8888)?;
        Ok(Readback { r: *r, mapping })
    };
    parts.iter().map(read).collect()
}

fn draw_layers(frame: &mut GlesFrame<'_, '_>, layers: &[Layer], program: Option<&GlesTexProgram>) -> Result<(), GlesError> {
    for l in layers {
        let src = Rectangle::<f64, BufferCoord>::new((l.src.0, l.src.1).into(), (l.src.2, l.src.3).into());
        let dst = Rectangle::<i32, Physical>::new((l.dst.x, l.dst.y).into(), (l.dst.w, l.dst.h).into());
        let all = [Rectangle::from_size(dst.size)];
        let opaque: &[_] = if l.opaque { &all } else { &[] };
        frame.render_texture_from_to(&l.tex, src, dst, &all, opaque, Transform::Normal, l.alpha, program, &[])?;
    }
    Ok(())
}
