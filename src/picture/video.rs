//! H.264 or HEVC encoding of busy windows (games, video), through FFmpeg.
//!
//! What all encoders share is here. What sets one apart is in its own file
//! (vaapi.rs, vulkan.rs, x264.rs): what it can do (`About`), its settings, and how it
//! takes a frame (`Backend`). Another one is such a file, a `Kind`, and its
//! place in `candidates`; everything else goes by what `About` says.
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
use std::ptr;

use ffmpeg_sys_next as ff;
use smithay::backend::allocator::dmabuf::Dmabuf;
use smithay::backend::allocator::Buffer;

use super::pixels::R;
use super::yuv::{self, Colour, Plane};
use super::{vaapi, vulkan, x264};
use crate::config::VideoEncoder;

/// How RGB becomes the video's YUV: BT.601, and marked so, rather than the
/// BT.709 usual at these sizes. Chromium on Linux takes what the GPU decoded for
/// BT.601 whatever it's marked as (seen with 158 on an RX 6800 XT): its colours
/// were off, next to parts that are exact. BT.601 marked as such is right there,
/// and wherever the mark is heeded.
const MATRIX: ff::AVColorSpace = ff::AVColorSpace::AVCOL_SPC_SMPTE170M;
/// The same by FFmpeg's other names for it: swscale's... (yuv.rs has it in numbers.)
const MATRIX_SWS: i32 = ff::SWS_CS_SMPTE170M as i32;
/// ...and its filters'.
pub(super) const MATRIX_FILTER: &str = "smpte170m";

/// A running encoder for one window size.
pub struct Encoder {
    ctx: *mut ff::AVCodecContext,
    /// Scales frames, and converts their colours as it does; null if their
    /// size stays (yuv.rs is faster).
    sws: *mut ff::SwsContext,
    /// CPU-side YUV frame (`About::pixels`).
    sw: *mut ff::AVFrame,
    /// It holds the last frame: the next needs only what changed since.
    filled: bool,
    backend: Option<Box<dyn Backend>>,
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

/// (Pages get them by the names the setting has.)
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Vaapi,
    Vulkan,
    X264,
}

impl Kind {
    /// All of them, in the enum's order.
    pub const ALL: [Kind; 3] = [Kind::Vaapi, Kind::Vulkan, Kind::X264];

    pub fn about(self) -> &'static About {
        match self {
            Kind::Vaapi => &vaapi::ABOUT,
            Kind::Vulkan => &vulkan::ABOUT,
            Kind::X264 => &x264::ABOUT,
        }
    }
}

/// What an encoder can do, and how to set it up.
pub struct About {
    /// FFmpeg's names for it, by codec.
    pub h264: &'static CStr,
    pub hevc: Option<&'static CStr>,
    /// It runs on the GPU: fast enough for more than x264 is asked for.
    pub hardware: bool,
    /// It takes frames straight from GPU buffers (`Backend::gpu_frame`).
    pub takes_gpu_frames: bool,
    /// It takes another bitrate as it runs. (FFmpeg gives some encoders
    /// theirs with keyframes only, always the first one.)
    pub changes_kbps: bool,
    /// What it wants pixels in memory converted to.
    pub pixels: ff::AVPixelFormat,
    /// Its part of opening: the pixel format, its options, its device.
    pub set_up: SetUp,
}

type SetUp = fn(&Setup, &mut ff::AVCodecContext, &mut Options) -> Result<Box<dyn Backend>, String>;

/// What an encoder is opened for.
pub struct Setup<'a> {
    pub hevc: bool,
    /// The video's size.
    pub size: (u32, u32),
    pub render_node: &'a str,
}

/// An open encoder's own part. The frames it returns are the caller's.
pub trait Backend {
    /// Pixels in memory (`About::pixels`) as a frame for the encoder.
    ///
    /// # Safety
    /// `pixels` is a valid frame of the video's size.
    unsafe fn frame(&mut self, pixels: *mut ff::AVFrame) -> Result<*mut ff::AVFrame, String>;

    /// A GPU buffer as a frame of the video's `size`, its colours converted
    /// on the GPU; for those that say `takes_gpu_frames`.
    fn gpu_frame(&mut self, _buf: &Dmabuf, _size: (u32, u32)) -> Result<*mut ff::AVFrame, String> {
        Err("it takes no frames from the GPU".into())
    }
}

