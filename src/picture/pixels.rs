//! Images in memory: scaling and blending one into another, finding what
//! changed between two, and the formats the browser wants them in.

use smithay::utils::{Logical, Point};

/// RGBA pixels, premultiplied alpha.
#[derive(Clone, Debug)]
pub struct Image {
    pub w: u32,
    pub h: u32,
    pub px: Vec<u8>,
}

impl Image {
    /// Replace the part `r` by a picture of that size.
    pub fn put(&mut self, r: R, part: &Image) {
        let (w, row) = (self.w as usize * 4, r.w as usize * 4);
        for (to, from) in self.px.chunks_exact_mut(w).skip(r.y as usize).zip(part.px.chunks_exact(row)) {
            to[r.x as usize * 4..][..row].copy_from_slice(from);
        }
    }
}

/// Integer rectangle.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct R {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl R {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> R {
        R { x, y, w, h }
    }

    pub fn union(self, o: R) -> R {
        let (x0, y0) = (self.x.min(o.x), self.y.min(o.y));
        let (x1, y1) = ((self.x + self.w).max(o.x + o.w), (self.y + self.h).max(o.y + o.h));
        R::new(x0, y0, x1 - x0, y1 - y0)
    }

    pub fn intersect(self, o: R) -> Option<R> {
        let (x0, y0) = (self.x.max(o.x), self.y.max(o.y));
        let (x1, y1) = ((self.x + self.w).min(o.x + o.w), (self.y + self.h).min(o.y + o.h));
        (x1 > x0 && y1 > y0).then(|| R::new(x0, y0, x1 - x0, y1 - y0))
    }

    /// What's left of it without `o`: above, below, left and right of that.
    pub fn without(self, o: R) -> Vec<R> {
        let Some(o) = self.intersect(o) else { return vec![self] };
        let (right, bottom) = (self.x + self.w, self.y + self.h);
        [
            R::new(self.x, self.y, self.w, o.y - self.y),
            R::new(self.x, o.y + o.h, self.w, bottom - o.y - o.h),
            R::new(self.x, o.y, o.x - self.x, o.h),
            R::new(o.x + o.w, o.y, right - o.x - o.w, o.h),
        ]
        .into_iter()
        .filter(|r| r.w > 0 && r.h > 0)
        .collect()
    }
}

/// A changed area: x, y, width, height, in device pixels.
pub type Rect = (u32, u32, u32, u32);

/// The source pixels a destination pixel covers along one axis, with their
/// shares in 256ths: `d` of `dn` destination pixels over `sn` source pixels
/// from `s0`. Scaling down, each destination pixel averages the source
/// pixels under it (a box filter: picking one of them made small text
/// unreadable); scaling up, it's the nearest one.
fn taps(d: i32, s0: f64, sn: f64, dn: u32, max: u32) -> Vec<(u32, u32)> {
    let k = sn / dn as f64;
    let a = s0 + d as f64 * k;
    if k <= 1.0 {
        return vec![(((a + 0.5 * k) as u32).min(max - 1), 256)];
    }
    let b = a + k;
    let mut out: Vec<(u32, u32)> = Vec::new();
    for i in a.floor() as i64..b.ceil() as i64 {
        let cover = (b.min(i as f64 + 1.0) - a.max(i as f64)).max(0.0);
        let w = (cover / k * 256.0).round() as u32;
        if w > 0 {
            out.push(((i.max(0) as u32).min(max - 1), w));
        }
    }
    // The shares add up to exactly 256.
    let sum: u32 = out.iter().map(|t| t.1).sum();
    if let Some(big) = out.iter_mut().max_by_key(|t| t.1) {
        big.1 = (big.1 + 256).saturating_sub(sum);
    }
    out
}

/// How `blit` puts pixels down.
#[derive(Clone, Copy)]
pub(super) struct Paint {
    /// Blend with what's there (otherwise replace it).
    pub(super) blend: bool,
    /// Fade the source by this much; 255 doesn't.
    pub(super) alpha: u8,
}

