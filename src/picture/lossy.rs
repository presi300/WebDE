//! Which parts of a window the page has only roughly (JPEG or video), so
//! they can be sent exactly once they hold still, while the rest of the
//! window moves on: the text next to a playing video is sharp.
//!
//! Kept in squares (`TILE`). The page draws a video frame only where the
//! window is marked here (`video_parts`), so what it has exactly stays as it
//! is, though the video holds the whole window.

use std::time::{Duration, Instant};

use crate::picture::pixels::R;

/// The squares' size in pixels. Smaller ones follow what moves more closely
/// (around it, up to this much is as blurred as it is), but make more parts.
pub(super) const TILE: i32 = 32;

/// The page is told to draw a video frame in at most this many parts; if
/// there would be more, in one around them all.
const MOST_PARTS: usize = 64;

/// A part that changes this soon after it was sent exactly did so for
/// nothing, and will again: a blinking caret, a clock...
const TOO_SOON: Duration = Duration::from_secs(1);
/// ...so each time, it has to hold still twice as long, up to this many
/// times over. Otherwise text would flicker between rough and sharp.
const MOST_DOUBLINGS: u32 = 3;

#[derive(Clone, Copy, Default)]
struct Tile {
    /// When it last changed, if the page has it only roughly.
    rough: Option<Instant>,
    /// When it was last sent exactly.
    exact: Option<Instant>,
    /// How often in a row that was `TOO_SOON`.
    doublings: u32,
}

/// How much to sharpen at once.
#[derive(Clone, Copy)]
pub struct Limit {
    pub pixels: i64,
    pub parts: usize,
}

#[derive(Default)]
pub struct Lossy {
    size: (i32, i32),
    tiles: Vec<Tile>,
    /// When anything last changed.
    latest: Option<Instant>,
}

impl Lossy {
    /// The window's size in pixels. At a new one, all of it is sent anew.
    pub fn resize(&mut self, w: u32, h: u32) {
        let size = (w as i32, h as i32);
        if self.size != size {
            self.size = size;
            self.tiles = vec![Tile::default(); (self.columns() * ((size.1 + TILE - 1) / TILE)) as usize];
        }
    }

    fn columns(&self) -> i32 {
        (self.size.0 + TILE - 1) / TILE
    }

    pub fn whole(&self) -> R {
        R::new(0, 0, self.size.0, self.size.1)
    }

    /// The tiles that `r` touches.
    fn touched(&self, r: R) -> Vec<usize> {
        let Some(r) = r.intersect(self.whole()) else { return Vec::new() };
        let columns = self.columns();
        let (x, y) = (r.x / TILE..(r.x + r.w + TILE - 1) / TILE, r.y / TILE..(r.y + r.h + TILE - 1) / TILE);
        y.flat_map(|y| x.clone().map(move |x| (y * columns + x) as usize)).collect()
    }

    /// The page gets this part only roughly, now.
    pub fn mark(&mut self, r: R, now: Instant) {
        for i in self.touched(r) {
            let t = &mut self.tiles[i];
            if t.rough.is_none() {
                let too_soon = t.exact.is_some_and(|at| now - at < TOO_SOON);
                t.doublings = if too_soon { (t.doublings + 1).min(MOST_DOUBLINGS) } else { 0 };
            }
            t.rough = Some(now);
        }
        self.latest = Some(now);
    }

    /// `mark` for parts an app says it drew on, if it's known which tiles
    /// look different (row by row): only those, and those on `unsure`.
    pub fn mark_different(&mut self, drawn_on: &[R], different: &[bool], unsure: &[R], now: Instant) {
        let unsure: Vec<usize> = unsure.iter().flat_map(|r| self.touched(*r)).collect();
        for i in drawn_on.iter().flat_map(|r| self.touched(*r)).collect::<Vec<_>>() {
            if different.get(i) != Some(&false) || unsure.contains(&i) {
                self.mark(R::new(i as i32 % self.columns() * TILE, i as i32 / self.columns() * TILE, 1, 1), now);
            }
        }
    }

    /// How many tiles on these parts held still in the last change, and how
    /// many there are.
    pub fn tiles_on(&self, parts: &[R]) -> (usize, usize) {
        let on: Vec<usize> = parts.iter().flat_map(|r| self.touched(*r)).collect();
        (on.iter().filter(|i| self.tiles[**i].rough.is_none() || self.tiles[**i].rough < self.latest).count(), on.len())
    }

    pub fn mark_all(&mut self, now: Instant) {
        self.mark(self.whole(), now);
    }