/// `pixels` as a frame on the GPU, from those of `frames`.
///
/// # Safety
/// Both are valid, and of the same size and pixel format.
pub(super) unsafe fn upload(frames: *mut ff::AVBufferRef, pixels: *mut ff::AVFrame) -> Result<*mut ff::AVFrame, String> {
    // SAFETY: the caller's promise; the new frame is freed if it isn't returned.
    unsafe {
        let mut hw = ff::av_frame_alloc();
        let r = check(ff::av_hwframe_get_buffer(frames, hw, 0), "GPU surface").and_then(|()| check(ff::av_hwframe_transfer_data(hw, pixels, 0), "upload to the GPU"));
        if r.is_err() {
            ff::av_frame_free(&mut hw);
        }
        r.map(|()| hw)
    }
}

/// Tells the same dmabuf from another.
pub(super) fn inode(fd: i32) -> Option<u64> {
    // SAFETY: fstat fills in a plain struct.
    unsafe {
        let mut s: libc::stat = std::mem::zeroed();
        (libc::fstat(fd, &mut s) == 0).then_some(s.st_ino)
    }
}

/// Options for FFmpeg.
pub struct Options(*mut ff::AVDictionary);

impl Options {
    pub fn set(&mut self, k: &CStr, v: &str) {
        let v = CString::new(v).unwrap();
        // SAFETY: both are copied.
        unsafe { ff::av_dict_set(&mut self.0, k.as_ptr(), v.as_ptr(), 0) };
    }
}

impl Drop for Options {
    fn drop(&mut self) {
        // SAFETY: null or ours.
        unsafe { ff::av_dict_free(&mut self.0) };
    }
}

fn err_str(e: i32) -> String {
    let mut buf = [0 as std::ffi::c_char; 128];
    // SAFETY: av_strerror writes a NUL-terminated string into buf.
    unsafe {
        ff::av_strerror(e, buf.as_mut_ptr(), buf.len());
        CStr::from_ptr(buf.as_ptr()).to_string_lossy().into_owned()
    }
}

pub(super) fn check(e: i32, what: &str) -> Result<(), String> {
    if e < 0 { Err(format!("{what}: {}", err_str(e))) } else { Ok(()) }
}

