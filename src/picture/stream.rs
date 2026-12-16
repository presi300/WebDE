//! Sending windows to the browser: codec choice, encoding off the
//! compositor thread, flow control and bandwidth adaptation.
//!
//! Each window gets an encoder thread. The compositor composes a frame
//! (cheap: only damaged parts are redrawn), copies the changed pixels into
//! a job and moves on; the thread encodes and writes straight to the
//! WebSocket. A window may have about a round trip's worth of frames
//! unacknowledged (`Net::in_flight`), so clients aren't stalled by the
//! round trip; beyond that the window waits (and its client is throttled
//! through frame callbacks).
//!
//! Codecs, decided per update (see `WinStream::plan`):
//! - PNG (fast) or lossless WebP for small or translucent changes and when
//!   bandwidth is plentiful;
//! - JPEG for big opaque changes when bandwidth is short (or the quality
//!   setting asks for it), re-sent losslessly once the area stops changing;
//! - H.264 video for windows that keep changing a lot (games, video,
//!   animations), also refined losslessly when they calm down.
//!
//! Bandwidth is estimated from acknowledgements. The link's capacity is
//! the best recent delivery rate of big frames (their bytes over the time
//! they took beyond the base latency): measured, never guessed upwards.
//! Data is queuing when round trips exceed the base latency by more than a
//! frame's own size explains, for a while (Wi-Fi's brief spikes don't
//! count); then frames slow down and get smaller until the queue drains.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde::Deserialize;
use smithay::reexports::calloop::channel::Sender as LoopSender;
use tungstenite::Message;

use crate::config::{Prefer, Quality, Stream as StreamConfig, VideoEncoder};
use crate::picture::frame::{Image, Shot, R};
use crate::wayland::timing::Content;
use crate::picture::video;

// Tuning of the link estimate and the encoder choice. Each value is a
// trade-off found by trying it on real links; the note says which way.

/// Base latency is the lowest round trip seen this long: long enough to
/// catch a quiet moment, short enough to follow a network change.
const RTT_WINDOW: Duration = Duration::from_secs(10);
/// Throughput samples are kept as long.
const RATE_WINDOW: Duration = Duration::from_secs(10);
/// A frame smaller than this says too little about throughput; one that
/// arrived within this much of the base latency counts as having taken this
/// long (timing noise would make it look impossibly fast).
const MIN_SAMPLE_BYTES: usize = 32_000;
const MIN_SAMPLE_DELAY: Duration = Duration::from_millis(2);
/// The estimate falls this slowly while nothing queues up: frames that come
/// late now and then (a busy browser) aren't a slower link, and every swing
/// of the bit rate costs a key frame.
const RATE_EASE: Duration = Duration::from_secs(3);
/// How often the base latency is measured with a message of its own.
const PROBE_EVERY: Duration = Duration::from_millis(500);
/// The base latency assumed before the first frame comes back.
const INITIAL_MIN_RTT: Duration = Duration::from_millis(20);
/// A queue longer than this (or than the base latency) that lasts
/// `CONGESTION_HOLD` is congestion, not one late frame.
const QUEUE_LIMIT: Duration = Duration::from_millis(30);
const CONGESTION_HOLD: Duration = Duration::from_millis(150);
/// Once congested, only throughput samples this recent still count.
const CONGESTED_RATE_WINDOW: Duration = Duration::from_secs(1);
/// A video stream is reopened for a new bit rate at most this often
/// (reopening costs a key frame).
const REOPEN_AFTER: Duration = Duration::from_secs(5);
/// The most a video gets, however big: its peaks (1.5×) must stay within
/// what H.264 level 5.2 allows, which is what browsers are told to expect.
const MAX_VIDEO_KBPS: f64 = 200_000.0;
/// Bits per pixel Automatic stays under when the CPU encodes: more takes it
/// more time, from the game too.
const SOFTWARE_AUTO_BPP: f64 = 0.3;
/// How much of a window's change history decides whether it's busy.
const CHANGE_HISTORY: Duration = Duration::from_secs(1);
/// Changes this recent, and this big, count as motion.
const RECENT_MOTION: Duration = Duration::from_millis(400);
/// A window that left video this recently goes back to it at once.
const VIDEO_STICKY: Duration = Duration::from_secs(30);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Codec {
    Png = 1,
    Webp = 2,
    Jpeg = 3,
    H264 = 4,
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
    /// width and height; the browser scales it up).
    Video { img: Picture, key: bool, kbps: u32, fps: u32, encoder: VideoEncoder, render_node: String, time_ms: i64, half: bool },
}

/// A frame to be encoded as video.
pub enum Picture {
    /// Composed by us.
    Pixels(Image),
    /// Drawn on the GPU, and encoded from there.
    Gpu(Shot),
}

impl Picture {
    fn size(&self) -> (u32, u32) {
        match self {
            Picture::Pixels(i) => (i.w, i.h),
            Picture::Gpu(s) => (s.w, s.h),
        }
    }

    fn encode(&self, e: &mut video::Encoder, time_ms: i64, key: bool) -> Result<(Vec<u8>, bool), String> {
        match self {
            Picture::Pixels(i) => e.encode(&i.px, i.w, i.h, i.w as usize * 4, time_ms, key),
            Picture::Gpu(s) => {
                if e.kind == video::Kind::Vaapi && !s.wait(DRAW_TIMEOUT) {
                    return Err("the GPU didn't finish drawing".into());
                }
                e.encode_dmabuf(&s.buf, time_ms, key).inspect_err(|_| {
                    if e.kind == video::Kind::Vaapi {
                        crate::picture::gpu::target_refused(&s.buf);
                    }
                })
            }
        }
    }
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
    /// Video couldn't be encoded: don't try again for this window.
    pub video_failed: bool,
    /// The encoder couldn't take the frame from the GPU: it's to be sent
    /// again, read back this time.
    pub gpu_failed: bool,
    /// How long encoding took.
    pub took: Duration,
}

