//! What the connection to the browser can carry: its bandwidth, its latency,
//! and whether data is queuing up on it.
//!
//! Bandwidth is estimated from acknowledgements. The link's capacity is
//! the best recent delivery rate of big frames (their bytes over the time
//! they took beyond the base latency). A low estimate makes every frame too
//! small to measure, so it would stay low: then it's raised step by step,
//! while what it allows is used and gets through without queuing.
//! Data is queuing when round trips exceed the base latency by more than a
//! frame's own size explains, for a while (Wi-Fi's brief spikes don't
//! count); then frames slow down and get smaller until the queue drains.
//! Only with enough of our data on its way to make one, though: an answer
//! to next to nothing is late for another reason (Wi-Fi naps between
//! packets, up to 100 ms).
//!
//! Some links answer unevenly by themselves: mobile data's radio waits for
//! its turn and sends in bursts, hundreds of milliseconds late at times.
//! That delay isn't a queue of ours, nor slow transmission: how much of it
//! the link has is measured with the pings (they go out with nothing of ours
//! on the way) and left out of both (`spread`). Without that, a train's
//! 20 Mbit/s looked like 1, and was used as if it were.
//!
//! The estimate follows a link's good moments, and Wi-Fi has others. So what
//! got through when data queued is remembered too, and planned with until it
//! has slowly risen out of the way (`Ceiling`); without it the bitrate went
//! right back up and the queue came back, every few seconds. Except when
//! data had only just begun to flow: TCP starts slowly, and what queues then
//! says little about the link. Such a ceiling is a guess, and goes as soon as
//! a window's share of it gets through without a queue.

use std::collections::VecDeque;
use std::time::{Duration, Instant};

use serde::Deserialize;

use crate::config::{Games, Stream as StreamConfig, VideoCodec};
use crate::picture::video;

// Tuning of the estimate. Each value is a trade-off found by trying it on
// real links; the note says which way.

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
/// Without a sample for this long, the estimate is raised by this much a
/// second...
const NO_SAMPLE: Duration = Duration::from_secs(2);
const RAISE: f64 = 0.2;
/// ...if at least this share of it got through in the last second (a video
/// gets half of it, and rarely uses all of that), and up to this (kbit/s):
/// beyond, pictures are good anyway.
const USED: f64 = 0.2;
const RAISE_TO: f64 = 50_000.0;
/// How much later than the base latency the link answers by itself: this
/// share of pings come sooner (a high one, so a mobile link's usual swings
/// are in it, but not its worst moments, which may be a queue)...
const SPREAD_SHARE: f64 = 0.75;
/// ...once there are this many in the last `SPREAD_WINDOW` (a ping goes
/// out quiet now and then only, with video on the way).
const SPREAD_PINGS: usize = 6;
const SPREAD_WINDOW: Duration = Duration::from_secs(30);
/// The most frames a window may have on their way: a round trip's worth at
/// 60 a second over mobile data (300 ms). Their size follows the bandwidth
/// estimate, so this doesn't fill a slow link. (It was 8: on a train, a
/// third of a second's frames, and the frame rate fell with every swing.)
const MOST_IN_FLIGHT: u32 = 30;
/// How often the base latency is measured with a message of its own.
const PROBE_EVERY: Duration = Duration::from_millis(500);
/// The base latency assumed before the first frame comes back.
const INITIAL_MIN_RTT: Duration = Duration::from_millis(20);
/// A queue longer than this (or than the base latency) that lasts
/// `CONGESTION_HOLD` is congestion, not one late frame.
const QUEUE_LIMIT: Duration = Duration::from_millis(30);
const CONGESTION_HOLD: Duration = Duration::from_millis(150);
/// A queue is ours only if even the least of the last this long is one: a
/// radio's swings come and go within it.
const QUEUE_WINDOW: Duration = Duration::from_millis(500);
/// With fewer bytes on their way, a late answer isn't a queue of ours. (Not
/// more: on a slow link frames are small, and a few of them are a queue.)
const QUEUE_BYTES: usize = 16_000;
/// Once congested, only throughput samples this recent still count.
const CONGESTED_RATE_WINDOW: Duration = Duration::from_secs(1);