/// Encoders to try for a setting, best first.
pub fn candidates(setting: VideoEncoder) -> &'static [Kind] {
    match setting {
        VideoEncoder::Auto => &[Kind::Vaapi, Kind::Vulkan, Kind::X264],
        VideoEncoder::Vaapi => &[Kind::Vaapi],
        // (A window it doesn't take still has to be encoded.)
        VideoEncoder::Vulkan => &[Kind::Vulkan, Kind::X264],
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

/// What scales RGBA frames to a video's size, in its colours. (On several
/// threads: it takes longer than the GPU's encoder does.)
///
/// # Safety
/// Whoever gets it has to free it.
unsafe fn scaler(src: (u32, u32), dst: (u32, u32), pixels: ff::AVPixelFormat) -> Result<*mut ff::SwsContext, String> {
    // SAFETY: standard FFmpeg setup, checked; it's freed if it isn't returned.
    unsafe {
        let ctx = ff::sws_alloc_context();
        if ctx.is_null() {
            return Err("swscale".into());
        }
        let threads = std::thread::available_parallelism().map_or(4, |n| n.get()).min(8) as i64;
        for (k, v) in [
            (c"srcw", src.0 as i64),
            (c"srch", src.1 as i64),
            (c"src_format", ff::AVPixelFormat::AV_PIX_FMT_RGBA as i64),
            (c"dstw", dst.0 as i64),
            (c"dsth", dst.1 as i64),
            (c"dst_format", pixels as i64),
            // SWS_FAST_BILINEAR: cheap, and smooth enough for motion.
            (c"sws_flags", 1),
            (c"threads", threads),
        ] {
            ff::av_opt_set_int(ctx as *mut std::ffi::c_void, k.as_ptr(), v, 0);
        }
        if ff::sws_init_context(ctx, ptr::null_mut(), ptr::null_mut()) < 0 {
            ff::sws_freeContext(ctx);
            return Err("swscale".into());
        }
        // Full-range RGB in, limited-range YUV out.
        let coeffs = ff::sws_getCoefficients(MATRIX_SWS);
        ff::sws_setColorspaceDetails(ctx, coeffs, 1, coeffs, 0, 0, 1 << 16, 1 << 16);
        Ok(ctx)
    }
}

impl Encoder {
    /// `render_node`: for those on the GPU. Sizes are rounded up to even.
    /// `src`: the frames' size; `size`: the video's (smaller when scaling
    /// down). `hevc`: HEVC rather than H.264, for those that can.
    pub fn new(kind: Kind, hevc: bool, src: (u32, u32), size: (u32, u32), fps: u32, kbps: u32, render_node: &str) -> Result<Encoder, String> {
        let (width, height) = ((size.0 + 1) & !1, (size.1 + 1) & !1);
        let (src_w, src_h) = ((src.0 + 1) & !1, (src.1 + 1) & !1);
        let mut e = Encoder {
            ctx: ptr::null_mut(),
            sws: ptr::null_mut(),
            sw: ptr::null_mut(),
            filled: false,
            backend: None,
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
            let about = kind.about();
            let name = if hevc { about.hevc.ok_or("it can't encode HEVC")? } else { about.h264 };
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

            let mut opts = Options(ptr::null_mut());
            e.backend = Some((about.set_up)(&Setup { hevc, size: (width, height), render_node }, c, &mut opts)?);
            let r = ff::avcodec_open2(e.ctx, codec, &mut opts.0);
            check(r, "open encoder")?;

            e.sw = ff::av_frame_alloc();
            (*e.sw).format = about.pixels as i32;
            (*e.sw).width = width as i32;
            (*e.sw).height = height as i32;
            check(ff::av_frame_get_buffer(e.sw, 0), "frame buffer")?;
            if (src_w, src_h) != (width, height) {
                e.sws = scaler((src_w, src_h), (width, height), about.pixels)?;
            }
            e.pkt = ff::av_packet_alloc();
        }
        Ok(e)
    }

    /// Another bitrate from the next frame on, if it `changes_kbps`.
    pub fn change_kbps(&mut self, kbps: u32) {
        self.kbps = kbps;
        // SAFETY: the context is open, and only used from this thread.
        set_kbps(unsafe { &mut *self.ctx }, kbps);
    }

    /// Encode one frame of the encoder's source size (extra rows and columns
    /// are ignored, missing ones repeated). `changed`: it differs from the
    /// last only in these parts. Returns the access unit and whether it's a
    /// keyframe.
    pub fn encode(&mut self, frame: &yuv::Frame, changed: Option<&[R]>, time_ms: i64, key: bool) -> Result<(Vec<u8>, bool), String> {
        let &yuv::Frame { rgba, w, h, stride, .. } = frame;
        if w == 0 || h == 0 || rgba.len() < stride * (h - 1) + w * 4 {
            return Err("not a whole frame".into());
        }
        // Window sizes can be odd; the encoder's is even.
        let (src_w, src_h) = (self.src_w as usize, self.src_h as usize);
        let fits = (w.next_multiple_of(2), h.next_multiple_of(2)) == (src_w, src_h);
        // SAFETY: the frame is ours, and allocated.
        check(unsafe { ff::av_frame_make_writable(self.sw) }, "frame writable")?;
        if self.sws.is_null() && fits {
            let whole = [R::new(0, 0, w as i32, h as i32)];
            let parts = changed.filter(|_| self.filled).unwrap_or(&whole);
            self.convert(frame, parts);
        } else if (w, h) == (src_w, src_h) {
            self.scale(frame)?;
        } else {
            // Pad by repeating the last row and column.
            let mut p = vec![0u8; src_w * 4 * src_h];
            for (y, out) in p.chunks_exact_mut(src_w * 4).enumerate() {
                let y = y.min(h - 1);
                let y = if frame.flipped { h - 1 - y } else { y };
                let n = w.min(src_w);
                out[..n * 4].copy_from_slice(&rgba[y * stride..][..n * 4]);
                for x in n..src_w {
                    out.copy_within((n - 1) * 4..n * 4, x * 4);
                }
            }
            let padded = yuv::Frame { rgba: &p, w: src_w, h: src_h, stride: src_w * 4, flipped: false };
            if self.sws.is_null() {
                self.convert(&padded, &[R::new(0, 0, src_w as i32, src_h as i32)]);
            } else {
                self.scale(&padded)?;
            }
        }
        // (Only what was converted here can be built on.)
        self.filled = self.sws.is_null() && fits;
        // Keep timestamps increasing even if the clock doesn't.
        self.pts = time_ms.max(self.pts + 1);
        // SAFETY: a valid frame of the video's size; the one it returns is ours.
        unsafe {
            let frame = self.backend.as_mut().unwrap().frame(self.sw)?;
            self.send(frame, key)
        }
    }

    /// Convert `parts` of a frame of the video's size (or a pixel less) into `sw`.
    fn convert(&mut self, frame: &yuv::Frame, parts: &[R]) {
        // SAFETY: FFmpeg allocated each plane with its rows `linesize` apart,
        // as many as the video has (half that for the colours); it's writable.
        let mut to = unsafe {
            let (sw, rows) = (&*self.sw, self.height as usize);
            let plane = |n: usize, rows: usize| {
                let stride = sw.linesize[n] as usize;
                Plane { px: std::slice::from_raw_parts_mut(sw.data[n], stride * rows), stride }
            };
            let uv = match self.kind.about().pixels {
                ff::AVPixelFormat::AV_PIX_FMT_NV12 => Colour::Together(plane(1, rows / 2)),
                _ => Colour::Apart(plane(1, rows / 2), plane(2, rows / 2)),
            };
            yuv::Video { y: plane(0, rows), uv }
        };
        parts.iter().for_each(|r| yuv::convert(frame, *r, &mut to));
    }

    /// Scale a frame of the source's size into `sw`.
    fn scale(&mut self, frame: &yuv::Frame) -> Result<(), String> {
        // SAFETY: the frame is of the size the scaler was made for (the
        // caller's checks); FFmpeg only reads from it.
        unsafe {
            // sws_scale_frame is the API that uses the context's threads.
            let mut input = ff::av_frame_alloc();
            (*input).format = ff::AVPixelFormat::AV_PIX_FMT_RGBA as i32;
            (*input).width = self.src_w as i32;
            (*input).height = self.src_h as i32;
            // (Upside down: from the last row back.)
            let first = if frame.flipped { frame.stride * (frame.h - 1) } else { 0 };
            (*input).data[0] = frame.rgba.as_ptr().add(first) as *mut u8;
            (*input).linesize[0] = if frame.flipped { -(frame.stride as i32) } else { frame.stride as i32 };
            let r = ff::sws_scale_frame(self.sws, self.sw, input);
            ff::av_frame_free(&mut input);
            check(r, "colour conversion")
        }
    }

    /// Encode a frame from a GPU buffer of the encoder's source size: its
    /// colours are converted (and it's scaled) on the GPU. It can be reused
    /// once this returns.
    pub fn encode_dmabuf(&mut self, buf: &Dmabuf, time_ms: i64, key: bool) -> Result<(Vec<u8>, bool), String> {
        if (buf.width(), buf.height()) != (self.src_w, self.src_h) {
            return Err("not a frame for this encoder".into());
        }
        let frame = self.backend.as_mut().unwrap().gpu_frame(buf, (self.width, self.height))?;
        self.pts = time_ms.max(self.pts + 1);
        // SAFETY: the frame is valid, and ours.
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

impl Drop for Encoder {
    fn drop(&mut self) {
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
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What a decoder makes of a keyframe: its Y, U and V at 32, 32 and the
    /// matrix it's marked with.
    fn decode(hevc: bool, data: &[u8]) -> ([u8; 3], ff::AVColorSpace) {
        // SAFETY: FFmpeg's documented send/receive protocol; everything is
        // checked, and freed at the end.
        unsafe {
            let mut ctx = ff::avcodec_alloc_context3(ff::avcodec_find_decoder(if hevc { ff::AVCodecID::AV_CODEC_ID_HEVC } else { ff::AVCodecID::AV_CODEC_ID_H264 }));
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
    fn encoders_are_listed_once_in_order() {
        for (n, k) in Kind::ALL.into_iter().enumerate() {
            assert_eq!(k as usize, n, "{k:?}");
        }
        for choice in [VideoEncoder::Auto, VideoEncoder::Vaapi, VideoEncoder::Vulkan, VideoEncoder::X264] {
            assert!(!candidates(choice).is_empty(), "{choice:?}");
        }
        assert!(candidates(VideoEncoder::Off).is_empty());
        assert!(!candidates(VideoEncoder::Auto).last().unwrap().about().hardware, "software is the last resort");
    }

    #[test]
    fn a_frame_can_come_lowest_row_first() {
        let (w, h) = (128, 128);
        let row = |y: u32| [y as u8 * 2, 90, 200 - y as u8, 255].repeat(w as usize);
        let encoded = |flipped: bool| {
            let mut e = Encoder::new(Kind::X264, false, (w, h), (w, h), 60, 4000, "").unwrap();
            let px: Vec<u8> = (0..h).flat_map(|y| row(if flipped { h - 1 - y } else { y })).collect();
            e.encode(&yuv::Frame { flipped, ..yuv::Frame::new(&px, w, h) }, None, 0, true).unwrap().0
        };
        assert!(encoded(false) == encoded(true));
    }

    #[test]
    fn a_frame_can_come_as_what_changed() {
        // (An odd size, and one that's scaled down: that takes all of it.)
        for (w, h, video) in [(321u32, 241u32, (321u32, 241u32)), (320, 240, (160, 120))] {
            let encoded = |parts: bool| {
                let mut e = Encoder::new(Kind::X264, false, (w, h), video, 60, 4000, "").unwrap();
                let mut px = [40, 90, 200, 255].repeat((w * h) as usize);
                let mut out = Vec::new();
                for n in 0..8i32 {
                    let spot = R::new(n * 37 + 5, n * 29 + 3, 31, 27);
                    for y in spot.y..spot.y + spot.h {
                        px[((y as u32 * w + spot.x as u32) * 4) as usize..][..spot.w as usize * 4].fill(255 - n as u8 * 20);
                    }
                    // (The first needs all of it, whatever is said.)
                    out.push(e.encode(&yuv::Frame::new(&px, w, h), parts.then_some(&[spot]), n as i64 * 16, n == 0).unwrap().0);
                }
                out
            };
            assert!(encoded(true) == encoded(false), "{w}x{h}");
        }
    }

    #[test]
    fn x264_makes_no_hevc() {
        assert!(Encoder::new(Kind::X264, true, (128, 128), (128, 128), 60, 4000, "").is_err());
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
                let (data, key) = e.encode(&yuv::Frame::new(&px, w, h), None, n * 16, n == 0).unwrap();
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

    /// Every encoder that works on this machine (x264 does on all).
    #[test]
    fn colours_are_marked_as_what_they_are() {
        const ORANGE: [u8; 4] = [230, 110, 30, 255];
        let (w, h) = (320, 240);
        for (kind, hevc) in Kind::ALL.into_iter().flat_map(|k| [(k, false), (k, true)]) {
            let mut e = match Encoder::new(kind, hevc, (w, h), (w, h), 60, 4000, "/dev/dri/renderD128") {
                Ok(e) => e,
                Err(e) if kind != Kind::X264 || hevc => {
                    println!("{kind:?}, HEVC {hevc}: not here ({e})");
                    continue;
                }
                Err(e) => panic!("{e}"),
            };
            // The second keyframe is one that's asked for, and decodes by itself.
            for (n, wanted) in [true, false, true].into_iter().enumerate() {
                let (data, key) = e.encode(&yuv::Frame::new(&ORANGE.repeat((w * h) as usize), w, h), None, n as i64 * 16, wanted).unwrap();
                assert_eq!(key, wanted, "{kind:?}, HEVC {hevc}: frame {n}");
                if !key {
                    continue;
                }
                let (yuv, matrix) = decode(hevc, &data);
                assert_eq!(matrix, ff::AVColorSpace::AVCOL_SPC_SMPTE170M, "{kind:?}, HEVC {hevc}");
                // Limited range: Y from 16 to 235, U and V from 16 to 240.
                let [r, g, b] = [230.0, 110.0, 30.0f64];
                let y = 0.299 * r + 0.587 * g + 0.114 * b;
                let want = [16.0 + y * 219.0 / 255.0, 128.0 + (b - y) / 1.772 * 224.0 / 255.0, 128.0 + (r - y) / 1.402 * 224.0 / 255.0];
                assert!(yuv.iter().zip(want).all(|(got, want)| (*got as f64 - want).abs() <= 2.0), "{kind:?}, HEVC {hevc}: {yuv:?}, not {want:?}");
            }
        }
    }
}
