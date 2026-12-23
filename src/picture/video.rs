//! H.264 or HEVC encoding of busy windows (games, video), through FFmpeg:
//! VAAPI on the GPU when available, otherwise x264 (H.264 only).
//!
//! Low-latency settings: no B-frames, one frame in flight in the encoder,
//! keyframes only when asked for (a new viewer, a decoder that lost track,
//! a size change). Output is Annex B with the parameter sets (VPS for
//! HEVC, SPS, PPS) before each keyframe,
//! which WebCodecs decodes without extra configuration.

// FFmpeg's constants come from generated bindings, whose integer types
// differ between FFmpeg versions: the casts are needed with some.
#![allow(clippy::unnecessary_cast)]

use std::ffi::{CStr, CString};
use std::os::fd::AsRawFd;
use std::ptr;

use ffmpeg_sys_next as ff;
use smithay::backend::allocator::dmabuf::Dmabuf;
use smithay::backend::allocator::Buffer;

use crate::config::VideoEncoder;

/// How RGB becomes the video's YUV: BT.601, and marked so, rather than the
/// BT.709 usual at these sizes. Chromium on Linux takes what the GPU decoded for
/// BT.601 whatever it's marked as (seen with 158 on an RX 6800 XT): its colours
/// were off, next to parts that are exact. BT.601 marked as such is right there,
/// and wherever the mark is heeded.
const MATRIX: ff::AVColorSpace = ff::AVColorSpace::AVCOL_SPC_SMPTE170M;
/// The same by FFmpeg's other names for it: swscale's...
const MATRIX_SWS: i32 = ff::SWS_CS_SMPTE170M as i32;
/// ...and its filters'.
const MATRIX_FILTER: &str = "smpte170m";

/// A running encoder for one window size.
pub struct Encoder {
    ctx: *mut ff::AVCodecContext,
    sws: *mut ff::SwsContext,
    /// CPU-side YUV frame (NV12 for VAAPI, YUV420P for x264).
    sw: *mut ff::AVFrame,
    hw_frames: *mut ff::AVBufferRef,
    hw_device: *mut ff::AVBufferRef,
    /// For frames already on the GPU (VAAPI, opened with the first one).
    import: Option<Import>,
    pkt: *mut ff::AVPacket,
    pub width: u32,
    pub height: u32,
    /// The frames' size (even), before scaling.
    pub src_w: u32,
    pub src_h: u32,
    pub kind: Kind,
    /// HEVC rather than H.264.
    pub hevc: bool,
    pub kbps: u32,
    pts: i64,
}

// The raw pointers are only used from the thread that owns the encoder.
unsafe impl Send for Encoder {}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Vaapi,
    X264,
}

fn err_str(e: i32) -> String {
    let mut buf = [0 as std::ffi::c_char; 128];
    // SAFETY: av_strerror writes a NUL-terminated string into buf.
    unsafe {
        ff::av_strerror(e, buf.as_mut_ptr(), buf.len());
        CStr::from_ptr(buf.as_ptr()).to_string_lossy().into_owned()
    }
}

fn check(e: i32, what: &str) -> Result<(), String> {
    if e < 0 { Err(format!("{what}: {}", err_str(e))) } else { Ok(()) }
}

/// Encoders to try for a setting, best first.
pub fn candidates(setting: VideoEncoder) -> &'static [Kind] {
    match setting {
        VideoEncoder::Auto => &[Kind::Vaapi, Kind::X264],
        VideoEncoder::Vaapi => &[Kind::Vaapi],
        VideoEncoder::X264 => &[Kind::X264],
        VideoEncoder::Off => &[],
    }
}

/// Quiet FFmpeg's own logging (it would print to stderr).
pub fn init_logging() {
    // SAFETY: plain setter.
    unsafe { ff::av_log_set_level(ff::AV_LOG_ERROR as i32) };
}

fn set_kbps(c: &mut ff::AVCodecContext, kbps: u32) {
    c.bit_rate = kbps as i64 * 1000;
    c.rc_max_rate = kbps as i64 * 1500;
    c.rc_buffer_size = (kbps as i32).saturating_mul(500);
}

