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
//!   animations), also refined losslessly when they calm down, and before
//!   that the parts of them that hold still (lossy.rs). What isn't solid in
//!   them goes separately (shape.rs).
//!
//! The threads themselves are in encoder.rs, the bandwidth estimate in net.rs.

use std::collections::VecDeque;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use smithay::reexports::calloop::channel::Sender as LoopSender;

use crate::config::{Prefer, Quality, Stream as StreamConfig, VideoCodec, VideoEncoder};
use crate::picture::encoder::{Codec, Done, Job, Picture, Work, encoder_thread, hardware_video, hevc_video, is_opaque, video_from_gpu};
use crate::picture::frame_log::{FrameLog, WaitsFor};
use crate::picture::lossy::{Limit, Lossy};
use crate::picture::net::Net;
use crate::picture::pixels::{Image, R};
use crate::picture::shape::Shape;
use crate::wayland::timing::Content;

// Tuning of the encoder choice. Each value is a
// trade-off found by trying it on real links; the note says which way.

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
/// On a slow link both last longer, in round trips: a window's changes come
/// no faster than its frames get through. Within the times above, big still
/// pictures held a film up so much that it never counted as busy, so they
/// stayed stills. At most...
const RECENT_TRIPS: u32 = 4;
const HISTORY_TRIPS: u32 = 10;
/// ...this long: what changed before says nothing about now.
const LONGEST_HISTORY: Duration = Duration::from_secs(8);
/// A window that left video this recently goes back to it at once.
const VIDEO_STICKY: Duration = Duration::from_secs(30);

/// A connection below this (kbit/s) is slow: a window's first big change
/// goes as video at once. As a still it would hold up what comes next, for
/// seconds if it's lossless.
const SLOW_KBPS: f64 = 30_000.0;
/// Pictures on their way that take the connection longer than this are
/// backing up: more stills would only make what's seen later and later.
const BACKED_UP: Duration = Duration::from_millis(100);
/// There, a window is sharpened in pieces that each take the connection
/// about this long, so something new needn't wait for all of it.
const PIECE: Duration = Duration::from_millis(150);
/// A lossless pixel takes about this many bits: text much less, photos more.
const LOSSLESS_BITS: f64 = 8.0;
/// Where the rest of a window moves on, it's sharpened in pieces of at most
/// this many pixels on any link: encoding and decoding them holds up the
/// next frame, and this many take a few milliseconds each.
const MOST_AT_ONCE: i64 = 256_000;
/// Each part of a piece is a picture of its own: at most this many.
const MOST_PARTS: usize = 32;