    /// The page gets this part exactly, now.
    pub fn sent_exactly(&mut self, r: R, now: Instant) {
        let window = self.whole();
        // (Only tiles it covers whole, or to the window's end.)
        let up = |v: i32, end: i32| if v >= end { end } else { v / TILE * TILE };
        let (x0, y0) = ((r.x + TILE - 1) / TILE * TILE, (r.y + TILE - 1) / TILE * TILE);
        let (x1, y1) = (up(r.x + r.w, window.w), up(r.y + r.h, window.h));
        for i in self.touched(R::new(x0, y0, (x1 - x0).max(0), (y1 - y0).max(0))) {
            let t = &mut self.tiles[i];
            if t.rough.take().is_some() {
                t.exact = Some(now);
            }
        }
    }

    pub fn any(&self) -> bool {
        self.tiles.iter().any(|t| t.rough.is_some())
    }

    /// Has this part held still since `then`?
    pub fn still_since(&self, r: R, then: Instant) -> bool {
        self.touched(r).into_iter().all(|i| self.tiles[i].rough.is_none_or(|t| t < then))
    }

    /// Where the page is to draw a video frame: everything it has only
    /// roughly. (Everything in these parts is rough after that.)
    pub fn video_parts(&mut self, now: Instant) -> Vec<R> {
        let parts = self.parts(|t| t.rough.is_some());
        if parts.len() <= MOST_PARTS {
            return parts;
        }
        let around = parts.into_iter().reduce(R::union).unwrap();
        for i in self.touched(around) {
            if self.tiles[i].rough.is_none() {
                self.mark(R::new(i as i32 % self.columns() * TILE, i as i32 / self.columns() * TILE, 1, 1), now);
            }
        }
        vec![around]
    }

    /// What may be sharpened now: what has held still for `delay`, or
    /// everything (None).
    pub fn to_sharpen(&self, delay: Option<Duration>, limit: Limit, now: Instant) -> Vec<R> {
        let mut left = limit.pixels;
        let mut out = Vec::new();
        for r in self.parts(|t| t.rough.is_some_and(|at| delay.is_none_or(|d| now - at >= d * (1 << t.doublings)))) {
            if out.len() == limit.parts || left <= 0 {
                break;
            }
            // (At least a row of tiles: it must come to an end.)
            let rows = (left / r.w as i64 / TILE as i64).max(1).min(r.h as i64) * TILE as i64;
            let r = R::new(r.x, r.y, r.w, r.h.min(rows as i32));
            left -= r.w as i64 * r.h as i64;
            out.push(r);
        }
        out
    }