impl Encoder {
    /// `render_node` is used for VAAPI. Sizes are rounded up to even.
    /// `src`: the frames' size; `size`: the video's (smaller when scaling
    /// down). `hevc`: HEVC rather than H.264 (VAAPI only).
    pub fn new(kind: Kind, hevc: bool, src: (u32, u32), size: (u32, u32), fps: u32, kbps: u32, render_node: &str) -> Result<Encoder, String> {
        let (width, height) = ((size.0 + 1) & !1, (size.1 + 1) & !1);
        let (src_w, src_h) = ((src.0 + 1) & !1, (src.1 + 1) & !1);
        let mut e = Encoder {
            ctx: ptr::null_mut(),
            sws: ptr::null_mut(),
            sw: ptr::null_mut(),
            hw_frames: ptr::null_mut(),
            hw_device: ptr::null_mut(),
            import: None,
            pkt: ptr::null_mut(),
            width,
            height,
            src_w,
            src_h,
            kind,
            hevc,
            kbps,
            pts: 0,
        };
        // SAFETY: standard FFmpeg setup; every allocation is checked and
        // freed in Drop (also on the error paths, since `e` owns them).
        unsafe {
            let name = match (kind, hevc) {
                (Kind::Vaapi, false) => c"h264_vaapi",
                (Kind::Vaapi, true) => c"hevc_vaapi",
                (Kind::X264, false) => c"libx264",
                (Kind::X264, true) => return Err("HEVC is only encoded on the GPU".into()),
            };
            let codec = ff::avcodec_find_encoder_by_name(name.as_ptr());
            if codec.is_null() {
                return Err(format!("{name:?} not available"));
            }
            e.ctx = ff::avcodec_alloc_context3(codec);
            let c = &mut *e.ctx;
            c.width = width as i32;
            c.height = height as i32;
            // Timestamps in ms: frames come at irregular times.
            c.time_base = ff::AVRational { num: 1, den: 1000 };
            c.framerate = ff::AVRational { num: fps as i32, den: 1 };
            c.gop_size = i32::MAX; // keyframes on demand only
            c.max_b_frames = 0;
            set_kbps(c, kbps);
            c.color_range = ff::AVColorRange::AVCOL_RANGE_MPEG;
            c.colorspace = MATRIX;
            c.color_primaries = ff::AVColorPrimaries::AVCOL_PRI_BT709;
            c.color_trc = ff::AVColorTransferCharacteristic::AVCOL_TRC_BT709;
            c.flags |= ff::AV_CODEC_FLAG_LOW_DELAY as i32;

            let mut opts: *mut ff::AVDictionary = ptr::null_mut();
            let set = |opts: &mut *mut ff::AVDictionary, k: &CStr, v: &str| {
                let v = CString::new(v).unwrap();
                ff::av_dict_set(opts, k.as_ptr(), v.as_ptr(), 0);
            };
            let sw_format = match kind {
                Kind::Vaapi => {
                    let dev = CString::new(render_node).unwrap();
                    check(
                        ff::av_hwdevice_ctx_create(&mut e.hw_device, ff::AVHWDeviceType::AV_HWDEVICE_TYPE_VAAPI, dev.as_ptr(), ptr::null_mut(), 0),
                        "VAAPI device",
                    )?;
                    e.hw_frames = ff::av_hwframe_ctx_alloc(e.hw_device);
                    let fc = &mut *((*e.hw_frames).data as *mut ff::AVHWFramesContext);
                    fc.format = ff::AVPixelFormat::AV_PIX_FMT_VAAPI;
                    fc.sw_format = ff::AVPixelFormat::AV_PIX_FMT_NV12;
                    fc.width = width as i32;
                    fc.height = height as i32;
                    fc.initial_pool_size = 4;
                    check(ff::av_hwframe_ctx_init(e.hw_frames), "VAAPI frames")?;
                    c.pix_fmt = ff::AVPixelFormat::AV_PIX_FMT_VAAPI;
                    c.hw_frames_ctx = ff::av_buffer_ref(e.hw_frames);
                    set(&mut opts, c"rc_mode", "VBR");
                    set(&mut opts, c"async_depth", "1");
                    // HEVC's Main: 8 bits, what every HEVC decoder takes.
                    set(&mut opts, c"profile", if hevc { "main" } else { "high" });
                    ff::AVPixelFormat::AV_PIX_FMT_NV12
                }
                Kind::X264 => {
                    c.pix_fmt = ff::AVPixelFormat::AV_PIX_FMT_YUV420P;
                    c.thread_count = 0;
                    set(&mut opts, c"preset", "superfast");
                    set(&mut opts, c"tune", "zerolatency");
                    set(&mut opts, c"profile", "high");
                    // In-band SPS/PPS on every keyframe; no periodic ones.
                    set(&mut opts, c"x264-params", "repeat-headers=1:keyint=infinite:scenecut=0");
                    set(&mut opts, c"forced-idr", "1");
                    ff::AVPixelFormat::AV_PIX_FMT_YUV420P
                }
            };
            let r = ff::avcodec_open2(e.ctx, codec, &mut opts);
            ff::av_dict_free(&mut opts);
            check(r, "open encoder")?;

            e.sw = ff::av_frame_alloc();
            (*e.sw).format = sw_format as i32;
            (*e.sw).width = width as i32;
            (*e.sw).height = height as i32;
            check(ff::av_frame_get_buffer(e.sw, 0), "frame buffer")?;
            // Colour conversion is the costliest CPU step (more than the
            // hardware encode itself at 1440p and up): spread it over
            // several threads.
            e.sws = ff::sws_alloc_context();
            if e.sws.is_null() {
                return Err("swscale".into());
            }
            let threads = std::thread::available_parallelism().map_or(4, |n| n.get()).min(8) as i64;
            let sws = e.sws as *mut std::ffi::c_void;
            for (k, v) in [
                (c"srcw", src_w as i64),
                (c"srch", src_h as i64),
                (c"src_format", ff::AVPixelFormat::AV_PIX_FMT_RGBA as i64),
                (c"dstw", width as i64),
                (c"dsth", height as i64),
                (c"dst_format", sw_format as i64),
                // SWS_POINT when the size stays (no scaling happens), else
                // SWS_FAST_BILINEAR (cheap, and smooth enough for motion).
                (c"sws_flags", if (src_w, src_h) == (width, height) { 16 } else { 1 }),
                (c"threads", threads),
            ] {
                ff::av_opt_set_int(sws, k.as_ptr(), v, 0);
            }
            if ff::sws_init_context(e.sws, ptr::null_mut(), ptr::null_mut()) < 0 {
                return Err("swscale".into());
            }
            // Full-range RGB in, limited-range YUV out.
            let coeffs = ff::sws_getCoefficients(MATRIX_SWS);
            ff::sws_setColorspaceDetails(e.sws, coeffs, 1, coeffs, 0, 0, 1 << 16, 1 << 16);
            e.pkt = ff::av_packet_alloc();
        }
        Ok(e)
    }

