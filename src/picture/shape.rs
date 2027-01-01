//! Windows sent as video that aren't all solid: rounded corners, see-through
//! parts, a line of pixels an app left out. Video has no transparency, so
//! the window's shape goes separately, with the first video frame and
//! whenever it changes: pictures of how see-through its pixels are, only
//! of the areas that are. The page erases that much of every video frame
//! (net-worker.js; erasing over the whole window took a browser that draws
//! on the CPU longer than the video). It rarely changes: what moves in a
//! window is its content.
//!
//! It's found by looking at the window's pixels (`look`), or while the GPU
//! draws them, by reading back just the edges its app doesn't call solid
//! (`update`; frame.rs, `draw_window`).

use std::collections::VecDeque;
use std::time::{Duration, Instant};

use crate::picture::pixels::{Image, R, extract, straight};

/// A shape that changes this often in a second (a fade) isn't worth it: each
/// is a lossless picture. Such a window is sent as stills...
const MOST_CHANGES: usize = 4;
/// ...for this long.
const SETTLE: Duration = Duration::from_secs(5);

/// While a window with a shape is drawn on the GPU, its pixels are looked at
/// this long after the shape was new: it may be gone (an app's first frames
/// can be half painted), and would go on erasing what's there now...
const LOOK_AFTER: Duration = Duration::from_millis(250);
/// ...then after twice as long each time it's still the same, up to this:
/// reading the pixels back holds up the video.
const LOOK_AT_LEAST: Duration = Duration::from_secs(4);

/// An opacity this close is the same: Firefox draws its round corners a
/// little differently each time. (A window that settles is sent exactly.)
const CLOSE: u8 = 16;

/// See-through areas are found in squares of this many pixels...
const CELL: usize = 64;
/// ...and are sent as one if there would be more than this.
const MOST_AREAS: usize = 32;

/// The shape of a window: what the page was told, or is about to be.
#[derive(Default)]
pub struct Shape {
    /// Its size and the opacity of each pixel; none: it's all solid.
    seen: Option<(u32, u32, Vec<u8>)>,
    /// The page doesn't have it yet.
    unsent: bool,
    /// It was sent one.
    told: bool,
    /// Frames were drawn on the GPU since, of another size or for a while:
    /// the next has to be composed, to look at it.
    pub stale: bool,
    looked: Option<Instant>,
    /// How long after that to look again.
    again_after: Duration,
    changes: VecDeque<Instant>,
    /// It changes too often, until then.
    restless: Option<Instant>,
}

/// See `Shape::needs`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Needs {
    Changed,
    All,
    /// ...and before the frame is sent: the page has no shape for it.
    AllNow,
}

impl Shape {
    /// Look at the window's pixels: can it be sent as video? `shapes`: the
    /// page understands them.
    /// `changed`: where its pixels may differ from those of the last look, if
    /// that's known.
    pub fn look(&mut self, img: &Image, changed: Option<&[R]>, shapes: bool, now: Instant) -> bool {
        self.stale = false;
        if changed.is_some_and(|parts| self.still_fits(img, parts)) && (self.seen.is_none() || shapes && self.restless.is_none_or(|t| now >= t)) {
            if self.seen.is_some() && self.look_due(now) {
                self.again_after = (self.again_after * 2).min(LOOK_AT_LEAST);
            }
            self.looked = Some(now);
            return true;
        }
        let due = self.look_due(now);
        self.looked = Some(now);
        let px = img.px.as_chunks::<4>().0;
        if px.iter().all(|p| p[3] == 255) {
            if self.seen.take().is_some() {
                self.unsent = true;
            }
            return true;
        }
        if !shapes || self.restless.is_some_and(|t| now < t) {
            return false;
        }
        if self.seen.as_ref().is_some_and(|(w, h, a)| (*w, *h) == (img.w, img.h) && a.iter().zip(px).all(|(a, p)| a.abs_diff(p[3]) <= CLOSE)) {
            if due {
                self.again_after = (self.again_after * 2).min(LOOK_AT_LEAST);
            }
            return true;
        }
        if !self.may_change(now) {
            return false;
        }
        self.seen = Some((img.w, img.h, px.iter().map(|p| p[3]).collect()));
        self.unsent = true;
        self.again_after = LOOK_AFTER;
        true
    }