impl Paint {
    #[inline]
    fn put(self, dst: &mut [u8], src: [u8; 4]) {
        // (Premultiplied: a fade applies to every channel.)
        let src = if self.alpha == 255 { src } else { src.map(|v| ((v as u32 * self.alpha as u32 + 127) / 255) as u8) };
        let alpha = src[3] as u32;
        if !self.blend || alpha == 255 {
            dst.copy_from_slice(&src);
        } else if alpha > 0 {
            for (d, v) in dst.iter_mut().zip(src) {
                *d = (v as u32 + *d as u32 * (255 - alpha) / 255).min(255) as u8;
            }
        }
    }
}

/// Whether none of them is see-through. (Looked at many at a time: one by one
/// took longer than copying them.)
pub fn solid(px: &[[u8; 4]]) -> bool {
    const ALPHA: u32 = u32::from_ne_bytes([0, 0, 0, 255]);
    px.chunks(1024).all(|part| part.iter().fold(!0, |all, p| all & u32::from_ne_bytes(*p)) & ALPHA == ALPHA)
}

/// Put a row of pixels down as is. Windows are opaque but for their edges,
/// and subsurfaces often have big see-through parts: both go in one piece.
fn put_row(dst: &mut [u8], src: &[u8], paint: Paint) {
    if !paint.blend && paint.alpha == 255 {
        dst.copy_from_slice(src);
        return;
    }
    if paint.alpha == 255 && solid(src.as_chunks().0) {
        dst.copy_from_slice(src);
        return;
    }
    const RUN: usize = 16 * 4;
    for (d, s) in dst.chunks_mut(RUN).zip(src.chunks(RUN)) {
        if paint.alpha == 255 {
            let alphas = s.as_chunks::<4>().0.iter().map(|p| p[3]);
            if alphas.clone().fold(255, |a, b| a & b) == 255 {
                d.copy_from_slice(s);
                continue;
            }
            if alphas.fold(0, |a, b| a | b) == 0 {
                continue;
            }
        }
        for (d, s) in d.as_chunks_mut::<4>().0.iter_mut().zip(s.as_chunks::<4>().0) {
            paint.put(d, *s);
        }
    }
}

/// Whether a surface is meant to be shown pixel for pixel: the same size,
/// or a pixel off. (At a fractional scale the app and WebDE each round the
/// size; scaling by that one pixel would only blur the picture.)
pub(super) fn pixel_for_pixel((sx, sy, sw, sh): (f64, f64, f64, f64), dw: u32, dh: u32) -> bool {
    let off = (sw - dw as f64).abs().max((sh - dh as f64).abs());
    sx.fract() == 0.0 && sy.fract() == 0.0 && (off == 0.0 || (off <= 1.0 && dw.max(dh) >= 64))
}