    /// Whether it takes another bitrate while it runs. (FFmpeg gives VAAPI's
    /// encoders theirs with keyframes only, always the first one.)
    pub fn can_change_kbps(&self) -> bool {
        self.kind == Kind::X264
    }

    /// Another bitrate from the next frame on, if it `can_change_kbps`.
    pub fn change_kbps(&mut self, kbps: u32) {
        self.kbps = kbps;
        // SAFETY: the context is open, and only used from this thread.
        set_kbps(unsafe { &mut *self.ctx }, kbps);
    }

    /// Encode one RGBA frame (`stride` bytes per row, at least the
    /// encoder's size; extra rows/columns are ignored, missing ones
    /// repeated). Returns the access unit and whether it's a
    /// keyframe.
    pub fn encode(&mut self, rgba: &[u8], w: u32, h: u32, stride: usize, time_ms: i64, key: bool) -> Result<(Vec<u8>, bool), String> {
        // Window sizes can be odd; the encoder's is even. Pad by repeating
        // the last row/column.
        let padded;
        let (src, stride) = if (w, h) != (self.src_w, self.src_h) {
            let ew = self.src_w as usize;
            let mut p = vec![0u8; ew * 4 * self.src_h as usize];
            for y in 0..self.src_h as usize {
                let sy = y.min(h as usize - 1);
                let row = &rgba[sy * stride..sy * stride + w as usize * 4];
                let out = &mut p[y * ew * 4..(y + 1) * ew * 4];
                out[..row.len()].copy_from_slice(row);
                for x in w as usize..ew {
                    out.copy_within((w as usize - 1) * 4..w as usize * 4, x * 4);
                }
            }
            padded = p;
            (&padded[..], ew * 4)
        } else {
            (rgba, stride)
        };
        // SAFETY: buffers are sized for the encoder's dimensions (checked
        // above); FFmpeg calls follow the documented send/receive protocol.
        unsafe {
            check(ff::av_frame_make_writable(self.sw), "frame writable")?;
            // sws_scale_frame is the API that uses the context's threads.
            let mut input = ff::av_frame_alloc();
            (*input).format = ff::AVPixelFormat::AV_PIX_FMT_RGBA as i32;
            (*input).width = self.src_w as i32;
            (*input).height = self.src_h as i32;
            (*input).data[0] = src.as_ptr() as *mut u8;
            (*input).linesize[0] = stride as i32;
            let r = ff::sws_scale_frame(self.sws, self.sw, input);
            ff::av_frame_free(&mut input);
            check(r, "colour conversion")?;
            // Keep timestamps increasing even if the clock doesn't.
            self.pts = time_ms.max(self.pts + 1);
            let frame = match self.kind {
                Kind::Vaapi => {
                    let hw = ff::av_frame_alloc();
                    let r = ff::av_hwframe_get_buffer(self.hw_frames, hw, 0);
                    if r < 0 {
                        ff::av_frame_free(&mut (hw as *mut _));
                        return Err(format!("VAAPI surface: {}", err_str(r)));
                    }
                    let r = ff::av_hwframe_transfer_data(hw, self.sw, 0);
                    if r < 0 {
                        ff::av_frame_free(&mut (hw as *mut _));
                        return Err(format!("VAAPI upload: {}", err_str(r)));
                    }
                    hw
                }
                Kind::X264 => ff::av_frame_clone(self.sw),
            };
            self.send(frame, key)
        }
    }

