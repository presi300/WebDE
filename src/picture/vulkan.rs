//! Video encoded by the GPU through Vulkan Video: the same on every GPU whose
//! driver has it, so also on NVIDIA's (untested there), which has no VAAPI
//! encoding. From pixels in memory, or frames on the GPU (vulkan_frames.rs).

// (As in video.rs.)
#![allow(clippy::unnecessary_cast)]

use std::cell::RefCell;
use std::ffi::CString;
use std::ptr;

use ffmpeg_sys_next as ff;
use smithay::backend::allocator::dmabuf::Dmabuf;

use super::video::{About, Backend, Options, Setup, check};
use super::vulkan_frames::Converter;

pub const ABOUT: About = About {
    h264: c"h264_vulkan",
    hevc: Some(c"hevc_vulkan"),
    hardware: true,
    takes_gpu_frames: true,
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
    /// For frames already on the GPU (opened with the first one).
    converter: Option<Converter>,
}

/// A GPU opened for Vulkan, by its render node.
struct Device {
    node: String,
    device: *mut ff::AVBufferRef,
}

thread_local! {
    /// The one this thread's last encoder used. Opening it is most of what an
    /// encoder takes to open (36 of 38 ms on an RX 6800 XT), and each new bitrate
    /// needs a new encoder. Not shared between threads: its queues aren't locked.
    static DEVICE: RefCell<Option<Device>> = const { RefCell::new(None) };
}

impl Device {
    /// The GPU of the render node, by way of it: Vulkan's own first choice may
    /// be another one, or a driver that does it all on the CPU.
    fn open(node: &str) -> Result<Device, String> {
        let path = CString::new(node).map_err(|e| e.to_string())?;
        let (mut drm, mut device) = (ptr::null_mut(), ptr::null_mut());
        // SAFETY: standard FFmpeg setup, checked; Vulkan's device keeps what it
        // needs of the other.
        unsafe {
            check(ff::av_hwdevice_ctx_create(&mut drm, ff::AVHWDeviceType::AV_HWDEVICE_TYPE_DRM, path.as_ptr(), ptr::null_mut(), 0), "render node")?;
            let r = ff::av_hwdevice_ctx_create_derived(&mut device, ff::AVHWDeviceType::AV_HWDEVICE_TYPE_VULKAN, drm, 0);
            ff::av_buffer_unref(&mut drm);
            check(r, "Vulkan device")?;
        }
        Ok(Device { node: node.into(), device })
    }

    /// This thread's, opened if need be: a reference of the caller's own.
    fn get(node: &str) -> Result<*mut ff::AVBufferRef, String> {
        DEVICE.with_borrow_mut(|kept| {
            if kept.as_ref().is_none_or(|d| d.node != node) {
                *kept = Some(Device::open(node)?);
            }
            // SAFETY: it's valid as long as it's kept.
            let device = unsafe { ff::av_buffer_ref(kept.as_ref().unwrap().device) };
            if device.is_null() { Err("out of memory".into()) } else { Ok(device) }
        })
    }
}

impl Drop for Device {
    fn drop(&mut self) {
        // SAFETY: ours; encoders have references of their own.
        unsafe { ff::av_buffer_unref(&mut self.device) };
    }
}

/// Something failed: this thread's next encoder opens the GPU anew, as the
/// device may be lost.
pub fn forget_device() {
    DEVICE.take();
}

fn set_up(s: &Setup, c: &mut ff::AVCodecContext, opts: &mut Options) -> Result<Box<dyn Backend>, String> {
    let mut v = Vulkan { device: ptr::null_mut(), frames: ptr::null_mut(), converter: None };
    v.device = Device::get(s.render_node)?;
    // SAFETY: standard FFmpeg setup; every allocation is checked and freed in
    // Drop (also on the error paths, since `v` owns them).
    unsafe {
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

    fn gpu_frame(&mut self, buf: &Dmabuf, size: (u32, u32)) -> Result<*mut ff::AVFrame, String> {
        // SAFETY: the device is this thread's alone and outlives the converter;
        // the frame is freed if it isn't returned.
        unsafe {
            if self.converter.is_none() {
                self.converter = Some(Converter::new(self.device, size)?);
            }
            let mut hw = ff::av_frame_alloc();
            let r = check(ff::av_hwframe_get_buffer(self.frames, hw, 0), "GPU surface").and_then(|()| self.converter.as_ref().unwrap().convert(buf, hw));
            if r.is_err() {
                ff::av_frame_free(&mut hw);
            }
            r.map(|()| hw)
        }
    }
}

impl Drop for Vulkan {
    fn drop(&mut self) {
        self.converter = None;
        // SAFETY: each pointer is either null or owned by us.
        unsafe {
            ff::av_buffer_unref(&mut self.frames);
            ff::av_buffer_unref(&mut self.device);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::video::{Encoder, Kind};
    use super::*;

    fn kept() -> Option<*mut u8> {
        // SAFETY: valid while it's kept.
        DEVICE.with_borrow(|d| d.as_ref().map(|d| unsafe { (*d.device).data }))
    }

    /// (Skipped where Vulkan has no video encoder.)
    #[test]
    fn the_gpu_stays_open_between_encoders() {
        let encode = |(w, h): (u32, u32)| {
            let mut e = Encoder::new(Kind::Vulkan, false, (w, h), (w, h), 60, 4000, "/dev/dri/renderD128")?;
            e.encode(&crate::picture::yuv::Frame::new(&vec![90; (w * h * 4) as usize], w, h), None, 0, true)
        };
        if let Err(e) = encode((320, 240)) {
            println!("not here ({e})");
            return;
        }
        let first = kept();
        assert!(first.is_some());
        let (data, key) = encode((640, 480)).unwrap();
        assert!(key && !data.is_empty());
        assert_eq!(kept(), first);
        forget_device();
        assert_eq!(kept(), None);
        assert!(encode((320, 240)).is_ok(), "it's opened again");
    }
}
