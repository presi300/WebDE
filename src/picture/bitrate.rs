//! When a window's video gets another bitrate.
//!
//! The GPU's encoders take one only with a keyframe, by starting again. Of a
//! big, detailed window that's a lot: at 2940x1846 up to a second's worth of
//! data, whatever the encoder is told about its size. It queues on the link,
//! and shows as a hitch. So the bitrate follows the link's estimate only once
//! that has lasted, and only if it makes a difference: a video that needs
//! less than it may use looks no better with more, and doesn't fill the link
//! any less for being allowed less.

use std::time::{Duration, Instant};

/// Another bitrate is worth a keyframe if it's at least this much lower or
/// higher (the quality tiers are 1.5 to 2 times apart).
const LOWER: f64 = 0.6;
const HIGHER: f64 = 1.4;
/// With a keyframe due anyway, or an encoder that changes as it runs, this.
const LOWER_FREE: f64 = 0.8;
const HIGHER_FREE: f64 = 1.25;
/// Never more often than this.
const APART: Duration = Duration::from_secs(5);
/// Lowered after the link has been too slow for this long: what's sent
/// meanwhile queues, but the estimate also dips for a moment.
const LOWER_AFTER: Duration = Duration::from_secs(2);
/// Raised after it has had room for this long. (A stream that started before
/// the link was known has to catch up.)
const RAISE_AFTER: Duration = Duration::from_secs(5);
/// ...and once lowered, this long: the link has just shown what it can't do.
const RAISE_AFTER_FALL: Duration = Duration::from_secs(20);
/// Raised only if the video takes at least this share of what it may.
const USED: f64 = 0.7;

/// The estimate has been well off the bitrate.
struct Off {
    higher: bool,
    since: Instant,
    /// The closest it came to the bitrate meanwhile.
    kbps: u32,
    /// Sent since.
    bytes: usize,
    frames: u32,
}

/// The bitrate of a running encoder.
pub struct Bitrate {
    kbps: u32,
    /// The encoder shares it out over this many frames a second, however
    /// many come.
    fps: u32,
    since: Instant,
    raise_after: Duration,
    off: Option<Off>,
}

/// Is `want` far enough from `now` for a change that costs nothing?
pub fn worth_it_free(now: u32, want: u32) -> bool {
    !(LOWER_FREE..HIGHER_FREE).contains(&(want as f64 / now.max(1) as f64))
}

impl Bitrate {
    /// An encoder was opened, instead of the one with `before`.
    pub fn new(kbps: u32, fps: u32, before: Option<&Bitrate>, now: Instant) -> Bitrate {
        let raise_after = match before {
            Some(b) if kbps < b.kbps => RAISE_AFTER_FALL,
            Some(b) if kbps == b.kbps => b.raise_after,
            _ => RAISE_AFTER,
        };
        Bitrate { kbps, fps, since: now, raise_after, off: None }
    }

    /// The next frame is to have `want` kbit/s: the bitrate to start the
    /// encoder again with, if it's time. `key`: it's a keyframe anyway.
    pub fn change(&mut self, want: u32, key: bool, now: Instant) -> Option<u32> {
        if key && worth_it_free(self.kbps, want) {
            return Some(want);
        }
        let ratio = want as f64 / self.kbps.max(1) as f64;
        if ratio > LOWER && ratio < HIGHER {
            self.off = None;
            return None;
        }
        let higher = ratio > 1.0;
        let fresh = Off { higher, since: now, kbps: want, bytes: 0, frames: 0 };
        let off = match &mut self.off {
            Some(o) if o.higher == higher => o,
            o => o.insert(fresh),
        };
        off.kbps = if higher { off.kbps.min(want) } else { off.kbps.max(want) };
        let lasted = now.saturating_duration_since(off.since);
        if lasted < if higher { self.raise_after } else { LOWER_AFTER } || now.saturating_duration_since(self.since) < APART {
            return None;
        }
        let kbit = off.bytes as f64 * 8.0 / 1000.0;
        let differs = if higher {
            // (By the frame: with fewer than `fps`, it can't use all of it.)
            kbit / off.frames.max(1) as f64 * self.fps as f64 >= self.kbps as f64 * USED
        } else {
            kbit / lasted.as_secs_f64() > off.kbps as f64
        };
        if differs {
            return Some(off.kbps);
        }
        // Watched anew: it may need more, or less, from now on.
        self.off = None;
        None
    }

    /// A frame of this size went out.
    pub fn sent(&mut self, bytes: usize) {
        if let Some(o) = &mut self.off {
            o.bytes += bytes;
            o.frames += 1;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A video that's to have `want(s)` kbit/s after so many seconds, for
    /// `secs` at 60 frames a second, each `size` times what the bitrate
    /// allows: when it changed, and to what.
    fn run(start: u32, secs: u32, size: f64, want: impl Fn(f64) -> u32) -> Vec<(u32, u32)> {
        let t0 = Instant::now();
        let mut b = Bitrate::new(start, 60, None, t0);
        let mut out = Vec::new();
        for n in 1..secs * 60 {
            let at = n as f64 / 60.0;
            let now = t0 + Duration::from_secs_f64(at);
            if let Some(kbps) = b.change(want(at), false, now) {
                out.push((at.round() as u32, kbps));
                b = Bitrate::new(kbps, 60, Some(&b), now);
            }
            b.sent((b.kbps as f64 * 1000.0 / 8.0 / 60.0 * size) as usize);
        }
        out
    }

    #[test]
    fn follows_what_lasts() {
        assert_eq!(run(3000, 30, 1.0, |_| 12_000), [(5, 12_000)], "a stream that started low");
        assert_eq!(run(10_000, 30, 1.0, |t| if t < 10.0 { 10_000 } else { 4000 }), [(12, 4000)], "a link that got slower");
        // Dips and peaks of a second, and swings that stay near.
        assert_eq!(run(10_000, 60, 1.0, |t| if t % 5.0 < 1.0 { 2000 } else { 10_000 }), []);
        assert_eq!(run(10_000, 60, 1.0, |t| if t % 6.0 < 3.0 { 7000 } else { 13_000 }), []);
    }

    #[test]
    fn only_as_far_as_it_was_all_along() {
        assert_eq!(run(5000, 6, 1.0, |t| if t < 3.0 { 9000 } else { 20_000 }), [(5, 9000)]);
        assert_eq!(run(10_000, 6, 1.0, |t| if t < 4.0 { 5000 } else { 1000 }), [(5, 5000)]);
    }

    #[test]
    fn not_if_it_makes_no_difference() {
        assert_eq!(run(5000, 30, 0.4, |_| 20_000), [], "it doesn't use what it has");
        assert_eq!(run(10_000, 30, 0.3, |_| 4000), [], "it's below that already");
    }

    #[test]
    fn raised_later_once_it_fell() {
        let swings = |t: f64| if t % 20.0 < 10.0 { 10_000 } else { 4000 };
        assert_eq!(run(10_000, 80, 1.0, swings), [(12, 4000)], "a link that swings: the lower");
        assert_eq!(run(10_000, 60, 1.0, |t| if (10.0..20.0).contains(&t) { 4000 } else { 10_000 }), [(12, 4000), (40, 10_000)]);
    }

    #[test]
    fn at_once_with_a_keyframe() {
        let now = Instant::now();
        let mut b = Bitrate::new(10_000, 60, None, now);
        assert_eq!(b.change(7000, true, now), Some(7000));
        assert_eq!(b.change(9000, true, now), None, "hardly another");
        assert_eq!(b.change(7000, false, now), None);
    }
}