    /// The parts made of the tiles that are `wanted`.
    fn parts(&self, wanted: impl Fn(&Tile) -> bool) -> Vec<R> {
        // Runs of tiles, joined with the same run above.
        let mut parts: Vec<R> = Vec::new();
        let mut above = 0; // where the last row's parts start
        for (y, row) in (0..).zip(self.tiles.chunks(self.columns().max(1) as usize)) {
            let mut runs: Vec<R> = Vec::new();
            for (x, _) in (0..).zip(row).filter(|(_, t)| wanted(t)) {
                match runs.last_mut() {
                    Some(r) if r.x + r.w == x => r.w += 1,
                    _ => runs.push(R::new(x, y, 1, 1)),
                }
            }
            let start = parts.len();
            for r in runs {
                match parts[above..start].iter_mut().find(|p| (p.x, p.w, p.y + p.h) == (r.x, r.w, y)) {
                    Some(p) => p.h += 1,
                    None => parts.push(r),
                }
            }
            // (Those that reach down to this row may be anywhere before.)
            above = parts.iter().position(|p| p.y + p.h == y + 1).unwrap_or(parts.len());
        }
        let whole = self.whole();
        parts.into_iter().filter_map(|p| R::new(p.x * TILE, p.y * TILE, p.w * TILE, p.h * TILE).intersect(whole)).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DELAY: Duration = Duration::from_millis(250);
    const ALL: Limit = Limit { pixels: i64::MAX, parts: usize::MAX };
    const VIDEO: R = R::new(320, 160, 320, 160);

    fn ms(ms: u64) -> Duration {
        Duration::from_millis(ms)
    }

    /// A page of 1000 × 500, all of it just sent as video.
    fn page(now: Instant) -> Lossy {
        let mut l = Lossy::default();
        l.resize(1000, 500);
        l.mark_all(now);
        l
    }

    fn area(parts: &[R]) -> i32 {
        parts.iter().map(|r| r.w * r.h).sum()
    }

    #[test]
    fn what_holds_still_is_sharpened_once() {
        let mut now = Instant::now();
        let mut l = page(now);
        assert_eq!(l.video_parts(now), [R::new(0, 0, 1000, 500)]);
        let mut sharpened = 0;
        for _ in 0..120 {
            now += ms(16);
            l.mark(VIDEO, now);
            for r in l.to_sharpen(Some(DELAY), ALL, now) {
                assert!(r.intersect(VIDEO).is_none(), "{r:?} moves");
                l.sent_exactly(r, now);
                sharpened += r.w * r.h;
            }
        }
        assert_eq!(sharpened, 1000 * 500 - VIDEO.w * VIDEO.h);
        assert_eq!(l.video_parts(now), [VIDEO], "only that is drawn from the video");
        // It stops.
        assert_eq!(l.to_sharpen(None, ALL, now), [VIDEO]);
        l.sent_exactly(VIDEO, now);
        assert!(!l.any());
    }

    #[test]
    fn what_changes_again_and_again_isnt_sharpened_each_time() {
        let mut now = Instant::now();
        let mut l = page(now);
        // A caret's blinking, twice a second, for half a minute...
        let caret = R::new(40, 40, 2, 20);
        let mut times = 0;
        for i in 0..1800 {
            now += ms(16);
            if i % 33 == 0 {
                l.mark(caret, now);
            }
            for r in l.to_sharpen(Some(DELAY), ALL, now) {
                times += r.intersect(caret).is_some() as i32;
                l.sent_exactly(r, now);
            }
        }
        assert!((1..=3).contains(&times), "{times} times");
        // ...then it holds still, and is soon forgiven.
        assert!(l.to_sharpen(Some(DELAY), ALL, now + ms(2100)).len() == 1);
        l.sent_exactly(R::new(0, 0, 1000, 500), now);
        now += ms(5000);
        l.mark(caret, now);
        assert_eq!(l.to_sharpen(Some(DELAY), ALL, now + DELAY).len(), 1);
    }

    #[test]
    fn what_only_is_said_to_change_stays() {
        let mut now = Instant::now();
        let mut l = page(now);
        l.sent_exactly(l.whole(), now);
        now += ms(16);
        // A caret at the top left and a video: the app says all between them.
        let mut different = vec![false; 32 * 16];
        (different[0], different[32 * 5 + 10]) = (true, true);
        l.mark_different(&[l.whole()], &different, &[R::new(990, 0, 10, 10)], now);
        assert_eq!(l.video_parts(now), [R::new(0, 0, 32, 32), R::new(960, 0, 40, 32), R::new(320, 160, 32, 32)]);
        assert_eq!(l.tiles_on(&[R::new(0, 0, 64, 32)]), (1, 2), "one of them held still");
    }

    #[test]
    fn it_is_sharpened_a_piece_at_a_time() {
        let now = Instant::now();
        let mut l = page(now);
        let mut pieces = 0;
        while l.any() {
            let parts = l.to_sharpen(None, Limit { pixels: 100_000, parts: 4 }, now);
            assert!((1..=100_000).contains(&area(&parts)), "{parts:?}");
            parts.into_iter().for_each(|r| l.sent_exactly(r, now));
            pieces += 1;
        }
        assert!((5..=8).contains(&pieces), "{pieces}");
        // However little may go at once, it goes on.
        l.mark_all(now);
        assert_eq!(l.to_sharpen(None, Limit { pixels: 1, parts: 4 }, now), [R::new(0, 0, 1000, TILE)]);
    }

    #[test]
    fn many_scattered_parts_are_drawn_as_one() {
        let now = Instant::now();
        let mut l = Lossy::default();
        l.resize(1000, 500);
        for y in 0..8 {
            for x in 0..15 {
                l.mark(R::new(x * 64, y * 64, 1, 1), now);
            }
        }
        let parts = l.video_parts(now);
        assert_eq!(parts, [R::new(0, 0, 15 * 64 - 32, 480)]);
        assert_eq!(l.video_parts(now), parts, "what's drawn over is rough");
    }

    #[test]
    fn only_what_is_covered_whole_is_exact() {
        let now = Instant::now();
        let mut l = page(now);
        l.sent_exactly(R::new(10, 0, 990, 500), now);
        assert_eq!(l.video_parts(now), [R::new(0, 0, 32, 500)]);
        assert!(l.still_since(R::new(0, 0, 32, 32), now + ms(1)) && !l.still_since(R::new(0, 0, 32, 32), now));
    }
}
