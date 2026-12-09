//! GPU client buffers (linux-dmabuf).
//!
//! Hardware-accelerated clients (GTK4's GL renderer, browsers, games, Qt
//! apps…) hand us dmabufs: GPU memory, not CPU-readable shared memory. We
//! import them on the host's render node with a GLES renderer and read the
//! pixels back. Without a GPU (e.g. in a container) this module reports
//! unavailable and clients fall back to wl_shm.

use std::fs::OpenOptions;
use std::path::PathBuf;

use smithay::backend::allocator::Fourcc;
use smithay::backend::allocator::dmabuf::Dmabuf;
use smithay::backend::allocator::gbm::GbmDevice;
use smithay::backend::allocator::Buffer;
use smithay::backend::drm::DrmNode;
use smithay::backend::egl::{EGLContext, EGLDisplay};
use smithay::backend::renderer::gles::{GlesRenderer, GlesTexture};
use smithay::backend::renderer::{Bind, Color32F, ExportMem, Frame, ImportDma, Offscreen, Renderer, TextureMapping};
use smithay::utils::{Buffer as BufferCoord, Physical, Rectangle, Size, Transform};

use crate::frame::{Image, R};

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
    // Keep the EGL display (and thus the GBM device) alive.
    _display: EGLDisplay,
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
        let gbm = GbmDevice::new(file)?;
        // Safety: the GBM device is moved into the display and outlives it.
        let display = unsafe { EGLDisplay::new(gbm)? };
        let context = EGLContext::new(&display)?;
        let renderer = unsafe { GlesRenderer::new(context)? };
        Ok(Gpu { renderer, node, drm, path: path.to_path_buf(), scratch: None, rows_flipped: None, _display: display })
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
        let t0 = std::time::Instant::now();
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
        let convert = if opaque { crate::frame::Convert::Opaque } else { crate::frame::Convert::None };
        let changed = crate::frame::copy_rows(img, r, rows, convert);
        tracing::trace!("gpu read {r:?}: draw+readback {t1:?}, map {t2:?}, total {:?}", t0.elapsed());
        Some(changed)
    }
}
