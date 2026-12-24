//! What a busy window's frames cost, and what they waited for: one line a
//! second in the session's log (at `debug`). session/slow.rs reads the same
//! numbers to say what's slowing the session down.

use std::time::{Duration, Instant};

use crate::picture::encoder::Done;

/// What a busy window's frames cost, logged once a second (at `debug`):
/// how many its app drew and how many went out, and the time each step took.
#[derive(Default)]
pub struct FrameLog {
    pub(super) since: Option<Instant>,
    pub(super) commits: u32,
    pub(super) copy: Duration,
    pub(super) reads: u32,
    pub(super) read: Duration,
    pub(super) encoded: u32,
    pub(super) bytes: usize,
    pub(super) composed: u32,
    pub(super) drawn: u32,
    pub(super) fetched: u32,
    pub(super) compose: Duration,
    pub(super) encode: Duration,
    pub(super) waits: Waits,
}

/// What kept a window's frames from going out, or its app from drawing.
#[derive(Default)]
pub(super) struct Waits {
    pub(super) last_frame: Option<Instant>,
    /// The longest time between two frames.
    pub(super) gap: Duration,
    /// The frame waiting now: since when, and what for.
    pub(super) frame: Option<(Instant, WaitsFor)>,
    pub(super) encoder: Duration,
    pub(super) browser: Duration,
    /// The app isn't told to draw on until the browser catches up.
    pub(super) app: Option<Instant>,
    pub(super) app_total: Duration,
    /// The longest time until the browser said it showed a frame, and how
    /// much of that it spent on the frame itself.
    pub(super) ack: (Duration, Duration),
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

    pub(super) fn end_app(&mut self, now: Instant) {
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

    /// One composed by the GPU is fetched for an encoder that needs it in memory.
    pub fn fetched(&mut self) {
        self.fetched += 1;
    }

    pub(super) fn encoded(&mut self, d: &Done) {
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

    /// Nobody sees the window: its frame waits for nothing but that. (It
    /// counted as waiting for the encoder, for as long as it was hidden.)
    pub fn hidden(&mut self, now: Instant) {
        self.waits.end_frame(now);
        self.waits.end_app(now);
    }

    /// A frame goes out.
    pub(super) fn frame(&mut self, now: Instant) {
        self.waits.end_frame(now);
        if let Some(last) = self.waits.last_frame.replace(now) {
            self.waits.gap = self.waits.gap.max(now.saturating_duration_since(last));
        }
    }

    /// Once a second: the second past.
    pub fn second(&mut self, now: Instant, video: bool) -> Option<Second> {
        let since = *self.since.get_or_insert(now);
        let secs = now.saturating_duration_since(since).as_secs_f64();
        if secs < 1.0 {
            return None;
        }
        let w = self.waits.take(now);
        let next = FrameLog { since: Some(now), waits: std::mem::take(&mut self.waits), ..Default::default() };
        let l = std::mem::replace(self, next);
        let each = |d: Duration, n: u32| d / n.max(1);
        Some(Second {
            secs,
            video,
            drawn: l.commits,
            sent: l.encoded,
            bytes: l.bytes,
            copy: each(l.copy, l.commits),
            read: each(l.read, l.reads),
            reads: l.reads,
            compose: each(l.compose, l.composed),
            by_gpu: l.drawn,
            fetched: l.fetched,
            encode: each(l.encode, l.encoded),
            gap: w.gap,
            encoder: w.encoder,
            browser: w.browser,
            app: w.app_total,
            ack: w.ack,
        })
    }
}

/// A window's second (or a little more: it ends with a frame).
#[derive(Default)]
pub struct Second {
    pub secs: f64,
    /// Sent as video.
    pub video: bool,
    /// Frames the app drew, and those sent.
    pub drawn: u32,
    pub sent: u32,
    pub bytes: usize,
    /// What each frame took: copying it from shared memory, reading it back
    /// from the GPU (`reads` of them), composing (`by_gpu` of them by the
    /// GPU), encoding.
    pub copy: Duration,
    pub read: Duration,
    pub reads: u32,
    pub compose: Duration,
    pub by_gpu: u32,
    /// Those of `by_gpu` that went through memory to the encoder.
    pub fetched: u32,
    pub encode: Duration,
    /// The longest time between two frames sent.
    pub gap: Duration,
    /// How long frames waited for the encoder and for the browser, and the
    /// app for leave to draw on.
    pub encoder: Duration,
    pub browser: Duration,
    pub app: Duration,
    /// The browser's slowest answer, and its own part of that.
    pub ack: (Duration, Duration),
}

impl Second {
    /// Busy enough for a line in the log.
    pub fn busy(&self) -> bool {
        self.drawn.max(self.sent) >= LOG_MIN_FRAMES
    }
}

impl std::fmt::Display for Second {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        let ms = |d: Duration| d.as_secs_f64() * 1000.0;
        write!(
            f,
            "in {:.1} s: {} frames drawn, {} sent ({}), {:.1} Mbit/s; each took {:.1} ms to take, {:.1} to read from the GPU ({} read), {:.1} to compose ({} by the GPU), {:.1} to encode ({} fetched for it); longest gap {:.0} ms; waited {:.0} ms for the encoder, {:.0} for the browser, the app {:.0} to draw on; slowest answer {:.0} ms ({:.0} in the browser)",
            self.secs,
            self.drawn,
            self.sent,
            if self.video { "video" } else { "stills" },
            self.bytes as f64 * 8.0 / self.secs / 1e6,
            ms(self.copy),
            ms(self.read),
            self.reads,
            ms(self.compose),
            self.by_gpu,
            ms(self.encode),
            self.fetched,
            ms(self.gap),
            ms(self.encoder),
            ms(self.browser),
            ms(self.app),
            ms(self.ack.0),
            ms(self.ack.1),
        )
    }
}