/// What the browser can decode (sent in its `caps` message).
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Caps {
    #[serde(default)]
    pub h264: bool,
    #[serde(default)]
    pub webp: bool,
}

/// Encoders that failed to open: not tried again.
static VAAPI_BROKEN: AtomicBool = AtomicBool::new(false);
static X264_BROKEN: AtomicBool = AtomicBool::new(false);

/// Whether video is encoded by the GPU.
fn hardware_video(choice: VideoEncoder) -> bool {
    video::candidates(choice).first() == Some(&video::Kind::Vaapi) && !VAAPI_BROKEN.load(Ordering::Relaxed)
}

fn broken(k: video::Kind) -> &'static AtomicBool {
    match k {
        video::Kind::Vaapi => &VAAPI_BROKEN,
        video::Kind::X264 => &X264_BROKEN,
    }
}

/// Frame message (one per region of a frame):
/// u8 7 | u32 id | u32 seq | u32 bufW | u32 bufH | u8 codec | u8 flags | u16 0
/// | u32 x | u32 y | u32 w | u32 h | encoded data
/// Flags: 1 = keyframe, 2 = more regions of this frame follow.
const FLAG_KEY: u8 = 1;
const FLAG_MORE: u8 = 2;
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

fn is_opaque(px: &[u8]) -> bool {
    px.as_chunks::<4>().0.iter().all(|p| p[3] == 255)
}

fn straight_alpha(img: &Image) -> Vec<u8> {
    let mut out = Vec::with_capacity(img.px.len());
    for p in img.px.as_chunks::<4>().0 {
        crate::picture::frame::unpremultiply(p, &mut out);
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
        Codec::H264 => unreachable!(),
    }
}