    /// Whether the window is as see-through in `parts` as it was. (Not if one
    /// of their pixels has become solid: the whole window may be now.)
    fn still_fits(&self, img: &Image, parts: &[R]) -> bool {
        let w = img.w as usize;
        if self.seen.as_ref().is_some_and(|s| (s.0, s.1) != (img.w, img.h)) {
            return false;
        }
        parts.iter().all(|r| {
            (r.y as usize..(r.y + r.h) as usize).all(|y| {
                let row = y * w + r.x as usize..y * w + (r.x + r.w) as usize;
                let px = &img.px.as_chunks::<4>().0[row.clone()];
                match &self.seen {
                    // (Without a way out at each pixel: many go at once.)
                    None => px.iter().fold(255, |all, p| all & p[3]) == 255,
                    Some((.., seen)) => seen[row].iter().zip(px).all(|(a, p)| a.abs_diff(p[3]) <= CLOSE && (p[3] != 255 || *a == 255)),
                }
            })
        })
    }

    /// A change, unless there are too many.
    fn may_change(&mut self, now: Instant) -> bool {
        self.changes.push_back(now);
        while self.changes.front().is_some_and(|t| now - *t > Duration::from_secs(1)) {
            self.changes.pop_front();
        }
        if self.changes.len() > MOST_CHANGES {
            self.restless = Some(now + SETTLE);
            return false;
        }
        true
    }

    /// What has to be read back of a frame of this size that's drawn on the
    /// GPU, for `update`: none of it's known, or it's time to look at all
    /// of it again; or else only what may have changed.
    pub fn needs(&self, size: (u32, u32), now: Instant) -> Needs {
        match &self.seen {
            Some((w, h, _)) if (*w, *h) == size => {}
            _ => return Needs::AllNow,
        }
        if self.look_due(now) { Needs::All } else { Needs::Changed }
    }

    /// Parts of a window of `size` with see-through edges as the GPU drew
    /// them, each with its rows of pixels: that's its shape now. (Ours may
    /// differ a little: it scales differently.)
    pub fn update<'a, Rows: Iterator<Item = &'a [u8]>>(&mut self, size: (u32, u32), parts: impl Iterator<Item = (R, Rows)>, now: Instant) {
        let (w, h) = size;
        let due = self.look_due(now);
        let resized = self.seen.as_ref().is_none_or(|s| (s.0, s.1) != size);
        if resized {
            self.seen = Some((w, h, vec![255; (w * h) as usize]));
        }
        let seen = &mut self.seen.as_mut().unwrap().2;
        let (mut changed, mut whole) = (resized, false);
        for (r, rows) in parts {
            whole |= (r.w as u32, r.h as u32) == size;
            for (y, row) in (r.y as usize..).zip(rows) {
                let seen = &mut seen[y * w as usize + r.x as usize..][..r.w as usize];
                for (s, p) in seen.iter_mut().zip(row.as_chunks::<4>().0) {
                    if s.abs_diff(p[3]) > CLOSE {
                        (*s, changed) = (p[3], true);
                    }
                }
            }
        }
        if whole {
            self.looked = Some(now);
            if due && !changed {
                self.again_after = (self.again_after * 2).min(LOOK_AT_LEAST);
            }
        }
        if changed {
            self.unsent = true;
            self.again_after = LOOK_AFTER;
            // Too many: `look` sends it as stills.
            self.stale |= !self.may_change(now);
        }
    }

    fn look_due(&self, now: Instant) -> bool {
        self.looked.is_none_or(|t| now - t >= self.again_after)
    }

    /// A frame of this size was drawn on the GPU, as if all were solid (its
    /// app says so; some leave a see-through line all the same).
    pub fn drawn(&mut self, w: u32, h: u32, now: Instant) {
        let due = self.look_due(now);
        self.stale |= self.seen.as_ref().is_some_and(|s| (s.0, s.1) != (w, h) || due);
    }

    /// The page may have lost it.
    pub fn again(&mut self) {
        self.unsent |= self.told;
    }

