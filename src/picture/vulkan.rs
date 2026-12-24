//! Video encoded by the GPU through Vulkan Video: the same on every GPU whose
//! driver has it, so also on NVIDIA's (untested there), which has no VAAPI
//! encoding. For now it takes pixels in memory only.

// (As in video.rs.)
#![allow(clippy::unnecessary_cast)]

use std::ffi::CString;
use std::ptr;

use ffmpeg_sys_next as ff;

use super::video::{About, Backend, Options, Setup, check};

pub const ABOUT: About = About {
    h264: c"h264_vulkan",
    hevc: Some(c"hevc_vulkan"),
    hardware: true,
    takes_gpu_frames: false,
    changes_kbps: false,
    pixels: ff::AVPixelFormat::AV_PIX_FMT_NV12,
    set_up,
};

/// Frames from one keyframe to the next that nobody asked for. FFmpeg numbers
/// frames in as many bits as this takes, and HEVC has 16 at most: any more and
/// it doesn't open. (18 minutes at 60 frames a second.)
const KEY_EVERY: i32 = u16::MAX as i32;

struct Vulkan {
    device: *mut ff::AVBufferRef,
    frames: *mut ff::AVBufferRef,
}

fn set_up(s: &Setup, c: &mut ff::AVCodecContext, opts: &mut Options) -> Result<Box<dyn Backend>, String> {
    let mut v = Vulkan { device: ptr::null_mut(), frames: ptr::null_mut() };
    let node = CString::new(s.render_node).map_err(|e| e.to_string())?;
    // SAFETY: standard FFmpeg setup; every allocation is checked and freed in
    // Drop (also on the error paths, since `v` owns them).
    unsafe {
        // The GPU of the render node, by way of it: Vulkan's own first choice
        // may be another one, or a driver that does it all on the CPU.
        let mut drm = ptr::null_mut();
        check(ff::av_hwdevice_ctx_create(&mut drm, ff::AVHWDeviceType::AV_HWDEVICE_TYPE_DRM, node.as_ptr(), ptr::null_mut(), 0), "render node")?;
        let r = ff::av_hwdevice_ctx_create_derived(&mut v.device, ff::AVHWDeviceType::AV_HWDEVICE_TYPE_VULKAN, drm, 0);
        ff::av_buffer_unref(&mut drm);
        check(r, "Vulkan device")?;
        v.frames = ff::av_hwframe_ctx_alloc(v.device);
        if v.frames.is_null() {
            return Err("Vulkan frames".into());
        }
        let fc = &mut *((*v.frames).data as *mut ff::AVHWFramesContext);
        fc.format = ff::AVPixelFormat::AV_PIX_FMT_VULKAN;
        fc.sw_format = ABOUT.pixels;
        fc.width = s.size.0 as i32;
        fc.height = s.size.1 as i32;
        check(ff::av_hwframe_ctx_init(v.frames), "Vulkan frames")?;
        c.pix_fmt = ff::AVPixelFormat::AV_PIX_FMT_VULKAN;
        c.hw_frames_ctx = ff::av_buffer_ref(v.frames);
    }
    c.gop_size = KEY_EVERY;
    // (The way of keeping to the bitrate is left to FFmpeg: variable where
    // the driver has it, else constant.)
    opts.set(c"async_depth", "1");
    opts.set(c"tune", "ull");
    opts.set(c"usage", "stream");
    opts.set(c"profile", if s.hevc { "main" } else { "high" });
    Ok(Box::new(v))
}

impl Backend for Vulkan {
    unsafe fn frame(&mut self, pixels: *mut ff::AVFrame) -> Result<*mut ff::AVFrame, String> {
        // SAFETY: the caller's promise.
        unsafe { super::video::upload(self.frames, pixels) }
    }
}

impl Drop for Vulkan {
    fn drop(&mut self) {
        // SAFETY: each pointer is either null or owned by us.
        unsafe {
            ff::av_buffer_unref(&mut self.frames);
            ff::av_buffer_unref(&mut self.device);
        }
    }
}