/// A small part of a window that keeps moving (a little video in a page, an
/// animation) is sent lossy, whatever the link: as lossless pictures one of
/// 480×270 takes 40 Mbit/s. It is sharpened once it stops, and the rest of
/// the window stays as it is. Keeps moving: this many changes in the last
/// second (more than typing makes)...
const MOVING_CHANGES: usize = 12;
/// ...of this many pixels together (a spinner costs next to nothing)...
const MOVING_PIXELS: f32 = 1_000_000.0;
/// ...each at least this big.
const MIN_MOVING: f32 = 16_000.0;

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
/// After as many of those, its frames are compared, or if the GPU can't, the
/// window is looked at pixel by pixel.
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
    /// (`surfaces::free_spent_paced`).
    pub last_freed: Option<Instant>,
    /// The display slot of the last frame (see `take_slot`), and how many
    /// refreshes that was.
    last_frame: Option<Instant>,
    refreshes: u64,
    /// (time, fraction of the window changed) for recent frames.
    history: VecDeque<(Instant, f32)>,
    pub video: bool,
    /// The setting its video failed with.
    video_failed: Option<VideoEncoder>,
    /// Its encoder's `Done::from_gpu`.
    encoder_takes_gpu: bool,
    /// When the window last left video mode: a window that was busy a
    /// moment ago goes straight back to video on its next big change.
    video_left: Option<Instant>,
    /// The last frame sent was video composed by us: its encoder has it, and
    /// needs only what changed.
    pub encoder_has_it: bool,
    /// The browser's decoder needs a keyframe.
    pub need_key: bool,
    /// Its see-through parts, for video.
    pub shape: Shape,
    /// What was sent lossily (JPEG or video), to be re-sent losslessly once
    /// it stops changing.
    pub lossy: Lossy,
    /// The parts of video frames the page was told to draw (None: all).
    told_parts: Option<Vec<R>>,
    /// A piece sharpened while the rest of the window moves on: its seq, and
    /// when it was sent. One at a time.
    sharpening: Option<(u32, Instant)>,
    /// No other one before this.
    sharpen_after: Option<Instant>,
    last_change: Option<Instant>,
    /// When its app could draw again, after it was held up (`hold_app`).
    let_go: Option<Instant>,
    /// Video frames in a row that had next to nothing in them (`TINY`).
    quiet: u32,
    /// The GPU can't compare its frames.
    pub incomparable: bool,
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
            video_failed: None,
            encoder_takes_gpu: true,
            video_left: None,
            encoder_has_it: false,
            need_key: true,
            shape: Shape::default(),
            lossy: Lossy::default(),
            told_parts: None,
            sharpening: None,
            sharpen_after: None,
            last_change: None,
            let_go: None,
            quiet: 0,
            incomparable: false,
            log: FrameLog::default(),
        }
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

    /// Frames on their way. (Not a piece that's only sharpened: what moves
    /// needn't wait for it.)
    pub fn unacked(&self) -> u32 {
        self.sent_seq.wrapping_sub(self.acked_seq) - self.sharpening.is_some() as u32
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
        if std::mem::take(&mut self.callbacks_pending) {
            self.let_go = Some(now);
        }
        self.callback_due = false;
        self.log.waits.end_app(now);
    }

    /// The app may only draw on once the browser has caught up.
    pub fn hold_app(&mut self, now: Instant) {
        self.callbacks_pending = true;
        self.log.waits.app.get_or_insert(now);
    }

    /// Has the window held still for `delay`? Not if its app had to: one held
    /// up on a slow link changes nothing meanwhile, and sharpening it then
    /// put a big lossless picture in the way of what it drew next.
    pub fn has_settled(&self, delay: Duration, now: Instant) -> bool {
        !self.callbacks_pending && [self.last_change, self.let_go].iter().flatten().all(|t| now.saturating_duration_since(*t) >= delay)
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

    /// Send a piece of what the window has settled on, behind the frame just
    /// submitted.
    pub fn submit_sharpened(&mut self, job: Job, done: &LoopSender<Done>) {
        let piece = (job.seq, Instant::now());
        self.submit(job, done);
        self.sharpening = Some(piece);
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
        // (What's sharpened while it goes as video is in those frames too.)
        self.encoder_has_it = match &job.work {
            Work::Video { img: Picture::Gpu(_), .. } => false,
            Work::Video { .. } => true,
            Work::Still(_) => self.encoder_has_it && job.video,
        };
        if tx.send(job).is_err() {
            // The thread died (it shouldn't): start over next time.
            self.tx = None;
            self.encoding = 0;
            self.encoder_has_it = false;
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
        if let Some(takes) = d.from_gpu {
            self.encoder_takes_gpu = takes;
        }
        if d.video_failed.is_some() {
            self.video_failed = d.video_failed;
            self.video = false;
        }
        if d.bytes == 0 {
            // Nothing went out for this seq.
            self.ack(d.seq, Duration::ZERO, None);
        }
    }

    /// Bytes sent that the browser hasn't acknowledged.
    pub fn on_the_way(&self) -> usize {
        self.sent.iter().map(|s| s.2).sum()
    }

    /// The browser showed frame `seq`. `net`: the connection, and the bytes
    /// of every window on their way (`on_the_way`).
    pub fn ack(&mut self, seq: u32, held: Duration, net: Option<(&mut Net, usize)>) {
        if seq.wrapping_sub(self.acked_seq) as i32 <= 0 {
            return;
        }
        self.acked_seq = seq;
        if let Some((piece, at)) = self.sharpening
            && seq.wrapping_sub(piece) as i32 >= 0 {
            // The connection is for what moves as long again.
            let now = Instant::now();
            self.sharpen_after = Some(now + (now - at));
            self.sharpening = None;
        }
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
            if let Some((n, on_the_way)) = net.as_mut()
                && bytes > 0 {
                n.on_ack(t, bytes, *on_the_way, held, Instant::now());
            }
        }
    }

    /// Record a frame that changed `fraction` of the window.
    fn note_change(&mut self, now: Instant, fraction: f32, round_trip: Duration) {
        self.last_change = Some(now);
        self.history.push_back((now, fraction));
        let kept = CHANGE_HISTORY.max((round_trip * HISTORY_TRIPS).min(LONGEST_HISTORY));
        while self.history.front().is_some_and(|(t, _)| now - *t > kept) {
            self.history.pop_front();
        }
    }

    /// Has the window been changing a lot, lately?
    /// `content`: what its app says it shows. A game or a video moves on
    /// from its first big change; a photo only counts by lasting motion.
    fn busy(&self, now: Instant, prefer: Prefer, content: Content, net: &Net) -> bool {
        if content == Content::Motion && self.history.back().is_some_and(|(_, f)| *f >= 0.25) {
            return true;
        }
        let slow = net.budget_kbps() < SLOW_KBPS && prefer != Prefer::Sharpness && content != Content::Photo;
        if slow && self.history.back().is_some_and(|(_, f)| *f >= 0.25) {
            return true;
        }
        let round_trip = net.round_trip();
        let prefer = if content == Content::Photo { Prefer::Sharpness } else { prefer };
        // Scrolling, video, animation: several big changes in quick
        // succession. Each would be a big still image; video is a fraction
        // of that (and it's sharpened losslessly when it calms down).
        let quick = match prefer {
            Prefer::Smoothness => 2,
            Prefer::Balanced => 3,
            // Lasting motion only, unless stills can't keep up with it. (On
            // a link they fill, ten of them froze the window for seconds.)
            Prefer::Sharpness if net.budget_kbps() < SLOW_KBPS || self.backs_up(net) => 2,
            Prefer::Sharpness => usize::MAX,
        };
        let lately = RECENT_MOTION.max((round_trip * RECENT_TRIPS).min(LONGEST_HISTORY));
        let recent = self.history.iter().filter(|(t, f)| now - *t <= lately && *f >= 0.25).count();
        let big = self.history.iter().filter(|(_, f)| *f >= 0.1).count();
        let total: f32 = self.history.iter().map(|(_, f)| f).sum();
        recent >= quick || (big >= 10 && total >= 2.0)
    }

    /// Does what's on its way take the connection too long (`BACKED_UP`)?
    fn backs_up(&self, net: &Net) -> bool {
        self.on_the_way() as f64 * 8.0 / (net.budget_kbps() * 1000.0) > BACKED_UP.as_secs_f64()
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

    /// How much to sharpen at once: everything, or on a slow link a piece.
    fn piece(net: &Net) -> Limit {
        let pixels = if net.budget_kbps() >= SLOW_KBPS { i64::MAX } else { (net.budget_kbps() * 1000.0 * PIECE.as_secs_f64() / LOSSLESS_BITS) as i64 };
        Limit { pixels, parts: MOST_PARTS }
    }

    /// What to sharpen of a window that has settled.
    pub fn settled(&self, net: &Net, now: Instant) -> Vec<R> {
        self.lossy.to_sharpen(None, Self::piece(net), now)
    }

    /// What to sharpen of a window that moves on elsewhere.
    pub fn settled_parts(&self, net: &Net, now: Instant) -> Vec<R> {
        if !net.caps.parts || self.sharpening.is_some() || self.sharpen_after.is_some_and(|t| now < t) {
            return Vec::new();
        }
        let piece = Self::piece(net);
        self.lossy.to_sharpen(Some(Self::refine_delay(&net.prefs, net)), Limit { pixels: piece.pixels.min(MOST_AT_ONCE), ..piece }, now)
    }

    /// A video frame goes out, with `lossy` up to date: which parts of it the
    /// page is to draw (None: all), if that's news.
    pub fn news_of_parts(&mut self, net: &Net, now: Instant) -> Option<Option<Vec<R>>> {
        if self.need_key || !net.caps.parts {
            self.lossy.mark_all(now);
        }
        let parts = Some(self.lossy.video_parts(now)).filter(|p| *p != [self.lossy.whole()]);
        (parts != self.told_parts).then(|| {
            self.told_parts = parts.clone();
            parts
        })
    }

    /// Should the window's frames stay on the GPU (frame::draw_window)? Once
    /// it's sent as video, if the encoder takes them there or they can be
    /// fetched for it without waiting. Not while its frames
    /// hold nothing new, if it can't tell: some apps redraw all the time, and
    /// only comparing pixels tells that they've settled (and can be sharpened).
    pub fn on_gpu(&self, net: &Net) -> bool {
        self.video
            && !(self.is_quiet() && self.incomparable)
            && !self.shape.stale
            && self.video_ok(net)
            && (self.takes_gpu_frames(net) || crate::picture::gpu::fetching_works())
            && crate::picture::gpu::targets_work()
    }

    /// Does its encoder take frames that are on the GPU? Else they're fetched.
    pub fn takes_gpu_frames(&self, net: &Net) -> bool {
        self.encoder_takes_gpu && video_from_gpu(net.prefs.video)
    }

    fn video_ok(&self, net: &Net) -> bool {
        net.prefs.video != VideoEncoder::Off && net.caps.h264 && self.video_failed != Some(net.prefs.video)
    }

    /// Do its frames seem to hold nothing new?
    pub fn is_quiet(&self) -> bool {
        self.quiet >= QUIET_FRAMES
    }

    /// Comparing pixels found a change.
    pub fn changed(&mut self) {
        self.quiet = 0;
    }

    /// A frame was drawn on the GPU, changing `share` of the window.
    pub fn drawn(&mut self, share: f32, net: &Net, now: Instant) {
        self.note_change(now, share, net.round_trip());
    }

    /// Decide how to send changed `rects` of a window whose current pixels
    /// are `img`: a plan per rectangle, or None to send the frame as video.
    pub fn plan(&mut self, net: &Net, img: &Image, rects: &[R], content: Content, now: Instant) -> Option<Vec<Plan>> {
        let area: f32 = rects.iter().map(|r| (r.w * r.h) as f32).sum();
        let win_area = (img.w * img.h).max(1) as f32;
        self.note_change(now, area / win_area, net.round_trip());
        let prefs = &net.prefs;

        // Video for windows that keep changing a lot.
        let video_ok = self.video_ok(net) && img.w.min(img.h) >= MIN_VIDEO;
        let recently_video = self.video_left.is_some_and(|t| now - t < VIDEO_STICKY) && area / win_area >= 0.25;
        if video_ok && (self.video || recently_video || self.busy(now, prefs.prefer, content, net)) && self.shape.look(img, self.encoder_has_it.then_some(rects), net.caps.shape, now) {
            if !self.video {
                // The browser's decoder keeps its state between bursts, so
                // no keyframe is needed (a new size gets one anyway).
                tracing::debug!("{}x{} window busy: switching to video", img.w, img.h);
            }
            self.video = true;
            return None;
        }
        if self.video {
            // Its shape keeps changing, or video was disabled.
            self.leave_video(now);
        }

        let moving = self.keeps_moving(now, win_area);
        Some(rects.iter().map(|&r| self.plan_region(net, img, r, moving)).collect())
    }

    /// Has part of the window been changing all the time, lately? (If it's a
    /// big part, the window is `busy`, and goes as video.)
    fn keeps_moving(&self, now: Instant, win_area: f32) -> bool {
        let lately = self.history.iter().filter(|(t, _)| now - *t <= CHANGE_HISTORY);
        let (changes, share) = lately.fold((0, 0.0), |(n, sum), (_, f)| (n + 1, sum + f));
        changes >= MOVING_CHANGES && share * win_area >= MOVING_PIXELS
    }

    fn plan_region(&self, net: &Net, img: &Image, rect: R, moving: bool) -> Plan {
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
        let min_area = if moving && prefs.quality != Quality::Best { f32::min(min_area, MIN_MOVING) } else { min_area };
        if area >= min_area && region_opaque() {
            jpeg(q)
        } else {
            lossless(if matches!(prefs.quality, Quality::Balanced | Quality::Low) { 0.0 } else { budget })
        }
    }

    /// Whether this window's video is to be HEVC: where the browser decodes
    /// it and the GPU encodes (encoder.rs falls back to H.264 if it can't).
    /// Automatically only for games and videos (`game`), where it saves the
    /// most; ordinary windows move by scrolling, which some GPUs' HEVC
    /// encoders follow worse than H.264 (see config.rs, `VideoCodec`).
    pub fn hevc(net: &Net, game: bool) -> bool {
        let wanted = match net.codec(game) {
            VideoCodec::H264 => false,
            VideoCodec::Hevc => true,
            VideoCodec::Auto => game,
        };
        wanted && net.caps.hevc && hevc_video(net.prefs.video)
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
        let mut kbps = want.min(net.budget_for(game) * if game { 0.75 } else { 0.5 });
        let cap = net.max_kbps(game);
        if cap > 0 {
            kbps = kbps.min(cap as f64 * 0.8);
        }
        kbps.clamp(500.0, MAX_VIDEO_KBPS) as u32
    }

    pub fn leave_video(&mut self, now: Instant) {
        self.video = false;
        self.quiet = 0;
        self.video_left = Some(now);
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
        // Nor than its cap, which games can have one of, or none.
        net.games.max_kbps = Some(20_000);
        assert_eq!((mbit(&net, true), mbit(&net, false)), (15, 5));
        net.games.max_kbps = Some(0);
        assert_eq!((mbit(&net, true), mbit(&net, false)), (30, 5));
    }

    #[test]
    fn games_go_by_their_own_settings_where_they_have_them() {
        let mut net = Net::new(StreamConfig::default());
        net.caps.hevc = true;
        let used = |net: &Net, game| (net.max_fps(game), WinStream::hevc(net, game));
        assert_eq!((used(&net, false), used(&net, true)), ((60, false), (60, true)));
        net.games = crate::config::Games { max_fps: Some(120), codec: Some(VideoCodec::H264), ..Default::default() };
        assert_eq!((used(&net, false), used(&net, true)), ((60, false), (120, false)));
        assert!(net.in_flight(true) >= net.in_flight(false), "more of them fit in a round trip");
        // The page's share is held to what still makes a picture.
        for (asked, used) in [(None, 1.0), (Some(0.5), 0.5), (Some(0.0), 0.25), (Some(3.0), 1.0), (Some(f64::NAN), 1.0)] {
            net.games.resolution = asked;
            assert_eq!(net.full_screen_share(), used, "{asked:?}");
        }
    }

    #[test]
    fn a_film_on_a_slow_link_counts_as_busy() {
        let ms = Duration::from_millis;
        // Stills so big that each takes 700 ms to get through.
        let busy = |prefer, round_trip| {
            let (mut w, mut now) = (WinStream::default(), Instant::now());
            let mut net = Net::new(StreamConfig::default());
            net.on_ack(now, 100, 100, Duration::ZERO, now + round_trip);
            for _ in 0..12 {
                now += ms(700);
                w.note_change(now, 1.0, round_trip);
            }
            w.busy(now, prefer, Content::Unknown, &net)
        };
        for prefer in [Prefer::Smoothness, Prefer::Balanced, Prefer::Sharpness] {
            assert!(busy(prefer, ms(700)), "{prefer:?}");
            assert!(!busy(prefer, ms(10)), "on a fast one it's a slide show ({prefer:?})");
        }
    }

    #[test]
    fn with_sharpness_a_link_that_stills_fill_gets_video_soon() {
        let ms = Duration::from_millis;
        // After how many big changes, 16 ms apart, it goes as video. Each
        // is a still of 1 MB until then, and none gets through meanwhile.
        let stills = |kbps| {
            let (mut w, mut now) = (WinStream::default(), Instant::now());
            let mut net = Net::new(StreamConfig { prefer: Prefer::Sharpness, ..Default::default() });
            net.bw_kbps = kbps;
            (1..60).find(|&seq| {
                now += ms(16);
                w.note_change(now, 1.0, ms(10));
                w.sent.push_back((seq, now, 1_000_000));
                w.busy(now, Prefer::Sharpness, Content::Unknown, &net)
            })
        };
        assert_eq!(stills(15_000.0), Some(2));
        assert_eq!(stills(50_000.0), Some(2));
        assert_eq!(stills(2_000_000.0), Some(10), "one that carries them: lasting motion only");
    }

    #[test]
    fn a_window_whose_app_is_held_up_hasnt_settled() {
        let ms = Duration::from_millis;
        let (mut w, start) = (WinStream::default(), Instant::now());
        w.note_change(start, 1.0, ms(10));
        assert!(!w.has_settled(ms(250), start + ms(200)));
        assert!(w.has_settled(ms(250), start + ms(300)));
        w.hold_app(start);
        assert!(!w.has_settled(ms(250), start + ms(2000)), "it can't draw");
        w.called_back(start + ms(2000), 60);
        assert!(!w.has_settled(ms(250), start + ms(2100)), "it's about to");
        assert!(w.has_settled(ms(250), start + ms(2300)));
        // One that may always draw, and draws the same: it has.
        w.called_back(start + ms(2290), 60);
        assert!(w.has_settled(ms(250), start + ms(2300)));
    }

    #[test]
    fn a_small_video_in_a_page_is_lossy_until_it_stops() {
        let ms = Duration::from_millis;
        let page = Image { w: 1600, h: 900, px: vec![255; 1600 * 900 * 4] };
        // What one of `w` × `h`, changing every `every` ms for 2 s, is sent as.
        let sent_as = |quality, w, h, every| {
            let (mut stream, mut now) = (WinStream::default(), Instant::now());
            let mut net = Net::new(StreamConfig { quality, ..Default::default() });
            net.bw_kbps = 500_000.0;
            let mut last = None;
            for _ in 0..2000 / every {
                now += ms(every);
                last = stream.plan(&net, &page, &[R::new(100, 100, w, h)], Content::Unknown, now);
            }
            last.expect("not video")[0].codec
        };
        assert_eq!(sent_as(Quality::Auto, 480, 270, 33), Codec::Jpeg);
        assert_eq!(sent_as(Quality::Auto, 480, 270, 200), Codec::Png, "now and then");
        assert_eq!(sent_as(Quality::Auto, 32, 32, 16), Codec::Png, "a spinner");
        assert_eq!(sent_as(Quality::Best, 480, 270, 33), Codec::Png, "always lossless");
    }

    #[test]
    fn a_slow_link_gets_small_pieces() {
        let (mut stream, now) = (WinStream::default(), Instant::now());
        stream.lossy.resize(2560, 1440);
        stream.lossy.mark_all(now);
        let mut net = Net::new(StreamConfig::default());
        let whole = R::new(0, 0, 2560, 1440);
        assert_eq!(stream.settled(&net, now), [whole]);
        net.bw_kbps = 8_000.0;
        assert!(matches!(stream.settled(&net, now)[..], [R { x: 0, y: 0, w: 2560, h: 16..80 }]));
    }

    #[test]
    fn the_page_hears_which_parts_to_draw_when_they_change() {
        let (mut stream, mut now) = (WinStream::default(), Instant::now());
        let mut net = Net::new(StreamConfig::default());
        net.caps.parts = true;
        let video = R::new(64, 64, 320, 160);
        stream.lossy.resize(1000, 500);
        assert_eq!(stream.news_of_parts(&net, now), None, "all of it, as the page takes it to be");
        stream.need_key = false;
        now += Duration::from_secs(1);
        stream.lossy.mark(video, now);
        while let [r, ..] = stream.settled_parts(&net, now)[..] {
            stream.lossy.sent_exactly(r, now);
        }
        assert_eq!(stream.news_of_parts(&net, now), Some(Some(vec![video])));
        assert_eq!(stream.news_of_parts(&net, now), None);
        stream.need_key = true;
        assert_eq!(stream.news_of_parts(&net, now), Some(None), "a page that lost its picture");
        net.caps.parts = false;
        assert!(stream.settled_parts(&net, now + Duration::from_secs(9)).is_empty(), "a page that can't");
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
