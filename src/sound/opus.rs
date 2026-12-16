//! Opus encoding of the session's sound, through FFmpeg's libopus encoder:
//! 48 kHz stereo, one packet per 10 ms chunk, which the browser decodes
//! with WebCodecs.

// FFmpeg's constants come from generated bindings, whose integer types
// differ between FFmpeg versions: the casts are needed with some.
#![allow(clippy::unnecessary_cast)]

use std::ffi::{CStr, CString};
use std::ptr;

use ffmpeg_sys_next as ff;

/// Samples per channel in a chunk: 10 ms at 48 kHz.
pub const FRAME: usize = crate::sound::audio::RATE as usize / 100;

pub struct Encoder {
    ctx: *mut ff::AVCodecContext,
    frame: *mut ff::AVFrame,
    pkt: *mut ff::AVPacket,
    pts: i64,
    pub kbps: u32,
}

// The raw pointers are only used from the thread that owns the encoder.
unsafe impl Send for Encoder {}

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

impl Encoder {
    pub fn new(kbps: u32) -> Result<Encoder, String> {
        let mut e = Encoder { ctx: ptr::null_mut(), frame: ptr::null_mut(), pkt: ptr::null_mut(), pts: 0, kbps };
        // SAFETY: FFmpeg's C API, used as documented; what's allocated is
        // freed in Drop (also on the error paths, since `e` owns it).
        unsafe {
            let codec = ff::avcodec_find_encoder_by_name(c"libopus".as_ptr());
            if codec.is_null() {
                return Err("libopus not available".into());
            }
            e.ctx = ff::avcodec_alloc_context3(codec);
            if e.ctx.is_null() {
                return Err("can't allocate the encoder".into());
            }
            let c = &mut *e.ctx;
            c.sample_rate = crate::sound::audio::RATE as i32;
            c.sample_fmt = ff::AVSampleFormat::AV_SAMPLE_FMT_S16;
            ff::av_channel_layout_default(&mut c.ch_layout, 2);
            c.bit_rate = kbps as i64 * 1000;
            c.time_base = ff::AVRational { num: 1, den: crate::sound::audio::RATE as i32 };

            let mut opts: *mut ff::AVDictionary = ptr::null_mut();
            for (k, v) in [(c"frame_duration", "10"), (c"application", "audio"), (c"vbr", "on")] {
                let v = CString::new(v).unwrap();
                ff::av_dict_set(&mut opts, k.as_ptr(), v.as_ptr(), 0);
            }
            let r = ff::avcodec_open2(e.ctx, codec, &mut opts);
            ff::av_dict_free(&mut opts);
            check(r, "open libopus")?;
            if (*e.ctx).frame_size as usize != FRAME {
                return Err(format!("libopus wants {} samples a frame, not {FRAME}", (*e.ctx).frame_size));
            }

            e.frame = ff::av_frame_alloc();
            e.pkt = ff::av_packet_alloc();
            if e.frame.is_null() || e.pkt.is_null() {
                return Err("can't allocate a frame".into());
            }
            let f = &mut *e.frame;
            f.nb_samples = FRAME as i32;
            f.format = ff::AVSampleFormat::AV_SAMPLE_FMT_S16 as i32;
            f.sample_rate = crate::sound::audio::RATE as i32;
            check(ff::av_channel_layout_copy(&mut f.ch_layout, &(*e.ctx).ch_layout), "channel layout")?;
            check(ff::av_frame_get_buffer(e.frame, 0), "frame buffer")?;
        }
        Ok(e)
    }

    /// Encode 10 ms of 48 kHz stereo s16le (FRAME × 4 bytes): the packets
    /// that came out (one, normally).
    pub fn encode(&mut self, pcm: &[u8]) -> Result<Vec<Vec<u8>>, String> {
        if pcm.len() != FRAME * 4 {
            return Err(format!("a chunk of {} bytes, not {}", pcm.len(), FRAME * 4));
        }
        // SAFETY: the frame's buffer holds FRAME interleaved stereo s16
        // samples (packed format: one plane); the encoder copies or
        // references it, so it's made writable before each fill.
        unsafe {
            check(ff::av_frame_make_writable(self.frame), "frame writable")?;
            ptr::copy_nonoverlapping(pcm.as_ptr(), (*self.frame).data[0], pcm.len());
            (*self.frame).pts = self.pts;
            self.pts += FRAME as i64;
            check(ff::avcodec_send_frame(self.ctx, self.frame), "encode")?;
            let mut out = Vec::new();
            loop {
                let r = ff::avcodec_receive_packet(self.ctx, self.pkt);
                if r == ff::AVERROR(ff::EAGAIN) || r == ff::AVERROR_EOF {
                    break;
                }
                check(r, "receive packet")?;
                let p = &*self.pkt;
                out.push(std::slice::from_raw_parts(p.data, p.size as usize).to_vec());
                ff::av_packet_unref(self.pkt);
            }
            Ok(out)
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
            if !self.frame.is_null() {
                ff::av_frame_free(&mut self.frame);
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

    /// A tone in, a packet per chunk out, far smaller than the PCM.
    #[test]
    fn encodes_a_packet_per_chunk() {
        let mut e = Encoder::new(96).expect("libopus");
        let mut total = 0;
        let mut packets = 0;
        for chunk in 0..100 {
            let mut pcm = Vec::with_capacity(FRAME * 4);
            for i in 0..FRAME {
                let t = (chunk * FRAME + i) as f64 / crate::sound::audio::RATE as f64;
                let v = ((t * 440.0 * std::f64::consts::TAU).sin() * 8000.0) as i16;
                pcm.extend_from_slice(&v.to_le_bytes());
                pcm.extend_from_slice(&v.to_le_bytes());
            }
            for p in e.encode(&pcm).unwrap() {
                assert!(!p.is_empty());
                total += p.len();
                packets += 1;
            }
        }
        // libopus may hold the first chunk back (its look-ahead).
        assert!(packets >= 99, "{packets} packets for 100 chunks");
        // 1 s at 96 kbit/s is ~12 KB; PCM would be 192 KB.
        assert!(total < 24_000, "{total} bytes");
        assert!(e.encode(&[0; 8]).is_err());
    }
}
