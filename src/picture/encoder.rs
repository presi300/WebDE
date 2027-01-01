//! The encoder threads: each window has one, which encodes its frames (PNG,
//! WebP, JPEG or video) and writes them straight to the WebSocket. What to
//! encode, and how, is decided in stream.rs; video itself is in video.rs.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use smithay::backend::allocator::dmabuf::Dmabuf;
use smithay::backend::allocator::{Buffer, Modifier};
use smithay::reexports::calloop::channel::Sender as LoopSender;
use tungstenite::Message;

use crate::config::VideoEncoder;
use crate::picture::bitrate::{Bitrate, softer, worth_it_free};
use crate::picture::frame::Shot;
use crate::picture::pixels::{Image, R, unpremultiply};
use crate::picture::{video, vulkan, yuv};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Codec {
    Png = 1,
    Webp = 2,
    Jpeg = 3,
    H264 = 4,
    Hevc = 5,
}

/// Work for a window's encoder thread.
pub struct Job {
    pub out: mpsc::Sender<Message>,
    /// Sent first (geometry changes go with the frame they belong to).
    pub pre: Vec<Message>,
    pub id: u32,
    pub seq: u32,
    pub buf_w: u32,
    pub buf_h: u32,
    /// The window goes as video, this or the frames after it.
    pub video: bool,
    pub work: Work,
}

/// A changed region of a window and how to encode it.
pub struct Region {
    pub x: u32,
    pub y: u32,
    /// Just the region's pixels, premultiplied RGBA.
    pub img: Image,
    pub codec: Codec,
    pub quality: u8,
}

pub enum Work {
    /// Changed regions.
    Still(Vec<Region>),
    /// The whole window as a video frame (`half`: encoded at half the
    /// width and height; the browser scales it up. `soften`: it may be while
    /// the link is slow, see bitrate.rs). `congested`: data queues on it.
    /// `shape`: the window's see-through areas, if there's news (shape.rs).
    /// `hevc`: in HEVC if it can be, else H.264.
    Video { img: Picture, shape: Option<Vec<Region>>, key: bool, kbps: u32, fps: u32, encoder: VideoEncoder, hevc: bool, render_node: String, time_ms: i64, half: bool, soften: bool, congested: bool },
}

/// A frame to be encoded as video.
pub enum Picture {
    /// Composed by us.
    Pixels(Image),
    /// Composed by us, and of this size: what changed since the last frame,
    /// which was too.
    Changed(u32, u32, Vec<(R, Image)>),
    /// Drawn on the GPU, and encoded from there or fetched meanwhile.
    Gpu(Shot),
}

impl Picture {
    fn size(&self) -> (u32, u32) {
        match self {
            Picture::Pixels(i) => (i.w, i.h),
            Picture::Changed(w, h, _) => (*w, *h),
            Picture::Gpu(s) => (s.w, s.h),
        }
    }

    /// Bring `kept`, the last frame composed by us, up to date with this one.
    /// Returns what changed in it, if that's known.
    fn keep(&mut self, kept: &mut Option<Image>) -> Option<Vec<R>> {
        let size = self.size();
        match self {
            Picture::Pixels(i) => {
                *kept = Some(std::mem::replace(i, Image { w: size.0, h: size.1, px: Vec::new() }));
                None
            }
            Picture::Changed(.., parts) => {
                *kept = kept.take().filter(|k| (k.w, k.h) == size);
                let img = kept.as_mut()?;
                parts.iter().for_each(|(r, part)| img.put(*r, part));
                Some(parts.iter().map(|p| p.0).collect())
            }
            Picture::Gpu(_) => {
                *kept = None;
                None
            }
        }
    }

