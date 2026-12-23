//! When a window's video gets another bitrate.
//!
//! The GPU's encoders take one only with a keyframe, by starting again. Of a
//! big, detailed window that's a lot: at 2940x1846 up to a second's worth of
//! data, whatever the encoder is told about its size. It queues on the link,
//! and shows as a hitch. So the bitrate follows the link's estimate only once
//! that has lasted, and only if it makes a difference: a video that needs
//! less than it may use looks no better with more, and doesn't fill the link
//! any less for being allowed less. (Unless data queues: then it's the link
//! that holds it back, however little gets through.)
//!
//! When it falls far, the picture gets softer too (`softer`): the keyframe
//! comes just when the link has no room for one, and at half the width and
//! height it's about a third as big. The next rise needs a keyframe anyway,
//! and makes it sharp again.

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
/// Only while it moves, though: frames further apart than this are a pause.
/// (With the pauses counted, a page scrolled now and then was lowered just as
/// the next scroll began, for a choke in the one before. Shorter ones, or
/// any while data queues, are the link's doing.)
const PAUSE: Duration = Duration::from_secs(1);
/// Raised after it has had room for this long. (A stream that started before
/// the link was known has to catch up.)
const RAISE_AFTER: Duration = Duration::from_secs(5);
/// ...and once lowered, this long: the link has just shown what it can't do.
const RAISE_AFTER_FALL: Duration = Duration::from_secs(20);
/// If data queued, it's lowered to this share of what got through.
const THROUGH: f64 = 0.85;
/// Raised only if the video takes at least this share of what it may.
const USED: f64 = 0.7;

/// Only big videos are softened: a small one has a small keyframe...
const SOFT_PIXELS: u32 = 1600 * 1000;
/// ...and only below so many bits a pixel (10 Mbit/s at 2940x1846): with
/// more, a game still looks good at full size, and half of it doesn't.
const SOFT_BPP: f64 = 0.03;

/// The estimate has been well off the bitrate.
struct Off {
    higher: bool,
    since: Instant,
    /// For how long the video has moved since, and its latest frame.
    moved: Duration,
    last: Instant,
    /// The closest it came to the bitrate meanwhile.
    kbps: u32,
    /// Sent since.
    bytes: usize,
    frames: u32,
    /// Data has queued on the link meanwhile.
    queued: bool,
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
    /// Its picture has half the width and height, until it's raised.
    pub soft: bool,
}

/// Is `want` far enough from `now` for a change that costs nothing?
pub fn worth_it_free(now: u32, want: u32) -> bool {
    !(LOWER_FREE..HIGHER_FREE).contains(&(want as f64 / now.max(1) as f64))
}

/// Is a video of this size to go on at half its width and height, now that
/// its bitrate changes from `before` to `kbps`?
pub fn softer(before: u32, kbps: u32, w: u32, h: u32, fps: u32) -> bool {
    let bpp = kbps as f64 * 1000.0 / (w as f64 * h as f64 * fps.max(1) as f64);
    kbps < before && w * h > SOFT_PIXELS && bpp < SOFT_BPP
}

impl Bitrate {
    /// An encoder was opened, instead of the one with `before`.
    pub fn new(kbps: u32, fps: u32, before: Option<&Bitrate>, now: Instant) -> Bitrate {
        let raise_after = match before {
            Some(b) if kbps < b.kbps => RAISE_AFTER_FALL,
            Some(b) if kbps == b.kbps => b.raise_after,
            _ => RAISE_AFTER,
        };
        Bitrate { kbps, fps, since: now, raise_after, off: None, soft: false }
    }

    pub fn with_softness(self, soft: bool) -> Bitrate {
        Bitrate { soft, ..self }
    }

    pub fn kbps(&self) -> u32 {
        self.kbps
    }