    /// Encode a frame from a GPU buffer of the encoder's source size: its
    /// colours are converted (and it's scaled) on the GPU. It can be reused
    /// once this returns.
    pub fn encode_dmabuf(&mut self, buf: &Dmabuf, time_ms: i64, key: bool) -> Result<(Vec<u8>, bool), String> {
        if self.kind != Kind::Vaapi || (buf.width(), buf.height()) != (self.src_w, self.src_h) {
            return Err("not a frame for this encoder".into());
        }
        if self.import.is_none() {
            self.import = Some(Import::new(self.hw_device, (self.src_w, self.src_h), (self.width, self.height))?);
        }
        let frame = self.import.as_ref().unwrap().convert(buf)?;
        self.pts = time_ms.max(self.pts + 1);
        // SAFETY: `convert` gives us a frame of our own.
        unsafe { self.send(frame, key) }
    }

    /// Hand a frame to the encoder (it's freed) and take what comes out.
    unsafe fn send(&mut self, frame: *mut ff::AVFrame, key: bool) -> Result<(Vec<u8>, bool), String> {
        // SAFETY: `frame` is valid and ours; FFmpeg calls follow the
        // documented send/receive protocol.
        unsafe {
            (*frame).pts = self.pts;
            if key {
                (*frame).pict_type = ff::AVPictureType::AV_PICTURE_TYPE_I;
                (*frame).flags |= ff::AV_FRAME_FLAG_KEY as i32;
            } else {
                (*frame).pict_type = ff::AVPictureType::AV_PICTURE_TYPE_NONE;
            }
            let r = ff::avcodec_send_frame(self.ctx, frame);
            let mut f = frame;
            ff::av_frame_free(&mut f);
            check(r, "encode")?;
            let mut out = Vec::new();
            let mut is_key = false;
            loop {
                let r = ff::avcodec_receive_packet(self.ctx, self.pkt);
                if r == ff::AVERROR(ff::EAGAIN) || r == ff::AVERROR_EOF {
                    break;
                }
                check(r, "receive packet")?;
                let p = &*self.pkt;
                out.extend_from_slice(std::slice::from_raw_parts(p.data, p.size as usize));
                is_key |= p.flags & ff::AV_PKT_FLAG_KEY as i32 != 0;
                ff::av_packet_unref(self.pkt);
            }
            Ok((out, is_key))
        }
    }
}