/// Copy (or alpha-blend) `src_rect` of `src` into `dst_rect` of `dst`,
/// limited to `clip`: as is at the same size, averaging when smaller
/// (`taps`), nearest-neighbour when bigger.
pub(super) fn blit(dst: &mut Image, src: &Image, src_rect: (f64, f64, f64, f64), dst_rect: (i32, i32, u32, u32), paint: Paint, clip: R) {
    let (sx0, sy0, sw, sh) = src_rect;
    let (dx0, dy0, dw, dh) = dst_rect;
    let Some(a) = R::new(dx0, dy0, dw as i32, dh as i32)
        .intersect(clip)
        .and_then(|r| r.intersect(R::new(0, 0, dst.w as i32, dst.h as i32)))
    else {
        return;
    };
    if src.w == 0 || src.h == 0 {
        return;
    }
    if (src.w, src.h) == (1, 1) {
        // One colour: what players put behind a video, and apps behind all.
        let colour: [u8; 4] = src.px[..4].try_into().unwrap();
        for ty in a.y..a.y + a.h {
            let d = ((ty as u32 * dst.w + a.x as u32) * 4) as usize;
            let row = dst.px[d..d + a.w as usize * 4].as_chunks_mut::<4>().0;
            if !paint.blend && paint.alpha == 255 {
                row.fill(colour);
            } else {
                row.iter_mut().for_each(|p| paint.put(p, colour));
            }
        }
        return;
    }
    if pixel_for_pixel(src_rect, dw, dh) {
        // The last column and row are repeated if there's one too few.
        let last = |s0: f64, sn: f64, max: u32| ((s0 + sn) as i32).min(max as i32) - 1;
        let (x1, y1) = (last(sx0, sw, src.w), last(sy0, sh, src.h));
        let x = (a.x - dx0 + sx0 as i32).min(x1).max(0);
        let n = a.w.min(x1 + 1 - x).max(0) as usize * 4;
        for ty in a.y..a.y + a.h {
            let y = (ty - dy0 + sy0 as i32).min(y1).max(0);
            let s = (y as usize * src.w as usize + x as usize) * 4;
            let d = ((ty as u32 * dst.w + a.x as u32) * 4) as usize;
            put_row(&mut dst.px[d..d + n], &src.px[s..s + n], paint);
            if n < a.w as usize * 4 && n >= 4 {
                let edge: [u8; 4] = src.px[s + n - 4..s + n].try_into().unwrap();
                for p in dst.px[d + n..d + a.w as usize * 4].as_chunks_mut::<4>().0 {
                    paint.put(p, edge);
                }
            }
        }
        return;
    }
    if sw > dw as f64 + 0.5 || sh > dh as f64 + 0.5 {
        let cols: Vec<Vec<(u32, u32)>> = (a.x..a.x + a.w).map(|tx| taps(tx - dx0, sx0, sw, dw, src.w)).collect();
        for ty in a.y..a.y + a.h {
            let rows = taps(ty - dy0, sy0, sh, dh, src.h);
            let drow = ((ty as u32 * dst.w + a.x as u32) * 4) as usize;
            for (i, col) in cols.iter().enumerate() {
                let mut acc = [0u32; 4];
                for &(sy, wy) in &rows {
                    let srow = (sy * src.w) as usize * 4;
                    for &(sx, wx) in col {
                        let si = srow + sx as usize * 4;
                        let w = wy * wx;
                        for (a, &v) in acc.iter_mut().zip(&src.px[si..si + 4]) {
                            *a += v as u32 * w;
                        }
                    }
                }
                let p = acc.map(|v| ((v + 32768) >> 16).min(255) as u8);
                let di = drow + i * 4;
                paint.put(&mut dst.px[di..di + 4], p);
            }
        }
        return;
    }
    let sample = |d: i32, s0: f64, sn: f64, dn: u32, max: u32| {
        ((s0 + (d as f64 + 0.5) * sn / dn as f64) as u32).min(max - 1)
    };
    let cols: Vec<usize> = (a.x..a.x + a.w).map(|tx| sample(tx - dx0, sx0, sw, dw, src.w) as usize * 4).collect();
    for ty in a.y..a.y + a.h {
        let srow = (sample(ty - dy0, sy0, sh, dh, src.h) * src.w) as usize * 4;
        let drow = ((ty as u32 * dst.w + a.x as u32) * 4) as usize;
        for (i, &c) in cols.iter().enumerate() {
            let si = srow + c;
            let di = drow + i * 4;
            paint.put(&mut dst.px[di..di + 4], [src.px[si], src.px[si + 1], src.px[si + 2], src.px[si + 3]]);
        }
    }
}

/// The pixels of rectangle `r`, row by row.
pub fn extract(img: &Image, r: R) -> Vec<u8> {
    let mut out = Vec::with_capacity((r.w * r.h * 4) as usize);
    for y in r.y..r.y + r.h {
        let i = ((y as u32 * img.w + r.x as u32) * 4) as usize;
        out.extend_from_slice(&img.px[i..i + r.w as usize * 4]);
    }
    out
}

/// Bounding box of the pixels that differ between two sets of rows.
/// `rows(i)` gives the i-th row of each.
fn diff_rows<'a>(n: u32, w: u32, rows: impl Fn(u32) -> (&'a [u8], &'a [u8])) -> Option<(u32, u32, u32, u32)> {
    let (mut x0, mut y0, mut x1, mut y1) = (u32::MAX, u32::MAX, 0, 0);
    for y in 0..n {
        let (a, b) = rows(y);
        if a == b {
            continue;
        }
        y0 = y0.min(y);
        y1 = y;
        let first = a.as_chunks::<4>().0.iter().zip(b.as_chunks::<4>().0).position(|(p, q)| p != q).unwrap() as u32;
        let last = w - 1 - a.as_chunks::<4>().0.iter().rev().zip(b.as_chunks::<4>().0.iter().rev()).position(|(p, q)| p != q).unwrap() as u32;
        x0 = x0.min(first);
        x1 = x1.max(last);
    }
    (y0 != u32::MAX).then(|| (x0, y0, x1 - x0 + 1, y1 - y0 + 1))
}