    /// The next frame is to have `want` kbit/s: the bitrate to start the
    /// encoder again with, if it's time. `key`: it's a keyframe anyway.
    /// `congested`: data queues on the link.
    pub fn change(&mut self, want: u32, key: bool, congested: bool, now: Instant) -> Option<u32> {
        if key && worth_it_free(self.kbps, want) {
            return Some(want);
        }
        let ratio = want as f64 / self.kbps.max(1) as f64;
        if ratio > LOWER && ratio < HIGHER {
            self.off = None;
            return None;
        }
        let higher = ratio > 1.0;
        let fresh = Off { higher, since: now, moved: Duration::ZERO, last: now, kbps: want, bytes: 0, frames: 0, queued: false };
        let off = match &mut self.off {
            Some(o) if o.higher == higher => o,
            o => o.insert(fresh),
        };
        off.queued |= congested;
        off.kbps = if higher { off.kbps.min(want) } else { off.kbps.max(want) };
        let apart = now.saturating_duration_since(std::mem::replace(&mut off.last, now));
        off.moved += if apart < PAUSE || congested { apart } else { Duration::ZERO };
        let (lasted, long_enough) = if higher { (now.saturating_duration_since(off.since), self.raise_after) } else { (off.moved, LOWER_AFTER) };
        if lasted < long_enough || now.saturating_duration_since(self.since) < APART {
            return None;
        }
        let kbit = off.bytes as f64 * 8.0 / 1000.0;
        let through = kbit / lasted.as_secs_f64();
        // (With fewer frames than `fps`, it can't use all of its bitrate.)
        let needs = kbit / off.frames.max(1) as f64 * self.fps as f64;
        let kbps = off.kbps;
        let change = if higher {
            // (A soft one may need little because it's soft.)
            (self.soft || needs >= self.kbps as f64 * USED).then_some(kbps)
        } else if off.queued && needs > kbps as f64 {
            Some(kbps.min(want.max((through * THROUGH) as u32)))
        } else {
            (through > kbps as f64).then_some(kbps)
        };
        if change.is_some() {
            return change;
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
            if let Some(kbps) = b.change(want(at), false, false, now) {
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
    fn lowered_when_the_link_holds_it_back() {
        // 15 Mbit/s for a link that got down to 5: a third of the frames get
        // through. (That's less than it's to have by an estimate that's
        // still on its way down.)
        let t0 = Instant::now();
        let mut b = Bitrate::new(15_000, 60, None, t0);
        let lowered = (1..600).find_map(|n| {
            let at = n as f64 / 20.0;
            b.sent(15_000_000 / 8 / 60);
            b.change(if at < 10.0 { 15_000 } else { 7500 }, false, at > 10.0, t0 + Duration::from_secs_f64(at)).map(|kbps| (at.round() as u32, kbps))
        });
        assert_eq!(lowered, Some((12, 7500)), "to what it may have");
        let mut b = Bitrate::new(15_000, 60, None, t0);
        let lowered = (1..600).find_map(|n| {
            let at = n as f64 / 20.0;
            b.sent(15_000_000 / 8 / 60);
            b.change(if at < 10.0 { 15_000 } else if at < 11.0 { 7500 } else { 2500 }, false, at > 10.0, t0 + Duration::from_secs_f64(at)).map(|kbps| (at.round() as u32, kbps))
        });
        assert!(lowered.is_some_and(|(at, kbps)| at == 12 && (4000..4600).contains(&kbps)), "to what got through: {lowered:?}");
    }

    #[test]
    fn pauses_dont_lower_it() {
        // A page scrolled for half a second, every four; the link seems slow
        // at first. It's lowered after 2 s of scrolling, the fifth time.
        let t0 = Instant::now();
        let mut b = Bitrate::new(20_000, 60, None, t0);
        let lowered = (0..60 * 60).map(|n| n as f64 / 60.0).filter(|at| at % 4.0 < 0.5).find(|at| {
            b.sent(20_000_000 / 8 / 60);
            b.change(5000, false, false, t0 + Duration::from_secs_f64(*at)).is_some()
        });
        assert!(lowered.is_some_and(|at| (12.0..17.0).contains(&at)), "{lowered:?}");
    }

    #[test]
    fn raised_later_once_it_fell() {
        let swings = |t: f64| if t % 20.0 < 10.0 { 10_000 } else { 4000 };
        assert_eq!(run(10_000, 80, 1.0, swings), [(12, 4000)], "a link that swings: the lower");
        assert_eq!(run(10_000, 60, 1.0, |t| if (10.0..20.0).contains(&t) { 4000 } else { 10_000 }), [(12, 4000), (40, 10_000)]);
    }

    #[test]
    fn softer_when_a_big_video_falls_low() {
        assert!(softer(15_000, 8000, 2940, 1846, 60));
        assert!(!softer(8000, 15_000, 2940, 1846, 60), "it's raised");
        assert!(!softer(25_000, 15_000, 2940, 1846, 60), "still plenty");
        assert!(!softer(4000, 2000, 1280, 720, 60), "a small one");
    }

    #[test]
    fn a_soft_one_is_raised_even_if_it_needs_little() {
        let t0 = Instant::now();
        let mut b = Bitrate::new(5000, 60, None, t0).with_softness(true);
        let raised = (1..600).find_map(|n| {
            b.sent(1000);
            b.change(12_000, false, false, t0 + Duration::from_secs_f64(n as f64 / 60.0))
        });
        assert_eq!(raised, Some(12_000));
    }

    #[test]
    fn at_once_with_a_keyframe() {
        let now = Instant::now();
        let mut b = Bitrate::new(10_000, 60, None, now);
        assert_eq!(b.change(7000, true, false, now), Some(7000));
        assert_eq!(b.change(9000, true, false, now), None, "hardly another");
        assert_eq!(b.change(7000, false, false, now), None);
    }
}