/// Tells the same dmabuf from another.
fn inode(fd: i32) -> Option<u64> {
    // SAFETY: fstat fills in a plain struct.
    unsafe {
        let mut s: libc::stat = std::mem::zeroed();
        (libc::fstat(fd, &mut s) == 0).then_some(s.st_ino)
    }
}

/// Takes GPU buffers into VAAPI and converts them to what the encoder wants:
/// buffer → `scale_vaapi` (RGB to limited-range NV12) → sink.
struct Import {
    /// Describes the imported buffers (VAAPI surfaces of RGB pixels).
    frames: *mut ff::AVBufferRef,
    graph: *mut ff::AVFilterGraph,
    src: *mut ff::AVFilterContext,
    sink: *mut ff::AVFilterContext,
}

impl Import {
    fn new(device: *mut ff::AVBufferRef, (sw, sh): (u32, u32), (w, h): (u32, u32)) -> Result<Import, String> {
        let mut i = Import { frames: ptr::null_mut(), graph: ptr::null_mut(), src: ptr::null_mut(), sink: ptr::null_mut() };
        // SAFETY: as in `Encoder::new`: checked, and freed in Drop.
        unsafe {
            i.frames = ff::av_hwframe_ctx_alloc(device);
            if i.frames.is_null() {
                return Err("import frames".into());
            }
            let fc = &mut *((*i.frames).data as *mut ff::AVHWFramesContext);
            fc.format = ff::AVPixelFormat::AV_PIX_FMT_VAAPI;
            fc.sw_format = ff::AVPixelFormat::AV_PIX_FMT_BGRA;
            fc.width = sw as i32;
            fc.height = sh as i32;
            check(ff::av_hwframe_ctx_init(i.frames), "import frames")?;

            i.graph = ff::avfilter_graph_alloc();
            if i.graph.is_null() {
                return Err("filter graph".into());
            }
            (*i.graph).nb_threads = 1;
            i.src = ff::avfilter_graph_alloc_filter(i.graph, ff::avfilter_get_by_name(c"buffer".as_ptr()), c"in".as_ptr());
            let par = ff::av_buffersrc_parameters_alloc();
            if i.src.is_null() || par.is_null() {
                ff::av_free(par as *mut _);
                return Err("filter source".into());
            }
            (*par).format = ff::AVPixelFormat::AV_PIX_FMT_VAAPI as i32;
            (*par).width = sw as i32;
            (*par).height = sh as i32;
            (*par).time_base = ff::AVRational { num: 1, den: 1000 };
            (*par).hw_frames_ctx = i.frames;
            (*par).color_space = ff::AVColorSpace::AVCOL_SPC_RGB;
            (*par).color_range = ff::AVColorRange::AVCOL_RANGE_JPEG;
            let r = ff::av_buffersrc_parameters_set(i.src, par);
            ff::av_free(par as *mut _);
            check(r, "filter source")?;
            check(ff::avfilter_init_str(i.src, ptr::null()), "filter source")?;

            let mut scale = ptr::null_mut();
            let args = CString::new(format!("w={w}:h={h}:format=nv12:out_color_matrix={MATRIX_FILTER}:out_range=limited:out_color_primaries=bt709:out_color_transfer=bt709")).unwrap();
            let filter = ff::avfilter_get_by_name(c"scale_vaapi".as_ptr());
            if filter.is_null() {
                return Err("scale_vaapi not available".into());
            }
            check(ff::avfilter_graph_create_filter(&mut scale, filter, c"scale".as_ptr(), args.as_ptr(), ptr::null_mut(), i.graph), "scale_vaapi")?;
            let sink = ff::avfilter_get_by_name(c"buffersink".as_ptr());
            check(ff::avfilter_graph_create_filter(&mut i.sink, sink, c"out".as_ptr(), ptr::null(), ptr::null_mut(), i.graph), "filter sink")?;
            check(ff::avfilter_link(i.src, 0, scale, 0), "filter link")?;
            check(ff::avfilter_link(scale, 0, i.sink, 0), "filter link")?;
            check(ff::avfilter_graph_config(i.graph, ptr::null_mut()), "filter graph")?;
        }
        Ok(i)
    }