    /// Encode it, after `keep`, with what that left and returned.
    fn encode(&self, kept: Option<&Image>, changed: Option<&[R]>, e: &mut video::Encoder, time_ms: i64, key: bool) -> Result<(Vec<u8>, bool), Failure> {
        match self {
            Picture::Pixels(_) | Picture::Changed(..) => {
                let Some(i) = kept else { return Err(Failure::Handover("the frame it builds on isn't there".into())) };
                e.encode(&yuv::Frame::new(&i.px, i.w, i.h), changed, time_ms, key).map_err(Failure::Encoder)
            }
            Picture::Gpu(s) if s.pixels.is_some() => {
                let i = s.pixels.as_ref().unwrap().recv_timeout(DRAW_TIMEOUT).map_err(|_| {
                    crate::picture::gpu::fetch_failed();
                    Failure::Handover("the GPU didn't hand over what it drew".into())
                })?;
                e.encode(&yuv::Frame { flipped: i.flipped, ..yuv::Frame::new(i.px(), i.w, i.h) }, None, time_ms, key).map_err(Failure::Encoder)
            }
            Picture::Gpu(s) => {
                if !from_gpu(e.kind) {
                    return Err(Failure::Handover(format!("{:?} takes no frames from the GPU; they're fetched for it", e.kind)));
                }
                if !s.wait(DRAW_TIMEOUT) {
                    return Err(Failure::Handover("the GPU didn't finish drawing".into()));
                }
                e.encode_dmabuf(&s.buf, time_ms, key).inspect_err(|_| refused(e.kind, &s.buf)).map_err(Failure::Handover)
            }
        }
    }
}

/// Why a frame wasn't encoded.
#[derive(Debug)]
enum Failure {
    /// It didn't get from the GPU to the encoder, which may do with one that
    /// comes another way (`refused`, `fetch_failed`).
    Handover(String),
    /// The encoder had its pixels. Some open, then fail at the first frame:
    /// Apple's only then finds that too many videos are being encoded.
    Encoder(String),
}

/// The GPU takes a few milliseconds to draw a window, more if a game keeps
/// it busy; beyond this it hangs.
const DRAW_TIMEOUT: Duration = Duration::from_secs(1);

/// Reported back to the compositor when a job is done.
pub struct Done {
    pub id: u32,
    pub seq: u32,
    pub bytes: usize,
    /// When the frame was handed to the connection: its round trip starts
    /// there (encoding time isn't the network's).
    pub sent: Instant,
    /// Video couldn't be encoded with this setting: don't try it again for
    /// this window. (Another may work.)
    pub video_failed: Option<VideoEncoder>,
    /// It wasn't encoded, but may be another way (read back from the GPU, or
    /// by another encoder): it's to be sent again.
    pub again: bool,
    /// Whether the window's video encoder takes frames from the GPU, if it
    /// has one: not always the one other windows get (`only_here`).
    pub from_gpu: Option<bool>,
    /// What encoded it, if it went out as video.
    pub encoder: Option<video::Kind>,
    /// How long encoding took.
    pub took: Duration,
}

/// Encoders that failed to open (by `Kind`): not tried again.
static BROKEN: [AtomicBool; video::Kind::ALL.len()] = [const { AtomicBool::new(false) }; video::Kind::ALL.len()];
/// Those whose HEVC failed to open (or that have none): H.264 it is.
static HEVC_BROKEN: [AtomicBool; video::Kind::ALL.len()] = [const { AtomicBool::new(false) }; video::Kind::ALL.len()];

/// Those that have opened, for H.264 and for HEVC.
static WORKED: [[AtomicBool; 2]; video::Kind::ALL.len()] = [const { [const { AtomicBool::new(false) }; 2] }; video::Kind::ALL.len()];

/// Those that take frames from the GPU, but not the ones drawn here.
static NOT_FROM_GPU: [AtomicBool; video::Kind::ALL.len()] = [const { AtomicBool::new(false) }; video::Kind::ALL.len()];

fn from_gpu(kind: video::Kind) -> bool {
    kind.about().takes_gpu_frames && !NOT_FROM_GPU[kind as usize].load(Ordering::Relaxed)
}

/// It couldn't take this one: windows are drawn in plain rows next, and if it
/// doesn't take those either, fetched for it.
fn refused(kind: video::Kind, buf: &Dmabuf) {
    if buf.format().modifier != Modifier::Linear {
        crate::picture::gpu::target_refused(buf);
    } else if !NOT_FROM_GPU[kind as usize].swap(true, Ordering::Relaxed) {
        tracing::warn!("video: {kind:?} can't take windows from the GPU directly; they're fetched for it");
    }
}

/// A size every encoder takes: one that doesn't open at it never will.
const USUAL_SIZE: (u32, u32) = (1280, 720);