/// Rectangle list (x, y, w, h) covering the pixels that differ in `r`
/// between `old` (rows of `r` only, if `old_is_region`, else a whole image
/// like `img`) and `img`. Separate changes (a spinner here, a hover
/// highlight there) give separate rectangles rather than one box spanning
/// both, as long as that saves a good part of the area.
pub(super) fn diff_rects(old: &[u8], old_is_region: bool, img: &Image, r: R) -> Vec<Rect> {
    const T: u32 = 64; // tile size
    let (rw, rh) = (r.w as u32, r.h as u32);
    let (tw, th) = (rw.div_ceil(T), rh.div_ceil(T));
    let row_len = rw as usize * 4;
    let old_row = |y: u32| -> &[u8] {
        if old_is_region {
            &old[y as usize * row_len..(y as usize + 1) * row_len]
        } else {
            let i = (((r.y as u32 + y) * img.w + r.x as u32) * 4) as usize;
            &old[i..i + row_len]
        }
    };
    let new_row = |y: u32| -> &[u8] {
        let i = (((r.y as u32 + y) * img.w + r.x as u32) * 4) as usize;
        &img.px[i..i + row_len]
    };
    // Changed tiles.
    let mut tiles = vec![false; (tw * th) as usize];
    let mut any = false;
    for y in 0..rh {
        let (a, b) = (old_row(y), new_row(y));
        if a == b {
            continue;
        }
        for tx in 0..tw {
            let s = (tx * T * 4) as usize;
            let e = (((tx + 1) * T).min(rw) * 4) as usize;
            if a[s..e] != b[s..e] {
                tiles[((y / T) * tw + tx) as usize] = true;
                any = true;
            }
        }
    }
    if !any {
        return Vec::new();
    }
    // Connected groups of changed tiles → bounding boxes (in tiles).
    let mut seen = vec![false; tiles.len()];
    let mut boxes: Vec<(u32, u32, u32, u32)> = Vec::new(); // x0, y0, x1, y1 inclusive
    for start in 0..tiles.len() {
        if !tiles[start] || seen[start] {
            continue;
        }
        let mut stack = vec![start];
        seen[start] = true;
        let (mut x0, mut y0, mut x1, mut y1) = (u32::MAX, u32::MAX, 0, 0);
        while let Some(i) = stack.pop() {
            let (x, y) = (i as u32 % tw, i as u32 / tw);
            (x0, y0, x1, y1) = (x0.min(x), y0.min(y), x1.max(x), y1.max(y));
            let mut visit = |nx: u32, ny: u32| {
                let j = (ny * tw + nx) as usize;
                if tiles[j] && !seen[j] {
                    seen[j] = true;
                    stack.push(j);
                }
            };
            if x > 0 { visit(x - 1, y); }
            if x + 1 < tw { visit(x + 1, y); }
            if y > 0 { visit(x, y - 1); }
            if y + 1 < th { visit(x, y + 1); }
        }
        boxes.push((x0, y0, x1, y1));
    }
    // Merge boxes while that costs little (or there are too many).
    let area = |b: (u32, u32, u32, u32)| ((b.2 - b.0 + 1) * (b.3 - b.1 + 1)) as i64;
    let union = |a: (u32, u32, u32, u32), b: (u32, u32, u32, u32)| (a.0.min(b.0), a.1.min(b.1), a.2.max(b.2), a.3.max(b.3));
    loop {
        let mut best: Option<(usize, usize, i64)> = None;
        for i in 0..boxes.len() {
            for j in i + 1..boxes.len() {
                let extra = area(union(boxes[i], boxes[j])) - area(boxes[i]) - area(boxes[j]);
                if best.is_none_or(|(_, _, e)| extra < e) {
                    best = Some((i, j, extra));
                }
            }
        }
        match best {
            Some((i, j, extra)) if extra <= 1 || boxes.len() > 8 => {
                let u = union(boxes[i], boxes[j]);
                boxes.swap_remove(j);
                boxes[i] = u;
            }
            _ => break,
        }
    }
    // Tighten each box to the pixels that actually changed.
    boxes
        .into_iter()
        .filter_map(|(x0, y0, x1, y1)| {
            let (bx, by) = (x0 * T, y0 * T);
            let (bw, bh) = (((x1 + 1) * T).min(rw) - bx, ((y1 + 1) * T).min(rh) - by);
            let off = (bx * 4) as usize..((bx + bw) * 4) as usize;
            diff_rows(bh, bw, |y| (&old_row(by + y)[off.clone()], &new_row(by + y)[off.clone()]))
                .map(|(x, y, w, h)| (x + bx + r.x as u32, y + by + r.y as u32, w, h))
        })
        .collect()
}