    /// The buffer's picture as a new frame for the encoder.
    fn convert(&self, buf: &Dmabuf) -> Result<*mut ff::AVFrame, String> {
        let planes = buf.num_planes();
        // SAFETY: the descriptor lives in a buffer the frame owns; the file
        // descriptors in it are `buf`'s, which outlives the mapping.
        unsafe {
            let mut drm = ff::av_frame_alloc();
            let mut mapped = ff::av_frame_alloc();
            let mut out = ff::av_frame_alloc();
            let r = (|| {
                let mut desc: ff::AVDRMFrameDescriptor = std::mem::zeroed();
                if planes > desc.objects.len() {
                    return Err("too many planes".to_string());
                }
                desc.nb_layers = 1;
                desc.layers[0].format = buf.format().code as u32;
                desc.layers[0].nb_planes = planes as i32;
                for (n, ((fd, offset), stride)) in buf.handles().zip(buf.offsets()).zip(buf.strides()).enumerate() {
                    let fd = fd.as_raw_fd();
                    // Planes of one buffer are one object, however many file
                    // descriptors it has: drivers refuse it otherwise.
                    let inode = inode(fd);
                    let known = desc.objects[..desc.nb_objects as usize].iter().position(|o| self::inode(o.fd) == inode);
                    let object = known.unwrap_or_else(|| {
                        let o = desc.nb_objects as usize;
                        desc.objects[o].fd = fd;
                        desc.objects[o].size = libc::lseek(fd, 0, libc::SEEK_END).max(0) as _;
                        desc.objects[o].format_modifier = buf.format().modifier.into();
                        desc.nb_objects += 1;
                        o
                    });
                    desc.layers[0].planes[n].object_index = object as i32;
                    desc.layers[0].planes[n].offset = offset as _;
                    desc.layers[0].planes[n].pitch = stride as _;
                }
                let own = ff::av_buffer_alloc(std::mem::size_of_val(&desc) as _);
                if own.is_null() {
                    return Err("out of memory".into());
                }
                ptr::write_unaligned((*own).data as *mut ff::AVDRMFrameDescriptor, desc);
                (*drm).buf[0] = own;
                (*drm).data[0] = (*own).data;
                (*drm).format = ff::AVPixelFormat::AV_PIX_FMT_DRM_PRIME as i32;
                (*drm).width = buf.width() as i32;
                (*drm).height = buf.height() as i32;

                (*mapped).format = ff::AVPixelFormat::AV_PIX_FMT_VAAPI as i32;
                (*mapped).hw_frames_ctx = ff::av_buffer_ref(self.frames);
                check(ff::av_hwframe_map(mapped, drm, ff::AV_HWFRAME_MAP_READ as i32), "GPU frame import")?;
                (*mapped).width = buf.width() as i32;
                (*mapped).height = buf.height() as i32;
                (*mapped).colorspace = ff::AVColorSpace::AVCOL_SPC_RGB;
                (*mapped).color_range = ff::AVColorRange::AVCOL_RANGE_JPEG;
                (*mapped).color_primaries = ff::AVColorPrimaries::AVCOL_PRI_BT709;
                (*mapped).color_trc = ff::AVColorTransferCharacteristic::AVCOL_TRC_BT709;
                check(ff::av_buffersrc_add_frame(self.src, mapped), "GPU colour conversion")?;
                check(ff::av_buffersink_get_frame(self.sink, out), "GPU colour conversion")
            })();
            ff::av_frame_free(&mut mapped);
            ff::av_frame_free(&mut drm);
            if r.is_err() {
                ff::av_frame_free(&mut out);
            }
            r.map(|()| out)
        }
    }
}

impl Drop for Import {
    fn drop(&mut self) {
        // SAFETY: each pointer is either null or owned by us (the filters
        // belong to the graph).
        unsafe {
            ff::avfilter_graph_free(&mut self.graph);
            ff::av_buffer_unref(&mut self.frames);
        }
    }
}