/// An encoder didn't open: is that only for this window? GPUs refuse sizes
/// (small and huge ones) and more than so many videos at once.
fn only_here(kind: video::Kind, hevc: bool, render_node: &str) -> bool {
    WORKED[kind as usize][hevc as usize].load(Ordering::Relaxed) || video::Encoder::new(kind, hevc, USUAL_SIZE, USUAL_SIZE, 60, 8000, render_node).is_ok()
}

fn broken(k: video::Kind) -> &'static AtomicBool {
    &BROKEN[k as usize]
}

/// Whether it can still be asked for HEVC.
fn makes_hevc(k: video::Kind) -> bool {
    k.about().hevc.is_some() && !HEVC_BROKEN[k as usize].load(Ordering::Relaxed)
}

/// What the encoder that will be used can do (the first that works, as far
/// as is known). None: there's none.
fn expected(choice: VideoEncoder) -> Option<video::Kind> {
    first_working(video::candidates(choice), |k| broken(k).load(Ordering::Relaxed))
}

fn first_working(kinds: &[video::Kind], broken: impl Fn(video::Kind) -> bool) -> Option<video::Kind> {
    kinds.iter().copied().find(|&k| !broken(k))
}

/// Whether video is encoded by the GPU.
pub fn hardware_video(choice: VideoEncoder) -> bool {
    expected(choice).is_some_and(|k| k.about().hardware)
}

/// Whether video can be HEVC.
pub fn hevc_video(choice: VideoEncoder) -> bool {
    expected(choice).is_some_and(|k| k.about().hevc.is_some())
}

/// Whether the encoder takes frames that are on the GPU.
pub fn video_from_gpu(choice: VideoEncoder) -> bool {
    expected(choice).is_some_and(from_gpu)
}

/// Frame message (one per region of a frame):
/// u8 7 | u32 id | u32 seq | u32 bufW | u32 bufH | u8 codec | u8 flags | u16 0
/// | u32 x | u32 y | u32 w | u32 h | encoded data
/// Flags: 1 = keyframe, 2 = more regions of this frame follow, 4 = not a
/// region of it but how see-through the window is there, in this video frame
/// and those after it (shape.rs; no data: it's all solid).
const FLAG_KEY: u8 = 1;
const FLAG_MORE: u8 = 2;
const FLAG_SHAPE: u8 = 4;
const FLAGS_AT: usize = 18;

// Its arguments are the fields of one message (see the wire protocol).
#[allow(clippy::too_many_arguments)]
fn frame_msg(id: u32, seq: u32, bw: u32, bh: u32, codec: Codec, key: bool, (x, y, w, h): (u32, u32, u32, u32), data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(37 + data.len());
    out.push(7u8);
    for v in [id, seq, bw, bh] {
        out.extend_from_slice(&v.to_le_bytes());
    }
    out.extend_from_slice(&[codec as u8, if key { FLAG_KEY } else { 0 }, 0, 0]);
    for v in [x, y, w, h] {
        out.extend_from_slice(&v.to_le_bytes());
    }
    out.extend_from_slice(data);
    out
}

pub(super) fn is_opaque(px: &[u8]) -> bool {
    px.as_chunks::<4>().0.iter().all(|p| p[3] == 255)
}

fn straight_alpha(img: &Image) -> Vec<u8> {
    let mut out = Vec::with_capacity(img.px.len());
    for p in img.px.as_chunks::<4>().0 {
        unpremultiply(p, &mut out);
    }
    out
}

pub fn png(img: &Image) -> Result<Vec<u8>, String> {
    let px = straight_alpha(img);
    let mut out = Vec::with_capacity(px.len() / 4);
    let mut e = png::Encoder::new(&mut out, img.w, img.h);
    e.set_color(png::ColorType::Rgba);
    e.set_depth(png::BitDepth::Eight);
    e.set_compression(png::Compression::Fast);
    e.set_filter(png::Filter::Up);
    e.write_header().and_then(|mut wr| wr.write_image_data(&px)).map_err(|e| e.to_string())?;
    Ok(out)
}

/// `img` without its alpha.
pub fn jpeg(img: &Image, quality: u8) -> Result<Vec<u8>, String> {
    encode_still(img, Codec::Jpeg, quality)
}