/// The ceiling starts at this share of what got through while data queued...
const CEILING_SHARE: f64 = 0.85;
/// ...and rises by this much a second: back where it failed after some 5 s.
/// Half as fast each time it fails there again, down to the second value:
/// each try may cost a stutter, but a link that got better should be found
/// out.
const CEILING_RISE: f64 = 0.04;
const CEILING_SLOWEST: f64 = 0.005;
/// "There" is where at least this share of what got through then does now.
/// Data that queues with less, or before the ceiling is back, is no try that
/// failed but a link that got slower: in a bad spell it does so many times in
/// a few seconds. (When each counted, the picture stayed poor for minutes
/// after.)
const CEILING_THERE: f64 = 0.7;
/// Once this much more gets through than when it failed, the link is better
/// than it was, and the tries are forgotten.
const CEILING_PROVEN: f64 = 1.1;
/// What got through is counted over this long...
const DELIVERED_WINDOW: Duration = Duration::from_secs(1);
/// ...or since data last began to flow, if that's less, but at least this:
/// what arrives together says little about how long it took. (A scroll that
/// began 0.4 s ago has had 0.4 s to send: counted over a second, 25 Mbit/s
/// looked like 10, and one choke then blurred half a minute of scrolling.)
const DELIVERED_LEAST: Duration = Duration::from_millis(250);
/// A ceiling rises while nothing is sent too, for up to this long: what it
/// was learned from gets old. (After a longer pause it's tried soon enough.)
const CEILING_RESTS: Duration = Duration::from_secs(10);
/// TCP is up to speed this long after data began to flow: some ten round
/// trips of a slow link, each with up to twice as much as the last.
const STARTING: Duration = Duration::from_secs(2);
/// Such a guess goes once this share of it gets through for a second without
/// a queue: about what a window may use of it (half, see `video_kbps`). All
/// of it, and scrolling could never prove it wrong.
const GUESS_USED: f64 = 0.4;
/// What got through counts this much less with each second.
const CARRIED_FADES: f64 = 0.1;

/// What the browser can decode (sent in its `caps` message).
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Caps {
    #[serde(default)]
    pub h264: bool,
    #[serde(default)]
    pub hevc: bool,
    #[serde(default)]
    pub webp: bool,
    /// Applies a window's shape to its video (shape.rs).
    #[serde(default)]
    pub shape: bool,
    /// Draws only the parts of a video frame it's told to (lossy.rs).
    #[serde(default)]
    pub parts: bool,
}

/// What the link proved to carry, for as long as it counts.
struct Ceiling {
    kbps: f64,
    /// Data had only just begun to flow (`STARTING`).
    guess: bool,
}

/// The least of its pixels a game can be sent with, each way (as the
/// general resolution: less is no picture).
const LEAST_SHARE: f64 = 0.25;

/// The page is told which encoder is in use until there was no video for this
/// long: longer than the pauses of a game or a video that go unnoticed.
const ENCODER_KNOWN: Duration = Duration::from_secs(3);

/// Connection-wide bandwidth estimate and the browser's preferences.
pub struct Net {
    pub prefs: StreamConfig,
    /// What's different for games (see `config::Games`).
    pub games: Games,
    /// What encoded the last video sent, and when: not always the encoder
    /// that's set, which may not work here.
    encoder: Option<(video::Kind, Instant)>,
    pub caps: Caps,
    /// Estimated link capacity, kbit/s.
    pub bw_kbps: f64,
    /// Round-trip samples of the last 10 s; their minimum is the link's
    /// base latency.
    rtts: VecDeque<(Instant, Duration)>,
    min_rtt: Duration,
    rtt: Duration,
    /// The round trips of the last 30 s of pings that went out with nothing
    /// of ours on the way, and how much later than the base latency the link
    /// answers by itself (`SPREAD_SHARE`).
    pings: VecDeque<(Instant, Duration)>,
    spread: Duration,
    /// Delivery rates of big frames (kbit/s) over the last 10 s: the best
    /// is the capacity.
    rates: VecDeque<(Instant, f64)>,
    last_sample: Option<Instant>,
    /// Bytes acknowledged in the last second, and when.
    acked: VecDeque<(Instant, usize)>,
    last_ack: Option<Instant>,
    /// The latest "ping": its number, when it went out, and whether it went
    /// out with next to nothing of ours on the way (then only the link
    /// itself is in its round trip).
    ping: (u32, Option<Instant>, bool),
    /// When the browser last answered one (shells with a client library from
    /// before don't).
    ponged: Option<Instant>,
    /// Smoothed queuing delay: round trip beyond the base latency and the
    /// frame's own transmission time.
    queue: Duration,
    /// Its samples of the last `QUEUE_WINDOW` (unsmoothed), and the least.
    queued: VecDeque<(Instant, Duration)>,
    floor: Duration,
    congested_since: Option<Instant>,
    pub congested: bool,
    ceiling: Option<Ceiling>,
    /// How fast ceilings rise (a share a second), and what got through when
    /// data last queued (0: it hasn't, or more has since). They outlast the
    /// ceiling: one that has risen out of the way was a try too.
    rise: f64,
    failed: f64,
    /// The latest answer that spoke of a queue.
    queued_at: Option<Instant>,
    /// When the first of the frames went out that have kept the link busy
    /// since, and whether the last answer left nothing on the way.
    began: Option<Instant>,
    emptied: bool,
    /// Since when there's been enough on the way to try the link.
    flowing: Option<Instant>,
    /// The most that got through in a second lately (kbit/s), forgotten
    /// slowly: one second alone may have been an unlucky one.
    carried: f64,
}

