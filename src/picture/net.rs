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
//! The estimate follows a link's good moments, and Wi-Fi has others. So what
//! got through when data queued is remembered too, and planned with until it
//! has slowly risen out of the way (`Ceiling`); without it the bitrate went
//! right back up and the queue came back, every few seconds.

use std::collections::VecDeque;
use std::time::{Duration, Instant};

use serde::Deserialize;

use crate::config::Stream as StreamConfig;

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
/// How often the base latency is measured with a message of its own.
const PROBE_EVERY: Duration = Duration::from_millis(500);
/// The base latency assumed before the first frame comes back.
const INITIAL_MIN_RTT: Duration = Duration::from_millis(20);
/// A queue longer than this (or than the base latency) that lasts
/// `CONGESTION_HOLD` is congestion, not one late frame.
const QUEUE_LIMIT: Duration = Duration::from_millis(30);
const CONGESTION_HOLD: Duration = Duration::from_millis(150);
/// With fewer bytes on their way, a late answer isn't a queue of ours. (Not
/// more: on a slow link frames are small, and a few of them are a queue.)
const QUEUE_BYTES: usize = 16_000;
/// Once congested, only throughput samples this recent still count.
const CONGESTED_RATE_WINDOW: Duration = Duration::from_secs(1);

/// The ceiling starts at this share of what got through while data queued...
const CEILING_SHARE: f64 = 0.85;
/// ...and rises by this much a second: back where it failed after some 5 s.
/// Half as fast each time it fails again, down to the second value: each try
/// may cost a stutter, but a link that got better should be found out.
const CEILING_RISE: f64 = 0.04;
const CEILING_SLOWEST: f64 = 0.005;
/// What got through counts this much less with each second.
const CARRIED_FADES: f64 = 0.1;

/// What the browser can decode (sent in its `caps` message).
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Caps {
    #[serde(default)]
    pub h264: bool,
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
    /// Its rise, as a share a second.
    rise: f64,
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
    /// Bytes acknowledged in the last second, and when.
    acked: VecDeque<(Instant, usize)>,
    last_ack: Option<Instant>,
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
    ceiling: Option<Ceiling>,
    /// The most that got through in a second lately (kbit/s), forgotten
    /// slowly: one second alone may have been an unlucky one.
    carried: f64,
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
            acked: VecDeque::new(),
            last_ack: None,
            ping: (0, None),
            ponged: None,
            queue: Duration::ZERO,
            congested_since: None,
            congested: false,
            ceiling: None,
            carried: 0.0,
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
        let delivered = self.delivered(now, bytes);
        let since = self.last_ack.replace(now).map_or(Duration::ZERO, |t| now.saturating_duration_since(t));
        let unmeasured = self.last_sample.is_none_or(|t| now.saturating_duration_since(t) > NO_SAMPLE);
        if unmeasured && !self.congested && self.ceiling.is_none() && self.queue < QUEUE_LIMIT / 2 && self.bw_kbps < RAISE_TO && delivered >= self.bw_kbps * USED {
            self.bw_kbps = (self.bw_kbps * (1.0 + RAISE * since.as_secs_f64().min(1.0))).min(RAISE_TO);
        }
        self.carried = delivered.max(self.carried * (1.0 - CARRIED_FADES * since.as_secs_f64().min(1.0)));
        if let Some(c) = self.ceiling.as_mut().filter(|_| !self.congested) {
            c.kbps *= 1.0 + c.rise * since.as_secs_f64().min(1.0);
            if c.kbps > self.bw_kbps {
                self.ceiling = None;
            }
        }
        // Queuing: what's left after the frame's own transmission time.
        let own = Duration::from_secs_f64(bytes as f64 * 8.0 / (self.bw_kbps * 1000.0));
        let q = if on_the_way < QUEUE_BYTES { Duration::ZERO } else { beyond.saturating_sub(own) };
        self.queue = self.queue.mul_f64(0.75) + q.mul_f64(0.25);
        // A lasting queue (not one late frame) is congestion.
        let limit = QUEUE_LIMIT.max(self.min_rtt);
        if self.queue > limit {
            let since = *self.congested_since.get_or_insert(now);
            if !self.congested && now - since >= CONGESTION_HOLD {
                self.congested = true;
                // The link carries less than it did: measure afresh.
                self.rates.retain(|(t, _)| now - *t < CONGESTED_RATE_WINDOW);
                // What gets through while data queues is what it carries.
                if self.rates.is_empty() {
                    self.bw_kbps = delivered.clamp(1_000.0, self.bw_kbps.max(1_000.0));
                }
                let rise = self.ceiling.as_ref().map_or(CEILING_RISE, |c| (c.rise / 2.0).max(CEILING_SLOWEST));
                self.ceiling = Some(Ceiling { kbps: (self.carried * CEILING_SHARE).max(1_000.0), rise });
            }
        } else if self.queue < limit / 2 {
            self.congested_since = None;
            self.congested = false;
        }
    }

    /// What got through in the last second, kbit/s, with these `bytes` now.
    fn delivered(&mut self, now: Instant, bytes: usize) -> f64 {
        self.acked.push_back((now, bytes));
        while self.acked.front().is_some_and(|(t, _)| now.saturating_duration_since(*t) > Duration::from_secs(1)) {
            self.acked.pop_front();
        }
        self.acked.iter().map(|a| a.1).sum::<usize>() as f64 * 8.0 / 1000.0
    }

    /// Nothing is on its way to the browser: no queue either. (Otherwise
    /// only the next acknowledgement would tell, and with every window still
    /// there's none.)
    pub fn idle(&mut self) {
        self.queue = Duration::ZERO;
        self.congested_since = None;
        self.congested = false;
    }

    /// The usual round trip lately, with the frames themselves in it.
    pub fn round_trip(&self) -> Duration {
        self.rtt
    }

    /// Bandwidth to plan with: the estimate, within the user's cap.
    pub fn budget_kbps(&self) -> f64 {
        // While data is queuing, plan with less than the link carried.
        let bw = if self.congested { self.bw_kbps * 0.6 } else { self.bw_kbps };
        let bw = self.ceiling.as_ref().map_or(bw, |c| bw.min(c.kbps));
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

#[cfg(test)]
mod tests {
    use super::*;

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
            if let Some(n) = net.probe(sent) {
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
        let (mut free, mut arrivals, mut highest) = (start, VecDeque::new(), 0f64);
        for i in 0..3600u32 {
            let sent = start + frame * i;
            if let Some(n) = net.probe(sent) {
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
            if let Some(n) = net.probe(sent) {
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
}
