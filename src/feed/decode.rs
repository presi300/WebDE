//! Decoding a browser's video with FFmpeg, on the CPU: meetings' pictures are
//! small, and the memory is read by other apps. Whatever size it comes in (a
//! phone held upright, a 4:3 camera), it's fitted into the feed's, with black
//! around it: apps don't expect a camera or a screen to change its size.

// FFmpeg's constants have integer types that differ between its versions.
#![allow(clippy::unnecessary_cast)]

use std::ptr;

use ffmpeg_sys_next as ff;

use super::Format;
use super::node::black;

/// Codecs as the page names them.
pub const H264: u8 = 0;
pub const VP8: u8 = 1;

/// The biggest picture decoded: 4K.
const MAX_PIXELS: i64 = 3840 * 2160;

pub struct Decoder {
    pub codec: u8,
    ctx: *mut ff::AVCodecContext,
    sws: *mut ff::SwsContext,
    /// What `sws` is for: size, pixel format, range, colours.
    from: (i32, i32, i32, bool, i32),
    packet: *mut ff::AVPacket,
    frame: *mut ff::AVFrame,
    /// The converted picture, before it's placed in the feed's.
    converted: *mut ff::AVFrame,
    format: Format,
    size: (u32, u32),
}

fn check(e: i32, what: &str) -> Result<(), String> {
    if e < 0 { Err(format!("{what}: FFmpeg error {e}")) } else { Ok(()) }
}

impl Decoder {
    pub fn new(codec: u8, format: Format, size: (u32, u32)) -> Result<Decoder, String> {
        let id = match codec {
            H264 => ff::AVCodecID::AV_CODEC_ID_H264,
            VP8 => ff::AVCodecID::AV_CODEC_ID_VP8,
            n => return Err(format!("unknown codec {n}")),
        };
        // SAFETY: each pointer is checked before it's used; Drop frees them.
        unsafe {
            let av = ff::avcodec_find_decoder(id);
            if av.is_null() {
                return Err("this FFmpeg can't decode it".into());
            }
            let d = Decoder {
                codec,
                ctx: ff::avcodec_alloc_context3(av),
                sws: ptr::null_mut(),
                from: (0, 0, 0, false, 0),
                packet: ff::av_packet_alloc(),
                frame: ff::av_frame_alloc(),
                converted: ff::av_frame_alloc(),
                format,
                size,
            };
            if d.ctx.is_null() || d.packet.is_null() || d.frame.is_null() || d.converted.is_null() {
                return Err("out of memory".into());
            }
            // One thread: more would each hold a picture back.
            (*d.ctx).thread_count = 1;
            (*d.ctx).flags |= ff::AV_CODEC_FLAG_LOW_DELAY as i32;
            (*d.ctx).max_pixels = MAX_PIXELS;
            check(ff::avcodec_open2(d.ctx, av, ptr::null_mut()), "opening the decoder")?;
            Ok(d)
        }
    }

    /// The picture in the feed's format and size, if this completes one.
    pub fn decode(&mut self, data: &[u8]) -> Result<Option<Vec<u8>>, String> {
        // SAFETY: the pointers are valid while self is; the packet's data is
        // copied (av_new_packet adds the padding decoders read into).
        unsafe {
            check(ff::av_new_packet(self.packet, data.len() as i32), "a packet")?;
            ptr::copy_nonoverlapping(data.as_ptr(), (*self.packet).data, data.len());
            let sent = ff::avcodec_send_packet(self.ctx, self.packet);
            ff::av_packet_unref(self.packet);
            check(sent, "decoding")?;
            let mut picture = None;
            loop {
                let r = ff::avcodec_receive_frame(self.ctx, self.frame);
                if r == ff::AVERROR(ff::EAGAIN) {
                    return Ok(picture);
                }
                check(r, "decoding")?;
                let fitted = self.fit();
                ff::av_frame_unref(self.frame);
                picture = Some(fitted?);
            }
        }
    }