impl Net {
    pub fn new(prefs: StreamConfig) -> Net {
        Net {
            prefs,
            games: Games::default(),
            encoder: None,
            caps: Caps::default(),
            bw_kbps: 50_000.0,
            rtts: VecDeque::new(),
            min_rtt: INITIAL_MIN_RTT,
            rtt: Duration::ZERO,
            pings: VecDeque::new(),
            spread: Duration::ZERO,
            rates: VecDeque::new(),
            last_sample: None,
            acked: VecDeque::new(),
            last_ack: None,
            ping: (0, None, false),
            ponged: None,
            queue: Duration::ZERO,
            queued: VecDeque::new(),
            floor: Duration::ZERO,
            congested_since: None,
            congested: false,
            ceiling: None,
            rise: CEILING_RISE,
            failed: 0.0,
            queued_at: None,
            began: None,
            emptied: true,
            flowing: None,
            carried: 0.0,
        }
    }

    /// Time to measure the base latency again: the number to send in a
    /// "ping". It goes out just before a frame, when the frames before have
    /// arrived, so it measures the link and not what's on it. (A frame's
    /// own round trip includes its transmission: with only big frames, as a
    /// game's, the link would look slower to answer and faster to carry.)
    /// `on_the_way`: the bytes of every window's unacknowledged frames.
    pub fn probe(&mut self, now: Instant, on_the_way: usize) -> Option<u32> {
        if self.ping.1.is_some_and(|t| now - t < PROBE_EVERY) {
            return None;
        }
        self.ping = (self.ping.0.wrapping_add(1), Some(now), on_the_way < QUEUE_BYTES);
        Some(self.ping.0)
    }