    /// What goes with the next video frame, if there's news: the see-through
    /// areas, as black pictures as opaque as the window is see-through
    /// there. None of them: it's all solid now.
    pub fn take(&mut self) -> Option<Vec<(R, Image)>> {
        if !std::mem::take(&mut self.unsent) {
            return None;
        }
        self.told = true;
        let Some((w, h, alpha)) = &self.seen else { return Some(Vec::new()) };
        let picture = |r: R| {
            let rows = alpha.chunks_exact(*w as usize).skip(r.y as usize).take(r.h as usize);
            let px = rows.flat_map(|row| &row[r.x as usize..(r.x + r.w) as usize]).flat_map(|a| [0, 0, 0, 255 - a]).collect();
            (r, Image { w: r.w as u32, h: r.h as u32, px })
        };
        Some(areas(*w as usize, *h as usize, alpha).into_iter().map(picture).collect())
    }

    /// The window's colours for a video frame: as they are where it's solid,
    /// not darkened by their opacity elsewhere (the page applies it), and
    /// where there's nothing, the colour above: an edge in the video would
    /// bleed into what's next to it.
    pub fn colours(&self, img: &Image) -> Image {
        if self.seen.is_none() {
            return Image { w: img.w, h: img.h, px: img.px.clone() };
        }
        let row = img.w as usize * 4;
        let mut px: Vec<u8> = Vec::with_capacity(img.px.len());
        for line in img.px.chunks_exact(row) {
            let at = px.len();
            px.extend_from_slice(line);
            let (above, here) = px.split_at_mut(at);
            let above = &above[at.saturating_sub(row)..];
            for (i, p) in here.as_chunks_mut::<4>().0.iter_mut().enumerate() {
                match p[3] {
                    255 => {}
                    0 => {
                        if let Some(a) = above.get(i * 4..i * 4 + 4) {
                            p.copy_from_slice(a);
                        }
                    }
                    _ => *p = straight(*p),
                }
            }
        }
        Image { w: img.w, h: img.h, px }
    }

    /// The same for where it changed: the parts of `colours` that may differ.
    pub fn colours_of(&self, img: &Image, changed: &[R]) -> Vec<(R, Image)> {
        let w = img.w as usize;
        let px = img.px.as_chunks::<4>().0;
        let part = |&r: &R| {
            let columns = r.x as usize..(r.x + r.w) as usize;
            let row = |y: usize| &px[y * w..][columns.clone()];
            let (top, mut bottom) = (r.y as usize, (r.y + r.h) as usize);
            if self.seen.is_none() {
                return (r, Image { w: r.w as u32, h: r.h as u32, px: extract(img, r) });
            }
            // Where there's nothing below it, its colours go on.
            while bottom < img.h as usize && row(bottom).iter().any(|p| p[3] == 0) {
                bottom += 1;
            }
            let mut out: Vec<[u8; 4]> = Vec::with_capacity((bottom - top) * r.w as usize);
            for y in top..bottom {
                for (i, p) in row(y).iter().enumerate() {
                    out.push(match p[3] {
                        255 => *p,
                        0 if y > top => out[out.len() - r.w as usize],
                        // The first colour above, outside this part. (In the
                        // topmost row there's none.)
                        0 => (0..top).rev().map(|y| row(y)[i]).find(|p| p[3] != 0).map_or(px[columns.start + i], straight),
                        _ => straight(*p),
                    });
                }
            }
            let r = R::new(r.x, r.y, r.w, (bottom - top) as i32);
            (r, Image { w: r.w as u32, h: r.h as u32, px: out.into_flattened() })
        };
        changed.iter().map(part).collect()
    }
}

/// The see-through areas of a window of `w` × `h`.
fn areas(w: usize, h: usize, alpha: &[u8]) -> Vec<R> {
    // Runs of cells that have such pixels, joined with the same run above.
    let mut runs: Vec<R> = Vec::new();
    for y in (0..h).step_by(CELL) {
        let bottom = (y + CELL).min(h);
        let mut row: Vec<R> = Vec::new();
        for x in (0..w).step_by(CELL) {
            let right = (x + CELL).min(w);
            if (y..bottom).all(|y| alpha[y * w + x..y * w + right].iter().all(|a| *a == 255)) {
                continue;
            }
            match row.last_mut() {
                Some(r) if r.x + r.w == x as i32 => r.w = right as i32 - r.x,
                _ => row.push(R::new(x as i32, y as i32, (right - x) as i32, (bottom - y) as i32)),
            }
        }
        for r in row {
            match runs.iter_mut().find(|a| (a.x, a.w, a.y + a.h) == (r.x, r.w, r.y)) {
                Some(above) => above.h += r.h,
                None => runs.push(r),
            }
        }
    }
    if runs.len() > MOST_AREAS {
        runs = runs.into_iter().reduce(R::union).into_iter().collect();
    }
    runs.into_iter().map(|r| trimmed(w, alpha, r)).collect()
}