    /// SAFETY: `frame` holds a decoded picture.
    unsafe fn fit(&mut self) -> Result<Vec<u8>, String> {
        unsafe {
            let f = &*self.frame;
            let (w, h) = (self.size.0 as i32, self.size.1 as i32);
            let (x, y, fw, fh) = fitted((f.width, f.height), (w, h));
            let full = f.color_range == ff::AVColorRange::AVCOL_RANGE_JPEG;
            let colours = if f.colorspace == ff::AVColorSpace::AVCOL_SPC_BT709 { ff::SWS_CS_ITU709 } else { ff::SWS_CS_DEFAULT } as i32;
            let from = (f.width, f.height, f.format, full, colours);
            let to = match self.format {
                Format::I420 => ff::AVPixelFormat::AV_PIX_FMT_YUV420P,
                Format::Bgrx => ff::AVPixelFormat::AV_PIX_FMT_BGR0,
            };
            if self.sws.is_null() || self.from != from {
                ff::sws_freeContext(self.sws);
                let format = std::mem::transmute::<i32, ff::AVPixelFormat>(f.format);
                self.sws = ff::sws_getContext(
                    f.width, f.height, format, fw, fh, to,
                    ff::SwsFlags::SWS_BILINEAR as i32, ptr::null_mut(), ptr::null_mut(), ptr::null(),
                );
                if self.sws.is_null() {
                    return Err(format!("can't convert pixel format {}", f.format));
                }
                // (Pixels are full range, a camera's video isn't.)
                let (coeffs, pixels) = (ff::sws_getCoefficients(colours), self.format == Format::Bgrx);
                ff::sws_setColorspaceDetails(self.sws, coeffs, full as i32, coeffs, pixels as i32, 0, 1 << 16, 1 << 16);
                // FFmpeg writes whole blocks of pixels, past the end of a row
                // whose width isn't a multiple of them: into a frame of its
                // own, which has room for that, never into ours.
                let c = &mut *self.converted;
                ff::av_frame_unref(c);
                (c.width, c.height, c.format) = (fw, fh, to as i32);
                if let Err(e) = check(ff::av_frame_get_buffer(c, 0), "a converted picture") {
                    ff::sws_freeContext(self.sws);
                    self.sws = ptr::null_mut();
                    return Err(e);
                }
                self.from = from;
            }
            let c = &*self.converted;
            check(ff::sws_scale(self.sws, f.data.as_ptr().cast(), f.linesize.as_ptr(), 0, f.height, c.data.as_ptr(), c.linesize.as_ptr()), "scaling")?;
            let mut out = black(self.format, self.size);
            let (w, h, x, y, fw, fh) = (w as usize, h as usize, x as usize, y as usize, fw as usize, fh as usize);
            // Each plane: where it starts in `out`, its row there, and the
            // picture's place and size in it (bytes, rows).
            let planes: &[(usize, usize, usize, usize, usize, usize)] = match self.format {
                Format::I420 => &[
                    (0, w, x, y, fw, fh),
                    (w * h, w / 2, x / 2, y / 2, fw / 2, fh / 2),
                    (w * h * 5 / 4, w / 2, x / 2, y / 2, fw / 2, fh / 2),
                ],
                Format::Bgrx => &[(0, w * 4, x * 4, y, fw * 4, fh)],
            };
            for (n, &(start, stride, x, y, bytes, rows)) in planes.iter().enumerate() {
                for row in 0..rows {
                    let from = std::slice::from_raw_parts(c.data[n].add(row * c.linesize[n] as usize), bytes);
                    let at = start + (y + row) * stride + x;
                    out[at..at + bytes].copy_from_slice(from);
                }
            }
            Ok(out)
        }
    }
}

impl Drop for Decoder {
    fn drop(&mut self) {
        // SAFETY: ours, and these take null.
        unsafe {
            ff::sws_freeContext(self.sws);
            ff::av_frame_free(&mut self.frame);
            ff::av_frame_free(&mut self.converted);
            ff::av_packet_free(&mut self.packet);
            ff::avcodec_free_context(&mut self.ctx);
        }
    }
}

/// Where a picture of size `from` goes in one of size `to`: as big as fits,
/// in the middle (x, y, width, height; even, for the half-size colours).
fn fitted(from: (i32, i32), to: (i32, i32)) -> (i32, i32, i32, i32) {
    let k = f64::min(to.0 as f64 / from.0 as f64, to.1 as f64 / from.1 as f64);
    let even = |v: f64, max: i32| ((v / 2.0).round() as i32 * 2).clamp(2, max);
    let (w, h) = (even(from.0 as f64 * k, to.0), even(from.1 as f64 * k, to.1));
    ((to.0 - w) / 4 * 2, (to.1 - h) / 4 * 2, w, h)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_picture_fits_in_the_middle() {
        assert_eq!(fitted((1280, 720), (1280, 720)), (0, 0, 1280, 720));
        assert_eq!(fitted((640, 360), (1280, 720)), (0, 0, 1280, 720));
        assert_eq!(fitted((640, 480), (1280, 720)), (160, 0, 960, 720));
        assert_eq!(fitted((720, 1280), (1280, 720)), (436, 0, 406, 720));
        assert_eq!(fitted((3840, 2), (1280, 720)), (0, 358, 1280, 2));
    }

    #[test]
    fn nonsense_is_refused() {
        assert!(Decoder::new(9, Format::I420, (1280, 720)).is_err());
        let mut d = Decoder::new(VP8, Format::Bgrx, (1280, 720)).unwrap();
        assert!(!matches!(d.decode(&[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]), Ok(Some(_))));
        assert!(!matches!(d.decode(&[]), Ok(Some(_))));
    }

    /// FFmpeg writes past the end of rows of some widths (1784 is one): that
    /// mustn't land in the picture's bars, nor behind it.
    #[test]
    fn converts_into_its_place_only() {
        for (format, size, from) in [
            (Format::Bgrx, (1784, 1096), (1784, 1096)),
            (Format::Bgrx, (1810, 600), (1784, 600)),
            (Format::I420, (1810, 600), (1784, 600)),
            (Format::I420, (200, 100), (90, 100)),
        ] {
            let mut d = Decoder::new(VP8, format, size).unwrap();
            // SAFETY: the frame's buffers are as big as asked for here.
            let out = unsafe {
                let f = &mut *d.frame;
                (f.width, f.height, f.format) = (from.0, from.1, ff::AVPixelFormat::AV_PIX_FMT_YUV420P as i32);
                assert!(ff::av_frame_get_buffer(f, 0) >= 0);
                for p in 0..3 {
                    let rows = f.height as usize / if p == 0 { 1 } else { 2 };
                    ptr::write_bytes(f.data[p], if p == 0 { 235 } else { 128 }, f.linesize[p] as usize * rows);
                }
                d.fit().unwrap()
            };
            let (x, y, w, h) = fitted(from, (size.0 as i32, size.1 as i32));
            let pixel = if format == Format::Bgrx { 4 } else { 1 };
            assert_eq!(out.len(), black(format, size).len());
            for (row, line) in out.chunks(size.0 as usize * pixel).take(size.1 as usize).enumerate() {
                for (col, p) in line.chunks(pixel).enumerate() {
                    let (row, col) = (row as i32, col as i32);
                    let inside = (x..x + w).contains(&col) && (y..y + h).contains(&row);
                    assert_eq!(p[0] > 200, inside, "{format:?} {from:?} in {size:?}: {col},{row} is {}", p[0]);
                }
            }
        }
    }
}
