//! Video encoded by the GPU through VAAPI (AMD, Intel), from pixels in memory
//! or from frames that are already on the GPU, without a copy.

// (As in video.rs.)
#![allow(clippy::unnecessary_cast)]

use std::ffi::CString;
use std::os::fd::AsRawFd;
use std::ptr;

use ffmpeg_sys_next as ff;
use smithay::backend::allocator::Buffer;
use smithay::backend::allocator::dmabuf::Dmabuf;

use super::video::{About, Backend, MATRIX_FILTER, Options, Setup, check};

pub const ABOUT: About = About {
    h264: c"h264_vaapi",
    hevc: Some(c"hevc_vaapi"),
    hardware: true,
    takes_gpu_frames: true,
    changes_kbps: false,
    pixels: ff::AVPixelFormat::AV_PIX_FMT_NV12,
    set_up,
};

struct Vaapi {
    device: *mut ff::AVBufferRef,
    frames: *mut ff::AVBufferRef,
    /// For frames already on the GPU (opened with the first one).
    import: Option<Import>,
}

fn set_up(s: &Setup, c: &mut ff::AVCodecContext, opts: &mut Options) -> Result<Box<dyn Backend>, String> {
    let mut v = Vaapi { device: ptr::null_mut(), frames: ptr::null_mut(), import: None };
    let dev = CString::new(s.render_node).map_err(|e| e.to_string())?;
    // SAFETY: standard FFmpeg setup; every allocation is checked and freed in
    // Drop (also on the error paths, since `v` owns them).
    unsafe {
        check(
            ff::av_hwdevice_ctx_create(&mut v.device, ff::AVHWDeviceType::AV_HWDEVICE_TYPE_VAAPI, dev.as_ptr(), ptr::null_mut(), 0),
            "VAAPI device",
        )?;
        v.frames = ff::av_hwframe_ctx_alloc(v.device);
        if v.frames.is_null() {
            return Err("VAAPI frames".into());
        }
        let fc = &mut *((*v.frames).data as *mut ff::AVHWFramesContext);
        fc.format = ff::AVPixelFormat::AV_PIX_FMT_VAAPI;
        fc.sw_format = ABOUT.pixels;
        fc.width = s.size.0 as i32;
        fc.height = s.size.1 as i32;
        fc.initial_pool_size = 4;
        check(ff::av_hwframe_ctx_init(v.frames), "VAAPI frames")?;
        c.pix_fmt = ff::AVPixelFormat::AV_PIX_FMT_VAAPI;
        c.hw_frames_ctx = ff::av_buffer_ref(v.frames);
    }
    opts.set(c"rc_mode", "VBR");
    opts.set(c"async_depth", "1");
    // HEVC's Main: 8 bits, what every HEVC decoder takes.
    opts.set(c"profile", if s.hevc { "main" } else { "high" });
    Ok(Box::new(v))
}

impl Backend for Vaapi {
    unsafe fn frame(&mut self, pixels: *mut ff::AVFrame) -> Result<*mut ff::AVFrame, String> {
        // SAFETY: `pixels` is valid (the caller's promise); the new frame is
        // freed if it isn't returned.
        unsafe {
            let mut hw = ff::av_frame_alloc();
            let r = check(ff::av_hwframe_get_buffer(self.frames, hw, 0), "VAAPI surface")
                .and_then(|()| check(ff::av_hwframe_transfer_data(hw, pixels, 0), "VAAPI upload"));
            if r.is_err() {
                ff::av_frame_free(&mut hw);
            }
            r.map(|()| hw)
        }
    }

    fn gpu_frame(&mut self, buf: &Dmabuf, size: (u32, u32)) -> Result<*mut ff::AVFrame, String> {
        if self.import.is_none() {
            self.import = Some(Import::new(self.device, (buf.width(), buf.height()), size)?);
        }
        self.import.as_ref().unwrap().convert(buf)
    }
}

impl Drop for Vaapi {
    fn drop(&mut self) {
        self.import = None;
        // SAFETY: each pointer is either null or owned by us.
        unsafe {
            ff::av_buffer_unref(&mut self.frames);
            ff::av_buffer_unref(&mut self.device);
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