    /// The browser answered a ping.
    pub fn on_pong(&mut self, n: u32, now: Instant) {
        if let (last, Some(sent), quiet) = self.ping
            && last == n {
            self.ponged = Some(now);
            let rtt = now.saturating_duration_since(sent);
            self.note_rtt(now, rtt);
            if quiet {
                self.pings.push_back((now, rtt));
            }
            while self.pings.front().is_some_and(|(t, _)| now - *t > SPREAD_WINDOW) {
                self.pings.pop_front();
            }
            // (Too few, with video on the way all the time: as it was.)
            if self.pings.len() >= SPREAD_PINGS {
                let mut late: Vec<Duration> = self.pings.iter().map(|(_, r)| r.saturating_sub(self.min_rtt)).collect();
                late.sort();
                self.spread = late[((late.len() - 1) as f64 * SPREAD_SHARE) as usize];
            }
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
    /// `on_the_way`: the bytes of every window's unacknowledged frames, this
    /// one's included.
    pub fn on_ack(&mut self, sent: Instant, bytes: usize, on_the_way: usize, held: Duration, now: Instant) {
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
        // links looked slow. (Only if the base latency is known for itself,
        // and the link answers evenly: on one that doesn't, a frame that
        // came at a good moment says nothing. Counted, one such took a
        // train's 20 Mbit/s for 130, and 8 MB went out at once.)
        let base_known = self.ponged.is_some_and(|t| now.saturating_duration_since(t) < RTT_WINDOW);
        let at_once = base_known && self.spread < QUEUE_LIMIT / 2;
        let sample = bytes >= MIN_SAMPLE_BYTES && (at_once || beyond >= MIN_SAMPLE_DELAY);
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
        if self.emptied {
            self.began = Some(sent);
        }
        self.emptied = on_the_way <= bytes;
        let delivered = self.delivered(now, bytes);
        let since = self.last_ack.replace(now).map_or(Duration::ZERO, |t| now.saturating_duration_since(t));
        let unmeasured = self.last_sample.is_none_or(|t| now.saturating_duration_since(t) > NO_SAMPLE);
        // (No queue: not even the least of late answers is one. A radio's
        // swings make most answers late.)
        if unmeasured && !self.congested && self.ceiling.is_none() && self.floor < QUEUE_LIMIT / 2 && self.bw_kbps < RAISE_TO && delivered >= self.bw_kbps * USED {
            self.bw_kbps = (self.bw_kbps * (1.0 + RAISE * since.as_secs_f64().min(1.0))).min(RAISE_TO);
        }
        self.carried = delivered.max(self.carried * (1.0 - CARRIED_FADES * since.as_secs_f64().min(1.0)));
        // What got through, it carries. (A link that answers unevenly makes
        // frames late, and so their samples low.)
        if !self.congested {
            self.bw_kbps = self.bw_kbps.max(self.carried);
        }
        // More got through in the last second, all without a queue.
        let clear = self.queued_at.is_some_and(|t| now.saturating_duration_since(t) > DELIVERED_WINDOW);
        if clear && delivered > self.failed * CEILING_PROVEN {
            (self.rise, self.failed) = (CEILING_RISE, 0.0);
        }
        if let Some(c) = self.ceiling.as_mut().filter(|_| !self.congested) {
            c.kbps *= 1.0 + self.rise * since.min(CEILING_RESTS).as_secs_f64();
            let wrong = c.guess && clear && delivered > c.kbps * GUESS_USED;
            if wrong || c.kbps > self.bw_kbps {
                self.ceiling = None;
            }
        }
        // Queuing: what's left after the frame's own transmission time, and
        // how late the link answers by itself.
        let own = Duration::from_secs_f64(bytes as f64 * 8.0 / (self.bw_kbps * 1000.0));
        let q = if on_the_way < QUEUE_BYTES { Duration::ZERO } else { beyond.saturating_sub(own + self.spread) };
        self.queue = self.queue.mul_f64(0.75) + q.mul_f64(0.25);
        // The least of it lately: a queue of ours delays every frame, while
        // a radio's swings come and go.
        self.queued.push_back((now, q));
        while self.queued.front().is_some_and(|(t, _)| now.saturating_duration_since(*t) > QUEUE_WINDOW) {
            self.queued.pop_front();
        }
        self.floor = self.queued.iter().map(|(_, q)| *q).min().unwrap_or(q);
        let floor = self.floor;
        if on_the_way < QUEUE_BYTES {
            self.flowing = None;
        }
        let flowing = *self.flowing.get_or_insert(now);
        // A lasting queue (not one late frame, nor a radio's swing) is
        // congestion.
        let limit = QUEUE_LIMIT.max(self.min_rtt);
        if floor > limit / 2 {
            let since = *self.congested_since.get_or_insert(now);
            if !self.congested && now - since >= CONGESTION_HOLD {
                self.congested = true;
                // The link carries less than it did: measure afresh.
                self.rates.retain(|(t, _)| now - *t < CONGESTED_RATE_WINDOW);
                // What gets through while data queues is what it carries.
                if self.rates.is_empty() {
                    self.bw_kbps = delivered.clamp(1_000.0, self.bw_kbps.max(1_000.0));
                }
                if delivered < self.failed * CEILING_THERE {
                    self.rise = CEILING_RISE;
                } else if self.failed > 0.0 && self.ceiling.as_ref().is_none_or(|c| c.kbps >= self.failed) {
                    self.rise = (self.rise / 2.0).max(CEILING_SLOWEST);
                }
                self.failed = self.carried;
                let guess = now.saturating_duration_since(flowing) < STARTING;
                self.ceiling = Some(Ceiling { kbps: (self.carried * CEILING_SHARE).max(1_000.0), guess });
                // (Seldom, and what a poor picture is most often about.)
                tracing::debug!(
                    "data queues on the link: {:.0} kbit/s got through lately, at most {:.0} before; estimate {:.0}, planning with {:.0} at most{}",
                    delivered, self.carried, self.bw_kbps, self.carried * CEILING_SHARE,
                    if guess { " (a guess: it has only just begun)" } else { "" },
                );
            }
        } else if floor < limit / 4 {
            self.congested_since = None;
            self.congested = false;
        }
        if self.congested || floor >= limit / 4 {
            self.queued_at = Some(now);
        }
    }

    /// How fast data got through in the last second, or since it began to
    /// flow (`DELIVERED_LEAST`), kbit/s, with these `bytes` now.
    fn delivered(&mut self, now: Instant, bytes: usize) -> f64 {
        self.acked.push_back((now, bytes));
        while self.acked.front().is_some_and(|(t, _)| now.saturating_duration_since(*t) > DELIVERED_WINDOW) {
            self.acked.pop_front();
        }
        // (The first of it took a round trip to be answered at all.)
        let flowed = self.began.map_or(DELIVERED_WINDOW, |t| now.saturating_duration_since(t + self.min_rtt));
        let over = flowed.clamp(DELIVERED_LEAST, DELIVERED_WINDOW);
        let recent = self.acked.iter().filter(|(t, _)| now.saturating_duration_since(*t) <= over);
        recent.map(|a| a.1).sum::<usize>() as f64 * 8.0 / 1000.0 / over.as_secs_f64()
    }

    /// Nothing is on its way to the browser: no queue either. (Otherwise
    /// only the next acknowledgement would tell, and with every window still
    /// there's none.)
    pub fn idle(&mut self) {
        self.queue = Duration::ZERO;
        self.queued.clear();
        self.floor = Duration::ZERO;
        self.congested_since = None;
        self.congested = false;
    }

    /// The usual round trip lately, with the frames themselves in it.
    pub fn round_trip(&self) -> Duration {
        self.rtt
    }

    /// Bandwidth to plan with: the estimate, within the user's cap.
    pub fn budget_kbps(&self) -> f64 {
        self.budget_for(false)
    }

    /// The same for a `game`, which may have a cap of its own.
    pub fn budget_for(&self, game: bool) -> f64 {
        // While data is queuing, plan with less than the link carried.
        let bw = if self.congested { self.bw_kbps * 0.6 } else { self.bw_kbps };
        let bw = self.ceiling.as_ref().map_or(bw, |c| bw.min(c.kbps));
        match self.max_kbps(game) {
            0 => bw,
            cap => bw.min(cap as f64),
        }
    }

    /// The bandwidth cap of a window (0: none); `game`: it's full screen,
    /// or says it shows a game or a video.
    pub fn max_kbps(&self, game: bool) -> u32 {
        self.games.max_kbps.filter(|_| game).unwrap_or(self.prefs.max_kbps)
    }

    /// The frame rate cap of a window.
    pub fn max_fps(&self, game: bool) -> u32 {
        self.games.max_fps.filter(|_| game).unwrap_or(self.prefs.max_fps)
    }

    pub fn codec(&self, game: bool) -> VideoCodec {
        self.games.codec.filter(|_| game).unwrap_or(self.prefs.codec)
    }

    /// The share of its pixels a full-screen window is sent with.
    pub fn full_screen_share(&self) -> f64 {
        self.games.resolution.filter(|r| r.is_finite()).map_or(1.0, |r| r.clamp(LEAST_SHARE, 1.0))
    }

    /// Frames a window may have in flight: one round trip's worth at the
    /// frame rate cap, plus one.
    /// While data is queuing, only the minimum, so the queue drains.
    pub fn in_flight(&self, game: bool) -> u32 {
        if self.congested {
            return 2;
        }
        // The round trip as it is (with Wi-Fi's ups and downs), not its
        // best case: sized from the minimum, apps often waited for an
        // acknowledgement before drawing on, and scrolling stuttered.
        let frame = 1.0 / self.max_fps(game).max(1) as f64;
        let rtt = self.rtt.max(self.min_rtt).as_secs_f64() * 1.5;
        ((rtt / frame).ceil() as u32 + 1).clamp(3, MOST_IN_FLIGHT)
    }

    /// Video went out that `kind` encoded.
    pub fn encoded_by(&mut self, kind: video::Kind) {
        self.encoder = Some((kind, Instant::now()));
    }

    pub fn stats(&self) -> serde_json::Value {
        serde_json::json!({
            "bw_kbps": self.bw_kbps.round(),
            "rtt_ms": self.rtt.as_secs_f64() * 1000.0,
            "min_rtt_ms": self.min_rtt.as_secs_f64() * 1000.0,
            "congested": self.congested,
            "queue_ms": self.queue.as_secs_f64() * 1000.0,
            // How much later than its best the link answers by itself, and
            // the most that got through in a second lately: what the page
            // says about the connection.
            "spread_ms": self.spread.as_secs_f64() * 1000.0,
            "carried_kbps": self.carried.round(),
            // The settings in effect, for the settings page.
            "prefs": self.prefs,
            "games": self.games,
            "encoder": self.encoder.filter(|(_, at)| at.elapsed() < ENCODER_KNOWN).map(|(kind, _)| kind),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::picture::bitrate::Bitrate;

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
        let mut arrivals = Vec::new();
        for i in 0..480u32 {
            let sent = start + frame * i;
            let go = free.max(sent);
            if let Some(n) = net.probe(sent, arrivals.iter().filter(|t| **t > sent).count() * bytes) {
                net.on_pong(n, go + base);
            }
            free = go + carry(bytes);
            let delay = if late > 0 && i % late == 0 { Duration::from_millis(6) } else { Duration::ZERO };
            let arrives = free + base + delay;
            arrivals.push(arrives);
            let on_the_way = arrivals.iter().filter(|t| **t > sent).count() * bytes;
            net.on_ack(sent, bytes, on_the_way, Duration::ZERO, arrives);
        }
        net
    }

    #[test]
    fn a_napping_radio_is_no_congestion() {
        // A clock's window, over Wi-Fi: a little every 400 ms, answered
        // whenever the radio wakes up.
        let mut net = Net::new(StreamConfig::default());
        let start = Instant::now();
        for i in 0..60u32 {
            let sent = start + Duration::from_millis(400) * i;
            let late = Duration::from_millis(3 + (i as u64 * 37) % 100);
            net.on_ack(sent, 300, 300, Duration::ZERO, sent + late);
            assert!(!net.congested, "after {i}");
        }
    }

    #[test]
    fn an_estimate_that_is_too_low_recovers() {
        // A video that uses the half it's given, over 8 Mbit/s.
        let mut net = Net::new(StreamConfig::default());
        net.bw_kbps = 1_000.0;
        let (start, frame, base) = (Instant::now(), Duration::from_secs(1) / 60, Duration::from_millis(80));
        let (mut free, mut arrivals, mut highest) = (start, VecDeque::<(Instant, usize)>::new(), 0f64);
        for i in 0..3600u32 {
            let sent = start + frame * i;
            while arrivals.front().is_some_and(|a| a.0 <= sent) {
                arrivals.pop_front();
            }
            if let Some(n) = net.probe(sent, arrivals.iter().map(|a| a.1).sum()) {
                net.on_pong(n, free.max(sent) + base);
            }
            let bytes = (net.budget_kbps() * 0.5 * 1000.0 / 60.0 / 8.0) as usize;
            free = free.max(sent) + Duration::from_secs_f64(bytes as f64 * 8.0 / 8_000_000.0);
            arrivals.push_back((free + base, bytes));
            while arrivals.front().is_some_and(|a| a.0 <= sent) {
                arrivals.pop_front();
            }
            let on_the_way = arrivals.iter().map(|a| a.1).sum();
            net.on_ack(sent, bytes, on_the_way, Duration::ZERO, free + base);
            highest = highest.max(net.bw_kbps);
            if i > 1200 {
                assert!(net.bw_kbps > 5_000.0, "{} kbit/s after {i}", net.bw_kbps);
            }
        }
        assert!(highest < 24_000.0, "{highest} kbit/s");
    }

    #[test]
    fn a_small_video_can_still_congest_a_slow_link() {
        let net = net_after(2_000.0, 40, 3_000.0, 0);
        assert!(net.congested);
    }

    #[test]
    fn congestion_ends_with_the_traffic() {
        let mut net = net_after(20_000.0, 10, 30_000.0, 0);
        assert!(net.congested);
        net.idle();
        assert!(!net.congested);
    }

    /// When `bytes` sent at `at` (µs) are through, on Wi-Fi as it often is:
    /// 150 Mbit/s, and 70 for a second and a half of every five.
    fn uneven(at: u64, bytes: usize) -> u64 {
        let mbit = if at % 5_000_000 < 3_500_000 { 150 } else { 70 };
        at + bytes as u64 * 8 / mbit
    }

    #[test]
    fn an_uneven_link_isnt_choked_again_and_again() {
        // A game's video that uses what it's given, for a minute.
        let mut net = Net::new(StreamConfig::default());
        let (start, base) = (Instant::now(), Duration::from_millis(4));
        let (mut free, mut acks) = (0, VecDeque::<(Instant, Instant, usize)>::new());
        let (mut late, mut given) = (0, 0.0);
        for i in 0..3600u64 {
            let now = i * 16_667;
            let sent = start + Duration::from_micros(now);
            while let Some((at, s, bytes)) = acks.front().copied().filter(|a| a.0 <= sent) {
                let on_the_way = acks.iter().map(|a| a.2).sum();
                acks.pop_front();
                net.on_ack(s, bytes, on_the_way, Duration::ZERO, at);
            }
            if let Some(n) = net.probe(sent, acks.iter().map(|a| a.2).sum()) {
                net.on_pong(n, sent + base);
            }
            let kbps = net.budget_kbps() * 0.75;
            let bytes = (kbps * 1000.0 / 60.0 / 8.0) as usize;
            free = uneven(now.max(free), bytes);
            acks.push_back((start + Duration::from_micros(free) + base, sent, bytes));
            if i >= 600 {
                late += net.congested as u32;
                given += kbps / 3000.0;
            }
        }
        println!("congested for {late} of 3000 frames, {given:.0} kbit/s");
        assert!(late < 150, "congested for {late} of 3000 frames");
        assert!(given > 40_000.0, "{given} kbit/s of 70,000 at worst");
    }

    /// Up to 300 ms more, unevenly, as mobile data gives (the radio waits
    /// for its turn and sends in bursts): the same for packets that go out
    /// together, never out of order.
    fn radio(at: u64) -> u64 {
        let slot = at / 40_000;
        let r = (slot.wrapping_mul(2_654_435_761) >> 7) % 1000;
        // Mostly little, now and then a lot.
        r * r * r / 1_000_000 * 300
    }

    #[test]
    fn a_link_that_answers_unevenly_isnt_taken_for_a_slow_one() {
        // A video that uses what it's given, for a minute, over mobile data
        // on a train: 20 Mbit/s, 80 ms there and back, and the radio's delay.
        let mut net = Net::new(StreamConfig::default());
        let (start, base) = (Instant::now(), 80_000u64);
        let (mut free, mut last, mut acks) = (0u64, 0u64, VecDeque::<(Instant, Instant, usize)>::new());
        let (mut congested, mut given) = (0, 0.0);
        for i in 0..3600u64 {
            let now = i * 16_667;
            let sent = start + Duration::from_micros(now);
            while let Some((at, s, bytes)) = acks.front().copied().filter(|a| a.0 <= sent) {
                let on_the_way = acks.iter().map(|a| a.2).sum();
                acks.pop_front();
                net.on_ack(s, bytes, on_the_way, Duration::ZERO, at);
            }
            if let Some(n) = net.probe(sent, acks.iter().map(|a| a.2).sum()) {
                let back = (now + base + radio(now)).max(last);
                net.on_pong(n, start + Duration::from_micros(back));
            }
            let kbps = net.budget_kbps() * 0.75;
            let bytes = (kbps * 1000.0 / 60.0 / 8.0) as usize;
            free = now.max(free) + bytes as u64 * 8 / 20;
            last = (free + base + radio(free)).max(last);
            acks.push_back((start + Duration::from_micros(last), sent, bytes));
            if i >= 600 {
                congested += net.congested as u32;
                given += kbps / 3000.0;
            }
        }
        println!("congested for {congested} of 3000 frames, {given:.0} kbit/s");
        assert!(congested < 300, "congested for {congested} of 3000 frames");
        assert!(given > 6_000.0, "{given:.0} kbit/s of 20,000");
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
    fn a_connection_that_starts_slowly_isnt_a_slow_link() {
        // A game's video over 30 Mbit/s, 40 ms there and back, on a new
        // connection: TCP sends some 14 kB in the first round trip, and
        // half as much again in each one after. What's sent meanwhile queues.
        let mut net = Net::new(StreamConfig::default());
        let start = Instant::now();
        let bytes = 15_000_000 / 60 / 8;
        let (mut free, mut congested) = (0f64, false);
        let mut arrivals = Vec::new();
        for i in 0..180u32 {
            let at = i as f64 / 60.0;
            let sent = start + Duration::from_secs_f64(at);
            let on_the_way = arrivals.iter().filter(|t| **t > sent).count() * bytes;
            if let Some(n) = net.probe(sent, on_the_way) {
                net.on_pong(n, start + Duration::from_secs_f64(free.max(at) + 0.04));
            }
            free = free.max(at);
            let rate = (14_000.0 * 8.0 / 0.04 * 1.5f64.powf(free / 0.04)).min(30_000_000.0);
            free += bytes as f64 * 8.0 / rate;
            let arrives = start + Duration::from_secs_f64(free + 0.04);
            arrivals.push(arrives);
            net.on_ack(sent, bytes, on_the_way + bytes, Duration::ZERO, arrives);
            congested |= net.congested;
        }
        assert!(congested, "it's to start slowly enough to queue");
        assert!(net.budget_kbps() > 15_000.0, "{} kbit/s after 3 s", net.budget_kbps());
    }

    #[test]
    fn a_link_with_too_much_on_it_is_congested() {
        let net = net_after(20_000.0, 10, 30_000.0, 0);
        assert!(net.congested);
        assert!(net.bw_kbps < 25_000.0, "{} kbit/s", net.bw_kbps);
    }

    /// A game's video that uses what it's given, for `secs`, over a link that
    /// carries `mbit(s)` after so many seconds, 40 ms there and back: what
    /// its encoder was given each second (kbit/s), and for how many frames
    /// data queued.
    fn given(secs: u64, mbit: impl Fn(f64) -> f64) -> (Vec<u32>, u32) {
        given_with(secs, 0.75, |_| true, mbit)
    }

    /// The same for a video that gets `share` of what's planned with, and
    /// only moves when `moves(s)`.
    fn given_with(secs: u64, share: f64, moves: impl Fn(f64) -> bool, mbit: impl Fn(f64) -> f64) -> (Vec<u32>, u32) {
        let mut net = Net::new(StreamConfig::default());
        let (start, base) = (Instant::now(), Duration::from_millis(40));
        let (mut free, mut acks) = (0f64, VecDeque::<(Instant, Instant, usize)>::new());
        let (mut out, mut congested) = (Vec::new(), 0);
        let mut encoder = Bitrate::new((net.budget_kbps() * share) as u32, 60, None, start);
        for i in 0..secs * 60 {
            let now = i as f64 / 60.0;
            let sent = start + Duration::from_secs_f64(now);
            while let Some((at, s, bytes)) = acks.front().copied().filter(|a| a.0 <= sent) {
                let on_the_way = acks.iter().map(|a| a.2).sum();
                acks.pop_front();
                net.on_ack(s, bytes, on_the_way, Duration::ZERO, at);
            }
            if let Some(n) = net.probe(sent, acks.iter().map(|a| a.2).sum()) {
                net.on_pong(n, start + Duration::from_secs_f64(free.max(now)) + base);
            }
            congested += net.congested as u32;
            if i % 60 == 0 {
                out.push(encoder.kbps());
            }
            if !moves(now) || acks.len() >= net.in_flight(true) as usize {
                continue;
            }
            if let Some(kbps) = encoder.change((net.budget_kbps() * share) as u32, false, net.congested, sent) {
                encoder = Bitrate::new(kbps, 60, Some(&encoder), sent);
            }
            let bytes = encoder.kbps() as usize * 1000 / 60 / 8;
            encoder.sent(bytes);
            // In steps of a millisecond, for a link that changes meanwhile.
            let (mut left, mut t) = (bytes as f64 * 8.0, free.max(now));
            while left > 0.0 {
                let step = (left / (mbit(t) * 1e6)).min(0.001);
                left -= step * mbit(t) * 1e6;
                t += step;
            }
            free = t;
            acks.push_back((start + Duration::from_secs_f64(free) + base, sent, bytes));
        }
        (out, congested)
    }

    #[test]
    fn a_bad_spell_is_forgotten_once_its_over() {
        // 30 Mbit/s, but for 15 s it comes and goes, down to nearly nothing
        // (as measured over a VPN). Every halt in it used to count as one
        // more try at going faster that failed: a minute after, the video
        // still had a tenth of the link.
        let (given, _) = given(60, |s| match s {
            s if !(10.0..25.0).contains(&s) => 30.0,
            s if s % 2.5 < 0.5 => 0.3,
            _ => 6.0,
        });
        println!("{given:?}");
        assert!(given[24] < 6_000, "the spell is to be felt");
        assert!(given[56] > 12_000, "{} kbit/s half a minute after", given[56]);
    }

    #[test]
    fn a_link_that_stays_slow_isnt_tried_all_the_time() {
        // (A try is a rise past what the link carries. The time between them
        // grows to about a minute, `CEILING_SLOWEST`, and then stays.)
        let (given, congested) = given(300, |s| if s < 10.0 { 30.0 } else { 5.0 });
        let tries: Vec<usize> = (31..300).filter(|s| given[*s] > 5_000 && given[s - 1] <= 5_000).collect();
        println!("congested for {congested} of 18000 frames, tried at {tries:?} s");
        assert!(congested < 1800, "congested for {congested} of 18000 frames");
        assert!(tries.len() <= 6, "tried at {tries:?} s");
        assert!(tries.windows(3).all(|t| t[2] - t[1] + 10 >= t[1] - t[0]), "tried at {tries:?} s, not ever more rarely");
    }

    #[test]
    fn a_scroll_that_has_just_begun_says_little_about_the_link() {
        // A page scrolled for a second, every five, over 40 Mbit/s; after
        // each pause the link takes a moment to be up to speed again (TCP
        // starts slowly). What got through in "the last second" of a scroll
        // that began 0.4 s ago was taken for all the link carries: half a
        // minute of blurred scrolling after a single choke.
        let (given, _) = given_with(60, 0.5, |s| s % 5.0 < 1.0, |s| if s % 5.0 < 0.4 { 12.0 } else { 40.0 });
        println!("{given:?}");
        assert!(given.iter().all(|k| *k > 5_000), "{given:?}");
        assert!(given[55] > 12_000, "{given:?}");
    }
}