fn encode_still(img: &Image, codec: Codec, quality: u8) -> Result<Vec<u8>, String> {
    let (w, h) = (img.w, img.h);
    match codec {
        Codec::Jpeg => {
            // Only used for opaque pixels, where premultiplied = straight.
            let ti = turbojpeg::Image { pixels: &img.px[..], width: w as usize, pitch: w as usize * 4, height: h as usize, format: turbojpeg::PixelFormat::RGBA };
            let sub = if quality >= 90 { turbojpeg::Subsamp::None } else { turbojpeg::Subsamp::Sub2x2 };
            turbojpeg::compress(ti, quality as i32, sub).map(|b| b.to_vec()).map_err(|e| e.to_string())
        }
        Codec::Webp => {
            let px = straight_alpha(img);
            let mut cfg = webp::WebPConfig::new().map_err(|_| "webp config")?;
            cfg.lossless = 1;
            cfg.method = 0;
            cfg.quality = 0.0;
            webp::Encoder::from_rgba(&px, w, h).encode_advanced(&cfg).map(|m| m.to_vec()).map_err(|e| format!("webp: {e:?}"))
        }
        Codec::Png => png(img),
        Codec::H264 | Codec::Hevc => unreachable!(),
    }
}

/// The encoder thread of one window.
pub(super) fn encoder_thread(jobs: mpsc::Receiver<Job>, done: LoopSender<Done>) {
    let mut enc: Option<video::Encoder> = None;
    let mut bitrate: Option<Bitrate> = None;
    // The setting it was opened for.
    let mut asked = None;
    // The video's size that this window got no HEVC at.
    let mut no_hevc_at = None;
    // Those that opened for this window, then failed, with this setting.
    let mut failed: Vec<video::Kind> = Vec::new();
    // The last frame composed by us, while the window goes as video: the next
    // may come as what changed.
    let mut kept: Option<Image> = None;
    while let Ok(job) = jobs.recv() {
        for m in job.pre {
            let _ = job.out.send(m);
        }
        let (mut video_failed, mut again, mut takes, mut used) = (None, false, None, None);
        let t0 = Instant::now();
        if !job.video {
            kept = None;
        }
        let msgs: Vec<Vec<u8>> = match job.work {
            Work::Still(regions) => regions
                .iter()
                .filter_map(|r| match encode_still(&r.img, r.codec, r.quality) {
                    Ok(data) => Some(frame_msg(job.id, job.seq, job.buf_w, job.buf_h, r.codec, false, (r.x, r.y, r.img.w, r.img.h), &data)),
                    Err(e) => {
                        tracing::warn!("window {}: {:?} encoding failed: {e}", job.id, r.codec);
                        None
                    }
                })
                .collect(),
            Work::Video { mut img, shape, mut key, kbps, fps, encoder, hevc, render_node, time_ms, half, soften, congested } => {
                let (w, h) = img.size();
                let parts = img.keep(&mut kept);
                // A new size needs a new encoder (and so a keyframe). So
                // does another choice of encoder, and a new bitrate, unless the encoder can change it.
                let changed = match (enc.as_mut(), bitrate.as_mut()) {
                    (Some(e), _) if e.kind.about().changes_kbps => {
                        if worth_it_free(e.kbps, kbps) {
                            e.change_kbps(kbps);
                        }
                        None
                    }
                    (Some(_), Some(b)) => b.change(kbps, key, congested, t0),
                    _ => None,
                };
                let kbps = changed.unwrap_or(kbps);
                let soft = soften && bitrate.as_ref().is_some_and(|b| if changed.is_some() { softer(b.kbps(), kbps, w, h, fps) } else { b.soft });
                let (ow, oh) = if half || soft { ((w / 2).max(64), (h / 2).max(64)) } else { (w, h) };
                let (ew, eh) = ((ow + 1) & !1, (oh + 1) & !1);
                let hevc = hevc && no_hevc_at != Some((ew, eh));
                // A new codec too (one that makes no HEVC stays with H.264).
                let other_codec = |e: &video::Encoder| e.hevc != (hevc && makes_hevc(e.kind));
                let reopen = enc.as_ref().is_none_or(|e| (e.width, e.height) != (ew, eh) || (e.src_w, e.src_h) != ((w + 1) & !1, (h + 1) & !1) || other_codec(e)) || changed.is_some() || asked != Some(encoder);
                if reopen {
                    if asked != Some(encoder) {
                        failed.clear();
                    }
                    asked = Some(encoder);
                    bitrate = Some(Bitrate::new(kbps, fps, bitrate.as_ref(), t0).with_softness(soft));
                    enc = None;
                    for &kind in video::candidates(encoder) {
                        if broken(kind).load(Ordering::Relaxed) || failed.contains(&kind) {
                            continue;
                        }
                        let hevc = hevc && makes_hevc(kind);
                        let made = video::Encoder::new(kind, hevc, (w, h), (ow, oh), fps, kbps, &render_node).or_else(|e| {
                            if !hevc {
                                return Err(e);
                            }
                            tracing::warn!("video: no HEVC encoder ({e}), so H.264");
                            if only_here(kind, true, &render_node) {
                                no_hevc_at = Some((ew, eh));
                            } else {
                                HEVC_BROKEN[kind as usize].store(true, Ordering::Relaxed);
                            }
                            video::Encoder::new(kind, false, (w, h), (ow, oh), fps, kbps, &render_node)
                        });
                        match made {
                            Ok(e) => {
                                tracing::debug!("window {}: {kind:?} {} encoder {}x{} (from {}x{}) at {kbps} kbit/s", job.id, if e.hevc { "HEVC" } else { "H.264" }, ow, oh, w, h);
                                WORKED[kind as usize][e.hevc as usize].store(true, Ordering::Relaxed);
                                enc = Some(e);
                                break;
                            }
                            Err(e) => {
                                vulkan::forget_device();
                                if only_here(kind, false, &render_node) {
                                    tracing::info!("window {}: {kind:?} can't encode it at {ew}x{eh} ({e}); another encoder does", job.id);
                                    continue;
                                }
                                tracing::warn!("video: {kind:?} encoder unavailable ({e})");
                                broken(kind).store(true, Ordering::Relaxed);
                            }
                        }
                    }
                    key = true;
                }
                let codec = if enc.as_ref().is_some_and(|e| e.hevc) { Codec::Hevc } else { Codec::H264 };
                let encoded = enc.as_mut().map(|e| img.encode(kept.as_ref(), parts.as_deref(), e, time_ms, key));
                takes = enc.as_ref().map(|e| from_gpu(e.kind));
                match encoded {
                    Some(Ok((au, is_key))) => {
                        used = enc.as_ref().map(|e| e.kind);
                        if let Some(b) = &mut bitrate {
                            b.sent(au.len());
                        }
                        let part = |codec, at, data: &[u8]| {
                            let mut m = frame_msg(job.id, job.seq, job.buf_w, job.buf_h, codec, false, at, data);
                            m[FLAGS_AT] |= FLAG_SHAPE;
                            m
                        };
                        let mut msgs: Vec<_> = match shape {
                            None => Vec::new(),
                            Some(areas) if areas.is_empty() => vec![part(Codec::Png, (0, 0, 0, 0), &[])],
                            Some(areas) => areas
                                .iter()
                                .filter_map(|r| match encode_still(&r.img, r.codec, r.quality) {
                                    Ok(data) => Some(part(r.codec, (r.x, r.y, r.img.w, r.img.h), &data)),
                                    Err(e) => {
                                        tracing::warn!("window {}: its shape: {e}", job.id);
                                        None
                                    }
                                })
                                .collect(),
                        };
                        msgs.push(frame_msg(job.id, job.seq, job.buf_w, job.buf_h, codec, is_key, (0, 0, w, h), &au));
                        msgs
                    }
                    Some(Err(e)) => {
                        let kind = enc.take().map(|e| e.kind);
                        vulkan::forget_device();
                        again = match e {
                            Failure::Handover(e) => {
                                tracing::warn!("window {}: video encoding failed: {e}", job.id);
                                true
                            }
                            Failure::Encoder(e) => {
                                failed.extend(kind);
                                let more = video::candidates(encoder).iter().any(|k| !failed.contains(k) && !broken(*k).load(Ordering::Relaxed));
                                let then = if more { "another encoder takes over" } else { "it's sent as pictures" };
                                tracing::warn!("window {}: {} failed ({e}); {then}", job.id, kind.map_or("the encoder".into(), |k| format!("{k:?}")));
                                more
                            }
                        };
                        video_failed = (!again).then_some(encoder);
                        Vec::new()
                    }
                    None => {
                        video_failed = Some(encoder);
                        Vec::new()
                    }
                }
            }
        };
        let bytes: usize = msgs.iter().map(|m| m.len()).sum();
        tracing::trace!("window {}: frame {} encoded in {:?}, {} region(s), {} bytes", job.id, job.seq, t0.elapsed(), msgs.len(), bytes);
        // The browser acknowledges a frame at its last region. (If nothing
        // could be encoded, the compositor acks the frame itself.)
        let n = msgs.len();
        for (i, mut m) in msgs.into_iter().enumerate() {
            if i + 1 < n {
                m[FLAGS_AT] |= FLAG_MORE;
            }
            let _ = job.out.send(Message::Binary(m.into()));
        }
        if done.send(Done { id: job.id, seq: job.seq, bytes, video_failed, again, from_gpu: takes, encoder: used, took: t0.elapsed(), sent: Instant::now() }).is_err() {
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One that opens, then fails, must not be asked for the same again and
    /// again: the window would stay as it is for good.
    #[test]
    fn an_encoder_that_fails_gives_way_to_the_next() {
        // In a process of its own: without a GPU its encoders are marked as
        // broken for the whole process, and other tests go by them.
        const ALONE: &str = "WEBDE_TEST_ALONE";
        if std::env::var_os(ALONE).is_none() {
            let name = concat!(module_path!(), "::an_encoder_that_fails_gives_way_to_the_next").split_once("::").unwrap().1;
            let ran = std::process::Command::new(std::env::current_exe().unwrap()).args(["--exact", name]).env(ALONE, "1").output().unwrap();
            let said = String::from_utf8_lossy(&ran.stdout);
            assert!(ran.status.success() && said.contains("1 passed"), "{said}{}", String::from_utf8_lossy(&ran.stderr));
            return;
        }
        for setting in [VideoEncoder::Auto, VideoEncoder::X264] {
            let (jobs, rx) = mpsc::channel();
            let (tx, done) = smithay::reexports::calloop::channel::channel();
            let (out, _sent) = mpsc::channel();
            let thread = std::thread::spawn(move || encoder_thread(rx, tx));
            let mut tries = 0;
            loop {
                tries += 1;
                assert!(tries <= video::candidates(setting).len(), "{setting:?}: it goes on trying");
                // Too few pixels: every encoder opens, and none can encode it.
                let img = Picture::Pixels(Image { w: 640, h: 480, px: vec![0; 4] });
                let work = Work::Video {
                    img, shape: None, key: true, kbps: 4000, fps: 60, encoder: setting, hevc: false, render_node: "/dev/dri/renderD128".into(),
                    time_ms: tries as i64 * 16, half: false, soften: false, congested: false,
                };
                jobs.send(Job { out: out.clone(), pre: Vec::new(), id: 1, seq: tries as u32, buf_w: 640, buf_h: 480, video: true, work }).unwrap();
                let d = done.recv().unwrap();
                assert_eq!(d.bytes, 0);
                assert_ne!(d.again, d.video_failed.is_some(), "one or the other");
                if d.video_failed == Some(setting) {
                    break;
                }
            }
            drop(jobs);
            thread.join().unwrap();
        }
    }
    use video::Kind;

    #[test]
    fn what_video_can_be_goes_by_the_first_encoder_that_works() {
        let auto = video::candidates(VideoEncoder::Auto);
        let gpu = first_working(auto, |_| false).unwrap().about();
        assert!(gpu.hardware && gpu.hevc.is_some() && gpu.takes_gpu_frames);
        let cpu = first_working(auto, |k| k.about().hardware).unwrap().about();
        assert!(!cpu.hardware && cpu.hevc.is_none() && !cpu.takes_gpu_frames);
        assert!(first_working(auto, |_| true).is_none());
        assert!(first_working(video::candidates(VideoEncoder::Vaapi), |k| k == Kind::Vaapi).is_none(), "the one asked for, or none");
    }
}
