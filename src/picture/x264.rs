//! Video encoded by the CPU with x264: H.264 only, as software is too slow
//! for HEVC.

use ffmpeg_sys_next as ff;

use super::video::{About, Backend, Options, Setup};

pub const ABOUT: About = About {
    h264: c"libx264",
    hevc: None,
    hardware: false,
    takes_gpu_frames: false,
    changes_kbps: true,
    pixels: ff::AVPixelFormat::AV_PIX_FMT_YUV420P,
    set_up,
};

struct X264;

fn set_up(_: &Setup, c: &mut ff::AVCodecContext, opts: &mut Options) -> Result<Box<dyn Backend>, String> {
    c.pix_fmt = ABOUT.pixels;
    c.thread_count = 0;
    opts.set(c"preset", "superfast");
    opts.set(c"tune", "zerolatency");
    opts.set(c"profile", "high");
    // In-band SPS/PPS on every keyframe; no periodic ones.
    opts.set(c"x264-params", "repeat-headers=1:keyint=infinite:scenecut=0");
    opts.set(c"forced-idr", "1");
    Ok(Box::new(X264))
}

impl Backend for X264 {
    unsafe fn frame(&mut self, pixels: *mut ff::AVFrame) -> Result<*mut ff::AVFrame, String> {
        // SAFETY: `pixels` is valid (the caller's promise).
        Ok(unsafe { ff::av_frame_clone(pixels) })
    }
}
