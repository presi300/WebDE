//! Windows sent as video that aren't all solid: rounded corners, see-through
//! parts, a line of pixels an app left out. Video has no transparency, so
//! the window's shape goes separately, with the first video frame and
//! whenever it changes: pictures of how see-through its pixels are, only
//! of the areas that are. The page erases that much of every video frame
//! (net-worker.js; erasing over the whole window took a browser that draws
//! on the CPU longer than the video). It rarely changes: what moves in a
//! window is its content.

use std::collections::VecDeque;
use std::time::{Duration, Instant};

use crate::picture::pixels::{Image, R, straight};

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

impl Shape {
    /// Look at the window's pixels: can it be sent as video? `shapes`: the
    /// page understands them.
    pub fn look(&mut self, img: &Image, shapes: bool, now: Instant) -> bool {
        self.stale = false;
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
        if self.seen.as_ref().is_some_and(|(w, h, a)| (*w, *h) == (img.w, img.h) && a.iter().zip(px).all(|(a, p)| *a == p[3])) {
            if due {
                self.again_after = (self.again_after * 2).min(LOOK_AT_LEAST);
            }
            return true;
        }
        self.changes.push_back(now);
        while self.changes.front().is_some_and(|t| now - *t > Duration::from_secs(1)) {
            self.changes.pop_front();
        }
        if self.changes.len() > MOST_CHANGES {
            self.restless = Some(now + SETTLE);
            return false;
        }
        self.seen = Some((img.w, img.h, px.iter().map(|p| p[3]).collect()));
        self.unsent = true;
        self.again_after = LOOK_AFTER;
        true
    }

    fn look_due(&self, now: Instant) -> bool {
        self.looked.is_none_or(|t| now - t >= self.again_after)
    }

    /// A frame of this size was drawn on the GPU, as if all were solid (its
    /// app says so; some leave a see-through line all the same).
    pub fn drawn(&mut self, w: u32, h: u32, now: Instant) {
        let due = self.look_due(now);
        self.stale = self.seen.as_ref().is_some_and(|s| (s.0, s.1) != (w, h) || due);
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
        assert!(s.look(&image([255; 4]), true, now) && s.take().is_none(), "all solid");
        let corner = image([0, 255, 255, 255]);
        assert!(s.look(&corner, true, now));
        let sent = s.take().unwrap();
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0].1.px, [0, 0, 0, 255, 0, 0, 0, 0], "the row with the corner");
        assert!(s.look(&corner, true, now) && s.take().is_none(), "the same");
        s.again();
        assert!(s.take().is_some(), "the page asked");
        assert!(s.look(&image([255; 4]), true, now));
        assert!(s.take().unwrap().is_empty(), "solid now");
        assert!(!s.look(&corner, false, now), "a page that doesn't know shapes");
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
        let fits: Vec<bool> = (0..8).map(|i| s.look(&image([i as u8 * 20; 4]), true, at(i * 16))).collect();
        assert_eq!(fits, [true, true, true, true, false, false, false, false]);
        assert!(s.look(&image([9; 4]), true, at(7000)), "it's over");
    }

    #[test]
    fn a_gpu_frame_needs_a_look_now_and_then() {
        let (mut s, now) = (Shape::default(), Instant::now());
        s.drawn(5, 5, now);
        assert!(!s.stale, "all solid");
        let corner = image([0, 255, 255, 255]);
        s.look(&corner, true, now);
        s.drawn(2, 2, now);
        assert!(!s.stale);
        s.drawn(3, 2, now);
        assert!(s.stale);
        let later = now + LOOK_AFTER;
        s.drawn(2, 2, later);
        assert!(s.stale, "it may be gone by now");
        s.look(&corner, true, later);
        s.drawn(2, 2, later + LOOK_AFTER);
        assert!(!s.stale, "it was the same: no hurry");
        s.drawn(2, 2, later + LOOK_AFTER * 2);
        assert!(s.stale);
        s.look(&image([255, 0, 255, 255]), true, later + LOOK_AFTER * 2);
        s.drawn(2, 2, later + LOOK_AFTER * 3);
        assert!(s.stale, "a new one");
    }

    #[test]
    fn colours_are_as_bright_as_the_app_drew_them() {
        let mut s = Shape::default();
        let img = Image { w: 1, h: 3, px: vec![10, 20, 30, 255, 0, 0, 0, 0, 64, 0, 0, 128] };
        s.look(&img, true, Instant::now());
        assert_eq!(s.colours(&img).px, [10, 20, 30, 255, 10, 20, 30, 255, 128, 0, 0, 128]);
    }
}