/// The encoder thread of one window.
fn encoder_thread(jobs: mpsc::Receiver<Job>, done: LoopSender<Done>) {
    let mut enc: Option<video::Encoder> = None;
    let mut opened: Option<Instant> = None;
    while let Ok(job) = jobs.recv() {
        for m in job.pre {
            let _ = job.out.send(m);
        }
        let (mut video_failed, mut gpu_failed) = (false, false);
        let t0 = Instant::now();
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
            Work::Video { img, mut key, kbps, fps, encoder, render_node, time_ms, half } => {
                let (w, h) = img.size();
                let (ow, oh) = if half { ((w / 2).max(64), (h / 2).max(64)) } else { (w, h) };
                let (ew, eh) = ((ow + 1) & !1, (oh + 1) & !1);
                // A new size needs a new encoder (and so a keyframe); so
                // does a new bitrate, but that costs a keyframe, so only for
                // big lasting changes. (Smaller swings sort themselves out:
                // a saturated link lowers the frame rate, and the encoder
                // spends its bits per frame.)
                let ratio = enc.as_ref().map_or(1.0, |e| kbps as f64 / e.kbps as f64);
                // (Upwards from 1.4×: the quality tiers are about 1.5–2×
                // apart, and a stream that started while the link estimate
                // was still low must catch up.)
                let rate_change = !(0.6..1.4).contains(&ratio) && opened.is_none_or(|t: Instant| t.elapsed() > REOPEN_AFTER);
                let reopen = enc.as_ref().is_none_or(|e| (e.width, e.height) != (ew, eh) || (e.src_w, e.src_h) != ((w + 1) & !1, (h + 1) & !1)) || rate_change;
                if reopen {
                    opened = Some(Instant::now());
                    enc = None;
                    for &kind in video::candidates(encoder) {
                        if broken(kind).load(Ordering::Relaxed) {
                            continue;
                        }
                        match video::Encoder::new(kind, (w, h), ow, oh, fps, kbps, &render_node) {
                            Ok(e) => {
                                tracing::debug!("window {}: {kind:?} encoder {}x{} (from {}x{}) at {kbps} kbit/s", job.id, ow, oh, w, h);
                                enc = Some(e);
                                break;
                            }
                            Err(e) => {
                                tracing::warn!("video: {kind:?} encoder unavailable ({e})");
                                broken(kind).store(true, Ordering::Relaxed);
                            }
                        }
                    }
                    key = true;
                }
                match enc.as_mut().map(|e| img.encode(e, time_ms, key)) {
                    Some(Ok((au, is_key))) => vec![frame_msg(job.id, job.seq, job.buf_w, job.buf_h, Codec::H264, is_key, (0, 0, w, h), &au)],
                    Some(Err(e)) => {
                        tracing::warn!("window {}: video encoding failed: {e}", job.id);
                        enc = None;
                        gpu_failed = matches!(img, Picture::Gpu(_));
                        video_failed = !gpu_failed;
                        Vec::new()
                    }
                    None => {
                        video_failed = true;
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
        if done.send(Done { id: job.id, seq: job.seq, bytes, video_failed, gpu_failed, took: t0.elapsed(), sent: Instant::now() }).is_err() {
            return;
        }
    }
}

/// Connection-wide bandwidth estimate and the browser's preferences.
pub struct Net {
    pub prefs: StreamConfig,
    pub caps: Caps,
    /// Estimated link capacity, kbit/s.
    pub bw_kbps: f64,
    /// Round-trip samples of the last 10 s; their minimum is the link's
    /// base latency.
    rtts: VecDeque<(Instant, Duration)>,
    min_rtt: Duration,
    rtt: Duration,
    /// Delivery rates of big frames (kbit/s) over the last 10 s: the best
    /// is the capacity.
    rates: VecDeque<(Instant, f64)>,
    last_sample: Option<Instant>,
    /// The latest "ping": its number and when it went out.
    ping: (u32, Option<Instant>),
    /// When the browser last answered one (shells with a client library from
    /// before don't).
    ponged: Option<Instant>,
    /// Smoothed queuing delay: round trip beyond the base latency and the
    /// frame's own transmission time.
    queue: Duration,
    congested_since: Option<Instant>,
    pub congested: bool,
}

impl Net {
    pub fn new(prefs: StreamConfig) -> Net {
        Net {
            prefs,
            caps: Caps::default(),
            bw_kbps: 50_000.0,
            rtts: VecDeque::new(),
            min_rtt: INITIAL_MIN_RTT,
            rtt: Duration::ZERO,
            rates: VecDeque::new(),
            last_sample: None,
            ping: (0, None),
            ponged: None,
            queue: Duration::ZERO,
            congested_since: None,
            congested: false,
        }
    }

    /// Time to measure the base latency again: the number to send in a
    /// "ping". It goes out just before a frame, when the frames before have
    /// arrived, so it measures the link and not what's on it. (A frame's
    /// own round trip includes its transmission: with only big frames, as a
    /// game's, the link would look slower to answer and faster to carry.)
    pub fn probe(&mut self, now: Instant) -> Option<u32> {
        if self.ping.1.is_some_and(|t| now - t < PROBE_EVERY) {
            return None;
        }
        self.ping = (self.ping.0.wrapping_add(1), Some(now));
        Some(self.ping.0)
    }

    /// The browser answered a ping.
    pub fn on_pong(&mut self, n: u32, now: Instant) {
        if let (last, Some(sent)) = self.ping
            && last == n {
            self.ponged = Some(now);
            self.note_rtt(now, now.saturating_duration_since(sent));
        }
    }

    /// Base latency: the lowest round trip of the last 10 s.
    fn note_rtt(&mut self, now: Instant, rtt: Duration) {
        self.rtts.push_back((now, rtt));
        while self.rtts.front().is_some_and(|(t, _)| now - *t > RTT_WINDOW) {
            self.rtts.pop_front();
        }
        self.min_rtt = self.rtts.iter().map(|(_, r)| *r).min().unwrap_or(rtt);
    }

    /// A frame of `bytes` handed to the connection at `sent` was
    /// acknowledged. `held`: how long the browser kept the frame before
    /// acknowledging it (decoding, drawing). That's not the network's
    /// doing, so it's left out: a slow decoder (Firefox) must lower the
    /// frame rate, not make the link look congested and the picture worse.
    pub fn on_ack(&mut self, sent: Instant, bytes: usize, held: Duration, now: Instant) {
        let now = now.checked_sub(held).filter(|t| *t > sent).unwrap_or(sent);
        let rtt = now - sent;
        self.note_rtt(now, rtt);
        self.rtt = if self.rtt.is_zero() { rtt } else { self.rtt.mul_f64(0.8) + rtt.mul_f64(0.2) };
        // Capacity: how fast a big frame got through (the time beyond the
        // base latency is its transmission, and any queue before it, which
        // only makes the sample low; the best of recent ones counts).
        let beyond = rtt.saturating_sub(self.min_rtt);
        // A frame that arrived at once shows the link carries at least that
        // much. Without those only the late ones counted, and the fastest
        // links looked slow. (Only if the base latency is known for itself.)
        let base_known = self.ponged.is_some_and(|t| now.saturating_duration_since(t) < RTT_WINDOW);
        let sample = bytes >= MIN_SAMPLE_BYTES && (base_known || beyond >= MIN_SAMPLE_DELAY);
        if sample {
            let rate = bytes as f64 * 8.0 / beyond.max(MIN_SAMPLE_DELAY).as_secs_f64() / 1000.0;
            self.rates.push_back((now, rate.min(5_000_000.0)));
        }
        while self.rates.front().is_some_and(|(t, _)| now - *t > RATE_WINDOW) {
            self.rates.pop_front();
        }
        // Among the recent ones, a high one (not the single best: one lucky
        // sample mustn't set the bitrate).
        if sample {
            let mut r: Vec<f64> = self.rates.iter().map(|(_, r)| *r).collect();
            r.sort_by(f64::total_cmp);
            // (With only a couple of samples, the lower: one lucky frame
            // shouldn't set it.)
            let best = if r.len() < 3 { r[0] } else { r[(r.len() * 3 / 4).min(r.len() - 1)] };
            let best = best.clamp(1_000.0, 2_000_000.0);
            let since = self.last_sample.replace(now).map_or(Duration::ZERO, |t| now.saturating_duration_since(t));
            self.bw_kbps = if best < self.bw_kbps && !self.congested {
                best + (self.bw_kbps - best) * (-since.as_secs_f64() / RATE_EASE.as_secs_f64()).exp()
            } else {
                best
            };
        }
        // Queuing: what's left after the frame's own transmission time.
        let own = Duration::from_secs_f64(bytes as f64 * 8.0 / (self.bw_kbps * 1000.0));
        let q = beyond.saturating_sub(own);
        self.queue = self.queue.mul_f64(0.75) + q.mul_f64(0.25);
        // A lasting queue (not one late frame) is congestion.
        let limit = QUEUE_LIMIT.max(self.min_rtt);
        if self.queue > limit {
            let since = *self.congested_since.get_or_insert(now);
            if !self.congested && now - since >= CONGESTION_HOLD {
                self.congested = true;
                // The link carries less than it did: measure afresh.
                self.rates.retain(|(t, _)| now - *t < CONGESTED_RATE_WINDOW);
            }
        } else if self.queue < limit / 2 {
            self.congested_since = None;
            self.congested = false;
        }
    }

    /// Bandwidth to plan with: the estimate, within the user's cap.
    pub fn budget_kbps(&self) -> f64 {
        // While data is queuing, plan with less than the link carried.
        let bw = if self.congested { self.bw_kbps * 0.6 } else { self.bw_kbps };
        match self.prefs.max_kbps {
            0 => bw,
            cap => bw.min(cap as f64),
        }
    }

    /// Frames a window may have in flight: one round trip's worth at the
    /// frame rate cap, plus one.
    /// While data is queuing, only the minimum, so the queue drains.
    pub fn in_flight(&self) -> u32 {
        if self.congested {
            return 2;
        }
        // The round trip as it is (with Wi-Fi's ups and downs), not its
        // best case: sized from the minimum, apps often waited for an
        // acknowledgement before drawing on, and scrolling stuttered.
        let frame = 1.0 / self.prefs.max_fps.max(1) as f64;
        let rtt = self.rtt.max(self.min_rtt).as_secs_f64() * 1.5;
        ((rtt / frame).ceil() as u32 + 1).clamp(3, 8)
    }

    pub fn stats(&self) -> serde_json::Value {
        serde_json::json!({
            "bw_kbps": self.bw_kbps.round(),
            "rtt_ms": self.rtt.as_secs_f64() * 1000.0,
            "min_rtt_ms": self.min_rtt.as_secs_f64() * 1000.0,
            "congested": self.congested,
            "queue_ms": self.queue.as_secs_f64() * 1000.0,
            // The settings in effect, for the settings page.
            "prefs": self.prefs,
        })
    }
}

/// How early a frame may be, as a share of the frame interval.
const EARLIEST: f64 = 0.9;

/// The time between frames at the frame rate cap: the refresh apps are told.
pub fn refresh(max_fps: u32) -> Duration {
    Duration::from_secs_f64(1.0 / max_fps.max(1) as f64)
}

/// When a window's frame was shown.
#[derive(Clone, Copy)]
pub struct Shown {
    pub at: Instant,
    pub seq: u64,
}

/// Smaller windows (or narrower) are never sent as video.
pub const MIN_VIDEO: u32 = 128;
/// A video frame with fewer bytes shows no change worth seeing (one with
/// none at all takes 300 to 450).
const TINY: usize = 600;
/// After as many of those, the window is looked at pixel by pixel.
const QUIET_FRAMES: u32 = 30;

/// Jobs a window may have with its encoder thread.
const MAX_ENCODING: u32 = 2;

/// Streaming state of one window.
pub struct WinStream {
    tx: Option<mpsc::SyncSender<Job>>,
    /// A job is with the encoder thread.
    /// Jobs with the encoder thread: one being encoded, at most one more
    /// waiting, so the next frame is composed while the last one encodes.
    pub encoding: u32,
    pub sent_seq: u32,
    pub acked_seq: u32,
    /// Frames awaiting acknowledgement: (seq, sent at, bytes once known).
    sent: VecDeque<(u32, Instant, usize)>,
    /// Frame callbacks are owed once the window may send again.
    pub callbacks_pending: bool,
    /// Frame callbacks are owed at the next refresh (`callback_slot`).
    pub callback_due: bool,
    /// When the window's app was last told to draw (frame callbacks).
    pub last_callback: Option<Instant>,
    /// When its app last got back buffers it had replaced unread
    /// (`frame::free_spent_paced`).
    pub last_freed: Option<Instant>,
    /// The display slot of the last frame (see `take_slot`), and how many
    /// refreshes that was.
    last_frame: Option<Instant>,
    refreshes: u64,
    /// (time, fraction of the window changed) for recent frames.
    history: VecDeque<(Instant, f32)>,
    pub video: bool,
    video_failed: bool,
    /// When the window last left video mode: a window that was busy a
    /// moment ago goes straight back to video on its next big change.
    video_left: Option<Instant>,
    /// The browser's decoder needs a keyframe.
    pub need_key: bool,
    /// Area sent lossily (JPEG or video), to be re-sent losslessly once it
    /// stops changing.
    pub lossy: Option<R>,
    pub last_change: Option<Instant>,
    /// Video frames in a row that had next to nothing in them (`TINY`).
    quiet: u32,
    pub log: FrameLog,
}

impl Default for WinStream {
    fn default() -> Self {
        WinStream {
            tx: None,
            encoding: 0,
            sent_seq: 0,
            acked_seq: 0,
            sent: VecDeque::new(),
            callbacks_pending: false,
            callback_due: false,
            last_callback: None,
            last_freed: None,
            last_frame: None,
            refreshes: 0,
            history: VecDeque::new(),
            video: false,
            video_failed: false,
            video_left: None,
            need_key: true,
            lossy: None,
            last_change: None,
            quiet: 0,
            log: FrameLog::default(),
        }
    }
}

/// What a busy window's frames cost, logged once a second (at `debug`):
/// how many its app drew and how many went out, and the time each step took.
#[derive(Default)]
pub struct FrameLog {
    since: Option<Instant>,
    commits: u32,
    copy: Duration,
    reads: u32,
    read: Duration,
    encoded: u32,
    bytes: usize,
    composed: u32,
    drawn: u32,
    compose: Duration,
    encode: Duration,
    waits: Waits,
}

/// What kept a window's frames from going out, or its app from drawing.
#[derive(Default)]
struct Waits {
    last_frame: Option<Instant>,
    /// The longest time between two frames.
    gap: Duration,
    /// The frame waiting now: since when, and what for.
    frame: Option<(Instant, WaitsFor)>,
    encoder: Duration,
    browser: Duration,
    /// The app isn't told to draw on until the browser catches up.
    app: Option<Instant>,
    app_total: Duration,
    /// The longest time until the browser said it showed a frame, and how
    /// much of that it spent on the frame itself.
    ack: (Duration, Duration),
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum WaitsFor {
    Encoder,
    /// Too many frames on their way to the browser.
    Browser,
    /// The frame rate cap.
    Slot,
}

impl Waits {
    fn end_frame(&mut self, now: Instant) {
        if let Some((since, what)) = self.frame.take() {
            let took = now.saturating_duration_since(since);
            match what {
                WaitsFor::Encoder => self.encoder += took,
                WaitsFor::Browser => self.browser += took,
                WaitsFor::Slot => {}
            }
        }
    }

    fn end_app(&mut self, now: Instant) {
        if let Some(since) = self.app.take() {
            self.app_total += now.saturating_duration_since(since);
        }
    }

    /// Starts over, with what's still waiting counted from `now`.
    fn take(&mut self, now: Instant) -> Waits {
        let (frame, app) = (self.frame, self.app);
        self.end_frame(now);
        self.end_app(now);
        let next = Waits { last_frame: self.last_frame, frame: frame.map(|f| (now, f.1)), app: app.map(|_| now), ..Default::default() };
        std::mem::replace(self, next)
    }
}

/// Fewer frames a second than this aren't worth a line.
const LOG_MIN_FRAMES: u32 = 10;

impl FrameLog {
    /// The app drew. `took`: copying its pixels, if in shared memory.
    pub fn commit(&mut self, took: Duration) {
        self.commits += 1;
        self.copy += took;
    }

    /// Its latest frame was read back from the GPU.
    pub fn read(&mut self, took: Duration) {
        self.reads += 1;
        self.read += took;
    }

    pub fn composed(&mut self, took: Duration) {
        self.composed += 1;
        self.compose += took;
    }

    /// Composed by the GPU (the time is ours, not the GPU's).
    pub fn drawn(&mut self, took: Duration) {
        self.drawn += 1;
        self.composed(took);
    }

    fn encoded(&mut self, d: &Done) {
        self.encoded += 1;
        self.encode += d.took;
        self.bytes += d.bytes;
    }

    /// A frame is ready but can't go out yet.
    pub fn waiting(&mut self, now: Instant, what: WaitsFor) {
        if self.waits.frame.is_none_or(|f| f.1 != what) {
            self.waits.end_frame(now);
            self.waits.frame = Some((now, what));
        }
    }

    /// A frame goes out.
    fn frame(&mut self, now: Instant) {
        self.waits.end_frame(now);
        if let Some(last) = self.waits.last_frame.replace(now) {
            self.waits.gap = self.waits.gap.max(now.saturating_duration_since(last));
        }
    }

    /// Once a second: the line for the second past, if the window was busy.
    pub fn line(&mut self, now: Instant, video: bool) -> Option<String> {
        let since = *self.since.get_or_insert(now);
        let secs = now.saturating_duration_since(since).as_secs_f64();
        if secs < 1.0 {
            return None;
        }
        let w = self.waits.take(now);
        let next = FrameLog { since: Some(now), waits: std::mem::take(&mut self.waits), ..Default::default() };
        let l = std::mem::replace(self, next);
        if l.commits.max(l.encoded) < LOG_MIN_FRAMES {
            return None;
        }
        let ms = |d: Duration, n: u32| d.as_secs_f64() * 1000.0 / n.max(1) as f64;
        Some(format!(
            "in {secs:.1} s: {} frames drawn, {} sent ({}), {:.1} Mbit/s; each took {:.1} ms to take, {:.1} to read from the GPU ({} read), {:.1} to compose ({} by the GPU), {:.1} to encode; longest gap {:.0} ms; waited {:.0} ms for the encoder, {:.0} for the browser, the app {:.0} to draw on; slowest answer {:.0} ms ({:.0} in the browser)",
            l.commits,
            l.encoded,
            if video { "video" } else { "stills" },
            l.bytes as f64 * 8.0 / secs / 1e6,
            ms(l.copy, l.commits),
            ms(l.read, l.reads),
            l.reads,
            ms(l.compose, l.composed),
            l.drawn,
            ms(l.encode, l.encoded),
            ms(w.gap, 1),
            ms(w.encoder, 1),
            ms(w.browser, 1),
            ms(w.app_total, 1),
            ms(w.ack.0, 1),
            ms(w.ack.1, 1),
        ))
    }
}

/// How an update is sent.
pub struct Plan {
    pub codec: Codec,
    pub quality: u8,
}

impl WinStream {
    /// The browser reconnected: it has nothing of ours.
    pub fn reset(&mut self) {
        let tx = self.tx.take();
        // Jobs still with the encoder still count (its channel holds one).
        *self = WinStream { tx, encoding: self.encoding, ..Default::default() };
    }

    pub fn unacked(&self) -> u32 {
        self.sent_seq.wrapping_sub(self.acked_seq)
    }

    /// Shortest time between frames. A little under the nominal interval,
    /// so a client running at exactly the cap isn't pushed to every
    /// other slot by jitter (`slot` keeps the average at the cap).
    fn interval(max_fps: u32) -> Duration {
        Duration::from_secs_f64(EARLIEST / max_fps.max(1) as f64)
    }

    /// The moment something at `now` counts as, after one that counted as
    /// `last`: a frame let through early counts as on time, so the next
    /// can't be early by as much again. (Counted from when they came,
    /// frames ran at 66 a second under a cap of 60.)
    fn slot(last: Option<Instant>, now: Instant, max_fps: u32) -> Instant {
        let full = refresh(max_fps);
        let on_time = match last {
            // Again for the same frame (told to draw on when it came, and
            // once more when it was sent).
            Some(t) if now < t + full / 2 => return t,
            Some(t) => t + full,
            None => now,
        };
        on_time.clamp(now, now + full - Self::interval(max_fps))
    }

    /// A frame is shown now: its slot, and how many refreshes there have
    /// been, for the app (presentation-time).
    pub fn take_slot(&mut self, now: Instant, max_fps: u32) -> Shown {
        let at = Self::slot(self.last_frame, now, max_fps);
        let passed = self.last_frame.map_or(1.0, |t| at.saturating_duration_since(t).as_secs_f64() / refresh(max_fps).as_secs_f64());
        self.refreshes += (passed.round() as u64).max(1);
        self.last_frame = Some(at);
        self.log.frame(now);
        Shown { at, seq: self.refreshes }
    }

    /// The frame that's showing.
    pub fn last_shown(&self, now: Instant) -> Shown {
        Shown { at: self.last_frame.unwrap_or(now), seq: self.refreshes }
    }

    /// The app was told to draw.
    pub fn called_back(&mut self, now: Instant, max_fps: u32) {
        self.last_callback = Some(Self::slot(self.last_callback, now, max_fps));
        self.callbacks_pending = false;
        self.callback_due = false;
        self.log.waits.end_app(now);
    }

    /// The app may only draw on once the browser has caught up.
    pub fn hold_app(&mut self, now: Instant) {
        self.callbacks_pending = true;
        self.log.waits.app.get_or_insert(now);
    }

    /// Tell the app to draw on as soon as its frame arrives (before it's
    /// read back and composed, which takes a while for big windows), like
    /// a display's vsync, if another frame may follow it in flight and a
    /// frame interval has passed, and if this one goes out right away (one
    /// still waiting for its slot would be replaced, unseen). Otherwise
    /// drawing and our processing take turns, and a big window ran at half
    /// the frame rate.
    pub fn early_callback(&self, max_fps: u32, max_in_flight: u32, now: Instant) -> bool {
        self.encoding < MAX_ENCODING
            && self.unacked() + 1 < max_in_flight
            && self.next_slot(max_fps).is_none_or(|t| now >= t)
            && self.last_callback.is_none_or(|t| now >= t + Self::interval(max_fps))
    }

    /// When the app may next be told to draw, going by the frame rate cap
    /// alone (None: now).
    pub fn callback_slot(&self, max_fps: u32, now: Instant) -> Option<Instant> {
        self.last_callback.map(|t| t + Self::interval(max_fps)).filter(|t| *t > now)
    }

    /// May a new frame be started now?
    pub fn can_send(&self, max_fps: u32, max_in_flight: u32, now: Instant) -> bool {
        self.encoding < MAX_ENCODING && self.unacked() < max_in_flight && self.next_slot(max_fps).is_none_or(|t| now >= t)
    }

    /// What a frame that can't be sent now waits for.
    pub fn waits_for(&self, max_in_flight: u32) -> WaitsFor {
        if self.encoding >= MAX_ENCODING {
            WaitsFor::Encoder
        } else if self.unacked() >= max_in_flight {
            WaitsFor::Browser
        } else {
            WaitsFor::Slot
        }
    }

    /// When the frame rate cap allows the next frame.
    pub fn next_slot(&self, max_fps: u32) -> Option<Instant> {
        self.last_frame.map(|t| t + Self::interval(max_fps))
    }

    /// Waiting only for the frame rate cap (not the encoder or the browser)?
    pub fn waiting_for_slot(&self, max_fps: u32, max_in_flight: u32, now: Instant) -> Option<Instant> {
        if self.waits_for(max_in_flight) != WaitsFor::Slot {
            return None;
        }
        self.next_slot(max_fps).filter(|t| *t > now)
    }

    pub fn submit(&mut self, job: Job, done: &LoopSender<Done>) {
        let tx = self.tx.get_or_insert_with(|| {
            let (tx, rx) = mpsc::sync_channel::<Job>(1);
            let done = done.clone();
            std::thread::Builder::new().name("webde-encoder".into()).spawn(move || encoder_thread(rx, done)).expect("encoder thread");
            tx
        });
        self.sent_seq = job.seq;
        self.sent.push_back((job.seq, Instant::now(), 0));
        self.encoding += 1;
        if tx.send(job).is_err() {
            // The thread died (it shouldn't): start over next time.
            self.tx = None;
            self.encoding = 0;
        }
    }

    pub fn encoded(&mut self, d: &Done) {
        self.encoding = self.encoding.saturating_sub(1);
        self.log.encoded(d);
        if let Some(e) = self.sent.iter_mut().find(|e| e.0 == d.seq) {
            e.1 = d.sent;
            e.2 = d.bytes;
        }
        // (At `QUIET_FRAMES`, only `changed` starts it over.)
        if self.video && d.bytes > 0 && self.quiet < QUIET_FRAMES {
            self.quiet = if d.bytes < TINY { self.quiet + 1 } else { 0 };
        }
        if d.video_failed {
            self.video_failed = true;
            self.video = false;
        }
        if d.bytes == 0 {
            // Nothing went out for this seq.
            self.ack(d.seq, Duration::ZERO, None);
        }
    }

    /// The browser showed frame `seq`.
    pub fn ack(&mut self, seq: u32, held: Duration, net: Option<&mut Net>) {
        if seq.wrapping_sub(self.acked_seq) as i32 <= 0 {
            return;
        }
        self.acked_seq = seq;
        let mut net = net;
        while let Some(&(s, t, bytes)) = self.sent.front() {
            if s.wrapping_sub(seq) as i32 > 0 {
                break;
            }
            self.sent.pop_front();
            let took = t.elapsed();
            if bytes > 0 && took > self.log.waits.ack.0 {
                self.log.waits.ack = (took, held);
            }
            if let Some(n) = net.as_deref_mut()
                && bytes > 0 {
                n.on_ack(t, bytes, held, Instant::now());
            }
        }
    }

    /// Record a frame that changed `fraction` of the window.
    fn note_change(&mut self, now: Instant, fraction: f32) {
        self.last_change = Some(now);
        self.history.push_back((now, fraction));
        while self.history.front().is_some_and(|(t, _)| now - *t > CHANGE_HISTORY) {
            self.history.pop_front();
        }
    }

    /// Has the window been changing a lot, lately?
    /// `content`: what its app says it shows. A game or a video moves on
    /// from its first big change; a photo only counts by lasting motion.
    fn busy(&self, now: Instant, prefer: Prefer, content: Content) -> bool {
        if content == Content::Motion && self.history.back().is_some_and(|(_, f)| *f >= 0.25) {
            return true;
        }
        let prefer = if content == Content::Photo { Prefer::Sharpness } else { prefer };
        // Scrolling, video, animation: several big changes in quick
        // succession. Each would be a big still image; video is a fraction
        // of that (and it's sharpened losslessly when it calms down).
        let quick = match prefer {
            Prefer::Smoothness => 2,
            Prefer::Balanced => 3,
            Prefer::Sharpness => usize::MAX, // lasting motion only
        };
        let recent = self.history.iter().filter(|(t, f)| now - *t <= RECENT_MOTION && *f >= 0.25).count();
        let big = self.history.iter().filter(|(_, f)| *f >= 0.1).count();
        let total: f32 = self.history.iter().map(|(_, f)| f).sum();
        recent >= quick || (big >= 10 && total >= 2.0)
    }

    /// Video at half resolution: big windows on a 2× screen, when
    /// smoothness is preferred (they're 4× the pixels to convert, encode,
    /// send and decode; sharpened at full resolution once they settle).
    /// Never on a 1× screen, however big the window: there, half leaves
    /// less than a pixel for each of the app's, and text can't be read.
    pub fn half_video(prefs: &StreamConfig, w: u32, h: u32, scale: f64) -> bool {
        prefs.prefer == Prefer::Smoothness && scale >= 2.0 && w * h > 1600 * 1000
    }

    /// How long a lossy area must stay unchanged before it's refined.
    pub fn refine_delay(prefs: &StreamConfig, net: &Net) -> Duration {
        let base = match prefs.quality {
            Quality::Low => Duration::from_millis(1000),
            _ if net.budget_kbps() < 8_000.0 => Duration::from_millis(800),
            _ => Duration::from_millis(250),
        };
        // Smooth: don't interrupt a pause in scrolling with a big lossless
        // frame. Sharp: sharpen as soon as it stops.
        match prefs.prefer {
            Prefer::Smoothness => base * 2,
            Prefer::Balanced => base,
            Prefer::Sharpness => base * 3 / 5,
        }
    }

    /// Should the window's frames stay on the GPU (frame::draw_window)? Once
    /// it's sent as video, if the GPU also encodes it. Not while its frames
    /// hold nothing new: some apps redraw all the time, and only comparing
    /// pixels tells that they've settled (and can be sharpened).
    pub fn on_gpu(&self, net: &Net) -> bool {
        self.video
            && self.quiet < QUIET_FRAMES
            && self.video_ok(net)
            && hardware_video(net.prefs.video)
            && crate::picture::gpu::targets_work()
    }

    fn video_ok(&self, net: &Net) -> bool {
        net.prefs.video != VideoEncoder::Off && net.caps.h264 && !self.video_failed
    }

    /// Comparing pixels found a change: back to the GPU, if we had left it.
    pub fn changed(&mut self) {
        self.quiet = 0;
    }

    /// A frame was drawn on the GPU, changing `share` of the window.
    pub fn drawn(&mut self, share: f32, now: Instant) {
        self.note_change(now, share);
    }

    /// Decide how to send changed `rects` of a window whose current pixels
    /// are `img`: a plan per rectangle, or None to send the frame as video.
    pub fn plan(&mut self, net: &Net, img: &Image, rects: &[R], content: Content, now: Instant) -> Option<Vec<Plan>> {
        let area: f32 = rects.iter().map(|r| (r.w * r.h) as f32).sum();
        let win_area = (img.w * img.h).max(1) as f32;
        self.note_change(now, area / win_area);
        let prefs = &net.prefs;

        // Video for windows that keep changing a lot.
        let video_ok = self.video_ok(net) && img.w.min(img.h) >= MIN_VIDEO;
        let recently_video = self.video_left.is_some_and(|t| now - t < VIDEO_STICKY) && area / win_area >= 0.25;
        if video_ok && (self.video || recently_video || self.busy(now, prefs.prefer, content)) && is_opaque(&img.px) {
            if !self.video {
                // The browser's decoder keeps its state between bursts, so
                // no keyframe is needed (a new size gets one anyway).
                tracing::debug!("{}x{} window busy: switching to video", img.w, img.h);
            }
            self.video = true;
            return None;
        }
        if self.video {
            // Not opaque any more, or video was disabled.
            self.leave_video(now);
        }

        Some(rects.iter().map(|&r| self.plan_region(net, img, r)).collect())
    }

    fn plan_region(&self, net: &Net, img: &Image, rect: R) -> Plan {
        let prefs = &net.prefs;
        let budget = net.budget_kbps();
        let area = (rect.w * rect.h) as f32;
        let region_opaque = || {
            (rect.y..rect.y + rect.h).all(|y| {
                let row = &img.px[((y as u32 * img.w + rect.x as u32) * 4) as usize..((y as u32 * img.w + (rect.x + rect.w) as u32) * 4) as usize];
                is_opaque(row)
            })
        };
        let webp = net.caps.webp;
        let lossless = |budget: f64| Plan { codec: if budget >= 150_000.0 || !webp { Codec::Png } else { Codec::Webp }, quality: 100 };
        let jpeg = |q: u8| Plan { codec: Codec::Jpeg, quality: q };
        // Big changes go lossy first (sharpened once they settle): even on
        // a fast link, full-window lossless frames cost the browser a lot to
        // decode, and the bandwidth adds up quickly.
        let (min_area, q) = match prefs.quality {
            Quality::Best => (f32::INFINITY, 100),
            Quality::High => (256_000.0, 90),
            Quality::Balanced => (64_000.0, 80),
            Quality::Low => (4_000.0, 45),
            Quality::Auto if budget >= 150_000.0 => (256_000.0, 90),
            Quality::Auto if budget >= 30_000.0 => (64_000.0, 85),
            Quality::Auto if budget >= 8_000.0 => (16_000.0, 70),
            Quality::Auto => (4_000.0, 50),
        };
        if area >= min_area && region_opaque() {
            jpeg(q)
        } else {
            lossless(if matches!(prefs.quality, Quality::Balanced | Quality::Low) { 0.0 } else { budget })
        }
    }

    /// Bitrate for this window's video: what its quality asks for, within
    /// what the link has. `game`: it's full screen, or says it shows a game
    /// or a video.
    pub fn video_kbps(net: &Net, w: u32, h: u32, fps: u32, game: bool) -> u32 {
        let quality = net.prefs.quality_of(game);
        let mut bpp = quality.video_bpp();
        if quality == Quality::Auto && !hardware_video(net.prefs.video) {
            bpp = bpp.min(SOFTWARE_AUTO_BPP);
        }
        // Other windows move briefly (scrolling, animations) and are
        // sharpened losslessly as soon as they settle: they need less.
        let bpp = match net.prefs.prefer {
            _ if game => bpp,
            Prefer::Sharpness => bpp.min(0.3),
            Prefer::Balanced => bpp.min(0.2),
            Prefer::Smoothness => bpp.min(0.12),
        };
        let want = (w * h) as f64 * fps.min(60) as f64 * bpp / 1000.0;
        // Leave room: other windows, sound, and a margin for the link's ups
        // and downs (more for windows that come in bursts).
        let mut kbps = want.min(net.budget_kbps() * if game { 0.75 } else { 0.5 });
        if net.prefs.max_kbps > 0 {
            kbps = kbps.min(net.prefs.max_kbps as f64 * 0.8);
        }
        kbps.clamp(500.0, MAX_VIDEO_KBPS) as u32
    }

    pub fn leave_video(&mut self, now: Instant) {
        self.video = false;
        self.quiet = 0;
        self.video_left = Some(now);
    }

    pub fn note_lossy(&mut self, r: R) {
        self.lossy = Some(self.lossy.map_or(r, |l| l.union(r)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::GamesQuality;

    #[test]
    fn video_gets_what_its_quality_asks_for() {
        let mut net = Net::new(StreamConfig::default());
        net.bw_kbps = 1_000_000.0;
        let mbit = |net: &Net, game| WinStream::video_kbps(net, 2560, 1440, 60, game) / 1000;
        for (quality, expected) in [(Quality::Auto, 150), (Quality::Best, 150), (Quality::High, 99), (Quality::Balanced, 49), (Quality::Low, 9)] {
            net.prefs.quality = quality;
            assert_eq!(mbit(&net, true), expected, "{quality:?}");
        }
        // Games have a quality of their own, if set.
        net.prefs.games_quality = GamesQuality::High;
        assert_eq!((mbit(&net, true), mbit(&net, false)), (99, 9));
        // Never more than the link has room for, whatever is asked.
        net.prefs.games_quality = GamesQuality::Best;
        net.bw_kbps = 40_000.0;
        assert_eq!(mbit(&net, true), 30);
        net.prefs.max_kbps = 10_000;
        assert_eq!(mbit(&net, true), 7);
    }

    /// A link that carries `kbps` and answers after `base`, with a video of
    /// `video_kbps` on it for 8 s at 60 frames a second. Every `late`th
    /// frame is kept back 6 ms (0: none), as a busy browser does.
    fn net_after(kbps: f64, base_ms: u64, video_kbps: f64, late: u32) -> Net {
        let mut net = Net::new(StreamConfig::default());
        let (start, frame) = (Instant::now(), Duration::from_secs(1) / 60);
        let base = Duration::from_millis(base_ms);
        let carry = |bytes: usize| Duration::from_secs_f64(bytes as f64 * 8.0 / kbps / 1000.0);
        let bytes = (video_kbps * 1000.0 / 60.0 / 8.0) as usize;
        let mut free = start;
        for i in 0..480u32 {
            let sent = start + frame * i;
            let go = free.max(sent);
            if let Some(n) = net.probe(sent) {
                net.on_pong(n, go + base);
            }
            free = go + carry(bytes);
            let delay = if late > 0 && i % late == 0 { Duration::from_millis(6) } else { Duration::ZERO };
            net.on_ack(sent, bytes, Duration::ZERO, free + base + delay);
        }
        net
    }

    #[test]
    fn a_fast_link_is_seen_as_fast() {
        // (With only the late frames counted, this came to about 90 Mbit/s.)
        let net = net_after(1_000_000.0, 1, 33_000.0, 5);
        assert!(net.bw_kbps > 200_000.0, "{} kbit/s", net.bw_kbps);
        assert!(!net.congested);
    }

    #[test]
    fn a_slower_link_is_measured_not_guessed() {
        for (kbps, base) in [(100_000.0, 2), (40_000.0, 30)] {
            let net = net_after(kbps, base, kbps * 0.7, 0);
            assert!((0.8..1.2).contains(&(net.bw_kbps / kbps)), "{} of {kbps} kbit/s", net.bw_kbps);
            assert!(!net.congested);
        }
    }

    #[test]
    fn a_link_with_too_much_on_it_is_congested() {
        let net = net_after(20_000.0, 10, 30_000.0, 0);
        assert!(net.congested);
        assert!(net.bw_kbps < 25_000.0, "{} kbit/s", net.bw_kbps);
    }

    #[test]
    fn half_video_only_on_2x_screens() {
        let prefs = |prefer| StreamConfig { prefer, ..Default::default() };
        let smooth = prefs(Prefer::Smoothness);
        assert!(!WinStream::half_video(&smooth, 2560, 1396, 1.0), "a maximized window on a 1440p screen");
        assert!(!WinStream::half_video(&smooth, 3840, 2100, 1.5));
        assert!(WinStream::half_video(&smooth, 2560, 1396, 2.0));
        assert!(!WinStream::half_video(&smooth, 1280, 720, 2.0), "a small window");
        assert!(!WinStream::half_video(&prefs(Prefer::Balanced), 2560, 1396, 2.0));
    }
}