impl Drop for Encoder {
    fn drop(&mut self) {
        self.import = None;
        // SAFETY: each pointer is either null or owned by us.
        unsafe {
            if !self.pkt.is_null() {
                ff::av_packet_free(&mut self.pkt);
            }
            if !self.sw.is_null() {
                ff::av_frame_free(&mut self.sw);
            }
            if !self.sws.is_null() {
                ff::sws_freeContext(self.sws);
            }
            if !self.ctx.is_null() {
                ff::avcodec_free_context(&mut self.ctx);
            }
            if !self.hw_frames.is_null() {
                ff::av_buffer_unref(&mut self.hw_frames);
            }
            if !self.hw_device.is_null() {
                ff::av_buffer_unref(&mut self.hw_device);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What a decoder makes of a keyframe: its Y, U and V at 32, 32 and the
    /// matrix it's marked with.
    fn decode(data: &[u8]) -> ([u8; 3], ff::AVColorSpace) {
        // SAFETY: FFmpeg's documented send/receive protocol; everything is
        // checked, and freed at the end.
        unsafe {
            let mut ctx = ff::avcodec_alloc_context3(ff::avcodec_find_decoder(ff::AVCodecID::AV_CODEC_ID_H264));
            assert_eq!(ff::avcodec_open2(ctx, ptr::null(), ptr::null_mut()), 0);
            let (mut pkt, mut frame) = (ff::av_packet_alloc(), ff::av_frame_alloc());
            assert_eq!(ff::av_new_packet(pkt, data.len() as i32), 0);
            ptr::copy_nonoverlapping(data.as_ptr(), (*pkt).data, data.len());
            assert_eq!(ff::avcodec_send_packet(ctx, pkt), 0);
            ff::avcodec_send_packet(ctx, ptr::null()); // no more: out with it
            assert_eq!(ff::avcodec_receive_frame(ctx, frame), 0);
            let f = &*frame;
            let at = |plane: usize, v: usize| *f.data[plane].add(v * f.linesize[plane] as usize + v);
            let out = ([at(0, 32), at(1, 16), at(2, 16)], f.colorspace);
            ff::av_frame_free(&mut frame);
            ff::av_packet_free(&mut pkt);
            ff::avcodec_free_context(&mut ctx);
            out
        }
    }

    #[test]
    fn x264_takes_another_bitrate_as_it_runs() {
        let (w, h) = (640, 480);
        let mut e = Encoder::new(Kind::X264, false, (w, h), (w, h), 60, 8000, "").unwrap();
        // Noise: it takes all it may.
        let mut seed = 1u32;
        let mut second = |e: &mut Encoder, from: i64| {
            let mut bytes = 0;
            for n in from..from + 60 {
                let px: Vec<u8> = (0..w * h * 4).map(|_| { seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223); (seed >> 24) as u8 }).collect();
                let (data, key) = e.encode(&px, w, h, w as usize * 4, n * 16, n == 0).unwrap();
                assert_eq!(key, n == 0, "no keyframe but the first");
                bytes += data.len();
            }
            bytes
        };
        second(&mut e, 0);
        let before = second(&mut e, 60);
        e.change_kbps(2000);
        second(&mut e, 120); // it settles
        let after = second(&mut e, 180);
        assert!(after * 2 < before, "{before} bytes a second, then {after}");
    }

    #[test]
    fn colours_are_marked_as_what_they_are() {
        const ORANGE: [u8; 4] = [230, 110, 30, 255];
        let mut e = Encoder::new(Kind::X264, false, (128, 128), (128, 128), 60, 4000, "").unwrap();
        let (data, key) = e.encode(&ORANGE.repeat(128 * 128), 128, 128, 128 * 4, 0, true).unwrap();
        assert!(key);
        let (yuv, matrix) = decode(&data);
        assert_eq!(matrix, ff::AVColorSpace::AVCOL_SPC_SMPTE170M);
        // Limited range: Y from 16 to 235, U and V from 16 to 240.
        let [r, g, b] = [230.0, 110.0, 30.0f64];
        let y = 0.299 * r + 0.587 * g + 0.114 * b;
        let want = [16.0 + y * 219.0 / 255.0, 128.0 + (b - y) / 1.772 * 224.0 / 255.0, 128.0 + (r - y) / 1.402 * 224.0 / 255.0];
        assert!(yuv.iter().zip(want).all(|(got, want)| (*got as f64 - want).abs() <= 2.0), "{yuv:?}, not {want:?}");
    }
}