/// `r` without the solid rows above and below (a line is a line, not a row
/// of cells).
fn trimmed(w: usize, alpha: &[u8], r: R) -> R {
    let solid = |y: &i32| alpha[*y as usize * w + r.x as usize..][..r.w as usize].iter().all(|a| *a == 255);
    let top = (r.y..r.y + r.h).find(|y| !solid(y)).unwrap_or(r.y);
    let bottom = (top..r.y + r.h).rev().find(|y| !solid(y)).unwrap_or(top) + 1;
    R::new(r.x, top, r.w, bottom - top)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn image(alpha: [u8; 4]) -> Image {
        Image { w: 2, h: 2, px: alpha.iter().flat_map(|a| [*a / 2, 0, 0, *a]).collect() }
    }

    #[test]
    fn a_shape_is_sent_once_and_when_it_changes() {
        let (mut s, now) = (Shape::default(), Instant::now());
        assert!(s.look(&image([255; 4]), None, true, now) && s.take().is_none(), "all solid");
        let corner = image([0, 255, 255, 255]);
        assert!(s.look(&corner, None, true, now));
        let sent = s.take().unwrap();
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0].1.px, [0, 0, 0, 255, 0, 0, 0, 0], "the row with the corner");
        assert!(s.look(&corner, None, true, now) && s.take().is_none(), "the same");
        s.again();
        assert!(s.take().is_some(), "the page asked");
        assert!(s.look(&image([255; 4]), None, true, now));
        assert!(s.take().unwrap().is_empty(), "solid now");
        assert!(!s.look(&corner, None, false, now), "a page that doesn't know shapes");
    }

    #[test]
    fn only_see_through_areas_are_sent() {
        let (w, h) = (1000, 500);
        let found = |clear: &[R]| {
            let mut alpha = vec![255; w * h];
            for r in clear {
                for y in r.y..r.y + r.h {
                    alpha[y as usize * w + r.x as usize..][..r.w as usize].fill(0);
                }
            }
            areas(w, h, &alpha).iter().map(|r| (r.x, r.y, r.w, r.h)).collect::<Vec<_>>()
        };
        assert_eq!(found(&[R::new(0, 130, 1000, 1)]), [(0, 130, 1000, 1)], "a line across");
        assert_eq!(found(&[R::new(0, 0, 9, 9), R::new(991, 0, 9, 9)]), [(0, 0, 64, 9), (960, 0, 40, 9)], "two corners");
        assert_eq!(found(&[R::new(0, 10, 64, 400)]), [(0, 10, 64, 400)], "a panel");
        let dots: Vec<_> = (0..40).map(|i| R::new(i % 8 * 128 + i / 8 % 2 * 64, i / 8 * 64, 1, 1)).collect();
        assert_eq!(found(&dots).len(), 1, "too many");
    }

    #[test]
    fn a_fade_is_not_video() {
        let (mut s, start) = (Shape::default(), Instant::now());
        let at = |ms| start + Duration::from_millis(ms);
        let fits: Vec<bool> = (0..8).map(|i| s.look(&image([i as u8 * 20; 4]), None, true, at(i * 16))).collect();
        assert_eq!(fits, [true, true, true, true, false, false, false, false]);
        assert!(s.look(&image([9; 4]), None, true, at(7000)), "it's over");
    }

    #[test]
    fn a_gpu_frame_needs_a_look_now_and_then() {
        let (mut s, now) = (Shape::default(), Instant::now());
        s.drawn(5, 5, now);
        assert!(!s.stale, "all solid");
        let corner = image([0, 255, 255, 255]);
        s.look(&corner, None, true, now);
        s.drawn(2, 2, now);
        assert!(!s.stale);
        s.drawn(3, 2, now);
        assert!(s.stale);
        let later = now + LOOK_AFTER;
        s.drawn(2, 2, later);
        assert!(s.stale, "it may be gone by now");
        s.look(&corner, None, true, later);
        s.drawn(2, 2, later + LOOK_AFTER);
        assert!(!s.stale, "it was the same: no hurry");
        s.drawn(2, 2, later + LOOK_AFTER * 2);
        assert!(s.stale);
        s.look(&image([255, 0, 255, 255]), None, true, later + LOOK_AFTER * 2);
        s.drawn(2, 2, later + LOOK_AFTER * 3);
        assert!(s.stale, "a new one");
    }

    #[test]
    fn while_the_gpu_draws_its_edges_are_the_shape() {
        let (mut s, now) = (Shape::default(), Instant::now());
        s.look(&image([0, 255, 255, 255]), None, true, now);
        s.take();
        let (size, row) = ((2, 2), R::new(0, 0, 2, 1));
        let top = |s: &mut Shape, a: u8, now| s.update(size, [(row, [&[0, 0, 0, a, 0, 0, 0, 254][..]].into_iter())].into_iter(), now);
        assert_eq!(s.needs(size, now), Needs::Changed);
        assert_eq!(s.needs(size, now + LOOK_AFTER), Needs::All);
        assert_eq!(s.needs((3, 2), now), Needs::AllNow);
        top(&mut s, 9, now);
        assert!(s.take().is_none(), "as good as the same");
        top(&mut s, 90, now);
        assert_eq!(s.take().unwrap()[0].1.px[..8], [0, 0, 0, 165, 0, 0, 0, 0]);
        for a in [0, 50] {
            top(&mut s, a, now);
            assert!(!s.stale);
        }
        top(&mut s, 100, now);
        assert!(s.stale, "it keeps changing");
        assert!(!s.look(&image([9, 255, 255, 255]), None, true, now), "not as video");
    }

    #[test]
    fn colours_are_as_bright_as_the_app_drew_them() {
        let mut s = Shape::default();
        let img = Image { w: 1, h: 3, px: vec![10, 20, 30, 255, 0, 0, 0, 0, 64, 0, 0, 128] };
        s.look(&img, None, true, Instant::now());
        assert_eq!(s.colours(&img).px, [10, 20, 30, 255, 10, 20, 30, 255, 128, 0, 0, 128]);
    }

    #[test]
    fn what_changed_is_all_that_needs_a_look() {
        let (mut s, now) = (Shape::default(), Instant::now());
        let (top, bottom) = (R::new(0, 0, 2, 1), R::new(0, 1, 2, 1));
        assert!(s.look(&image([255; 4]), None, true, now));
        assert!(s.look(&image([255; 4]), Some(&[top]), true, now) && s.take().is_none());
        // News, seen where it is.
        let corner = image([255, 255, 0, 255]);
        assert!(s.look(&corner, Some(&[bottom]), true, now));
        assert_eq!(s.take().unwrap().len(), 1);
        assert!(s.look(&corner, Some(&[top]), true, now) && s.take().is_none(), "the same");
        assert!(s.look(&image([255, 255, 9, 255]), Some(&[bottom]), true, now) && s.take().is_none(), "as good as the same");
        assert!(!s.look(&corner, Some(&[top]), false, now), "a page that doesn't know shapes");
        assert!(s.look(&image([255; 4]), Some(&[bottom]), true, now));
        assert!(s.take().unwrap().is_empty(), "solid now");
    }

    #[test]
    fn colours_of_a_part_are_those_of_the_whole() {
        let (w, h) = (12usize, 10usize);
        let mut seed = 1u32;
        let mut random = |n: usize| { seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223); (seed >> 16) as usize % n };
        for round in 0..300 {
            let mut pixel = || { let a = [0, 0, 100, 255][random(4)]; [random(a + 1) as u8, random(a + 1) as u8, 0, a as u8] };
            let mut img = Image { w: w as u32, h: h as u32, px: (0..w * h).flat_map(|_| pixel()).collect() };
            let mut s = Shape::default();
            assert!(s.look(&img, None, true, Instant::now()));
            let mut kept = s.colours(&img);
            // Some of it changes.
            let new: Vec<[u8; 4]> = (0..w * h).map(|_| pixel()).collect();
            let (x, y) = (random(w), random(h));
            let r = R::new(x as i32, y as i32, (random(w - x) + 1) as i32, (random(h - y) + 1) as i32);
            for y in r.y..r.y + r.h {
                for x in r.x..r.x + r.w {
                    let i = y as usize * w + x as usize;
                    img.px[i * 4..][..4].copy_from_slice(&new[i]);
                }
            }
            for (r, part) in s.colours_of(&img, &[r]) {
                kept.put(r, &part);
            }
            assert_eq!(kept.px, s.colours(&img).px, "round {round}: {r:?}");
        }
    }
}