pub fn unpremultiply(p: &[u8], out: &mut Vec<u8>) {
    out.extend_from_slice(&straight([p[0], p[1], p[2], p[3]]));
}

/// One pixel, its colour no longer darkened by its opacity.
pub fn straight(p: [u8; 4]) -> [u8; 4] {
    let a = p[3] as u32;
    if a == 255 || a == 0 {
        return p;
    }
    let un = |c: u8| ((c as u32 * 255 + a / 2) / a).min(255) as u8;
    [un(p[0]), un(p[1]), un(p[2]), p[3]]
}

/// Binary cursor message:
/// u8 kind=2 | u32 w | u32 h | i32 hotspot x | i32 hotspot y | RGBA (straight alpha)
pub fn encode_cursor(img: &Image, hotspot: Point<i32, Logical>) -> Vec<u8> {
    let mut out = vec![2u8];
    for v in [img.w, img.h, hotspot.x as u32, hotspot.y as u32] {
        out.extend_from_slice(&v.to_le_bytes());
    }
    for p in img.px.as_chunks::<4>().0 {
        unpremultiply(p, &mut out);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const COPY: Paint = Paint { blend: false, alpha: 255 };

    fn checker(w: u32, h: u32) -> Image {
        let mut px = Vec::new();
        for y in 0..h {
            for x in 0..w {
                let v = if (x + y) % 2 == 0 { 255 } else { 0 };
                px.extend_from_slice(&[v, v, v, 255]);
            }
        }
        Image { w, h, px }
    }

    #[test]
    fn a_window_without_its_middle_is_its_edges() {
        let window = R::new(0, 0, 100, 80);
        let edges = window.without(R::new(10, 5, 80, 60));
        assert_eq!(edges, [R::new(0, 0, 100, 5), R::new(0, 65, 100, 15), R::new(0, 5, 10, 60), R::new(90, 5, 10, 60)]);
        assert_eq!(edges.iter().map(|r| r.w * r.h).sum::<i32>(), 100 * 80 - 80 * 60);
        assert!(window.without(window).is_empty());
        assert_eq!(window.without(R::new(200, 0, 9, 9)), [window]);
    }

    #[test]
    fn scaling_down_averages() {
        // One-pixel black and white squares, at half size: grey, not one
        // of the two (which made text unreadable at a lower resolution).
        let src = checker(8, 8);
        let mut dst = Image { w: 4, h: 4, px: vec![0; 64] };
        blit(&mut dst, &src, (0.0, 0.0, 8.0, 8.0), (0, 0, 4, 4), COPY, R::new(0, 0, 4, 4));
        for p in dst.px.chunks(4) {
            assert!((120..=135).contains(&p[0]), "grey, got {p:?}");
            assert_eq!(p[3], 255);
        }
        // At 75 %, still no pure black or white.
        let mut dst = Image { w: 6, h: 6, px: vec![0; 144] };
        blit(&mut dst, &src, (0.0, 0.0, 8.0, 8.0), (0, 0, 6, 6), COPY, R::new(0, 0, 6, 6));
        assert!(dst.px.chunks(4).all(|p| (64..=192).contains(&p[0])), "{:?}", dst.px);
    }

    #[test]
    fn same_size_and_scaling_up_copy() {
        let src = checker(4, 4);
        let mut dst = Image { w: 4, h: 4, px: vec![0; 64] };
        blit(&mut dst, &src, (0.0, 0.0, 4.0, 4.0), (0, 0, 4, 4), COPY, R::new(0, 0, 4, 4));
        assert_eq!(dst.px, src.px);
        let mut dst = Image { w: 8, h: 8, px: vec![0; 256] };
        blit(&mut dst, &src, (0.0, 0.0, 4.0, 4.0), (0, 0, 8, 8), COPY, R::new(0, 0, 8, 8));
        assert_eq!(&dst.px[0..8], &[255, 255, 255, 255, 255, 255, 255, 255]);
    }

    #[test]
    fn a_pixel_off_copies() {
        // What rounding a fractional scale gives: no scaling, so no blur.
        let src = checker(100, 80);
        for (w, h) in [(99, 80), (99, 79), (100, 81), (101, 81)] {
            let mut dst = Image { w, h, px: vec![0; (w * h * 4) as usize] };
            let clip = R::new(0, 0, w as i32, h as i32);
            blit(&mut dst, &src, (0.0, 0.0, 100.0, 80.0), (0, 0, w, h), COPY, clip);
            let at = |i: &Image, x: u32, y: u32| i.px[((y * i.w + x) * 4) as usize];
            for (x, y) in [(0, 0), (1, 0), (97, 78), (98, 78)] {
                assert_eq!(at(&dst, x, y), at(&src, x, y), "{w}x{h} at {x},{y}");
            }
            assert_eq!(at(&dst, w - 1, h - 1), at(&src, (w - 1).min(99), (h - 1).min(79)));
            // Part of it gives the same pixels as all of it.
            let mut part = dst.clone();
            let r = R::new(60, 40, w as i32 - 60, h as i32 - 40);
            for y in 40..h {
                let i = ((y * w + 60) * 4) as usize;
                part.px[i..i + (w as usize - 60) * 4].fill(7);
            }
            blit(&mut part, &src, (0.0, 0.0, 100.0, 80.0), (0, 0, w, h), COPY, r);
            assert!(part.px == dst.px);
        }
    }

    #[test]
    fn blending_in_runs() {
        // Solid, see-through and half of each, as one by one.
        let mut src = Image { w: 80, h: 1, px: Vec::new() };
        for x in 0..80u8 {
            src.px.extend_from_slice(&match x { 0..20 => [9, x, 9, 255], 20..50 => [0; 4], _ => [5, x / 2, 5, 128] });
        }
        for alpha in [255, 100] {
            let paint = Paint { blend: true, alpha };
            let mut dst = checker(80, 1);
            let mut want = dst.clone();
            blit(&mut dst, &src, (0.0, 0.0, 80.0, 1.0), (0, 0, 80, 1), paint, R::new(0, 0, 80, 1));
            for (d, s) in want.px.as_chunks_mut::<4>().0.iter_mut().zip(src.px.as_chunks::<4>().0) {
                paint.put(d, *s);
            }
            assert!(dst.px == want.px);
        }
    }

    #[test]
    fn fading() {
        let one = |px: [u8; 4]| Image { w: 1, h: 1, px: px.to_vec() };
        let (whole, at) = ((0.0, 0.0, 1.0, 1.0), (0, 0, 1, 1));
        let clip = R::new(0, 0, 1, 1);
        // Half green over blue, then half of nothing but green.
        let mut dst = one([0, 0, 255, 255]);
        blit(&mut dst, &one([0, 255, 0, 255]), whole, at, Paint { blend: true, alpha: 128 }, clip);
        assert_eq!(dst.px, [0, 128, 127, 255]);
        blit(&mut dst, &one([0, 255, 0, 255]), whole, at, Paint { blend: false, alpha: 128 }, clip);
        assert_eq!(dst.px, [0, 128, 0, 128]);
        // Faded out: what's below shows.
        let mut dst = one([0, 0, 255, 255]);
        blit(&mut dst, &one([0, 255, 0, 255]), whole, at, Paint { blend: true, alpha: 0 }, clip);
        assert_eq!(dst.px, [0, 0, 255, 255]);
    }
}
