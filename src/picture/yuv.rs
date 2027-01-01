//! A window's colours as video wants them: brightness (Y) for each pixel, and
//! the colour (U and V) for each two by two. In BT.601, limited range, which is
//! what the video is marked as (video.rs, `MATRIX`).
//!
//! swscale can do it too, and did; it works through frames several times over,
//! and took several times as long. It still scales.
//!
//! Only parts of a frame can be converted, over the one before: for a window in
//! which little moves, that's all there is to do.

use super::pixels::R;

/// How much of red, green and blue is in each, in 65536ths.
const Y: [i32; 3] = [16829, 33039, 6416];
const U: [i32; 3] = [-9714, -19070, 28784];
const V: [i32; 3] = [28784, -24103, -4681];

/// A frame's RGBA pixels.
pub struct Frame<'a> {
    pub rgba: &'a [u8],
    pub w: usize,
    pub h: usize,
    /// Bytes from one row to the next.
    pub stride: usize,
    /// Its first row is its lowest.
    pub flipped: bool,
}

impl<'a> Frame<'a> {
    /// One without gaps between its rows.
    pub fn new(rgba: &'a [u8], w: u32, h: u32) -> Self {
        Frame { rgba, w: w as usize, h: h as usize, stride: w as usize * 4, flipped: false }
    }

    /// Pixels `x0` to `x1` of a row; below the last, that's repeated.
    #[inline(always)]
    fn row(&self, y: usize, x0: usize, x1: usize) -> &[[u8; 4]] {
        let y = y.min(self.h - 1);
        let y = if self.flipped { self.h - 1 - y } else { y };
        self.rgba[y * self.stride + x0 * 4..y * self.stride + x1 * 4].as_chunks().0
    }
}

/// Rows of bytes, `stride` apart.
pub struct Plane<'a> {
    pub px: &'a mut [u8],
    pub stride: usize,
}

/// A video frame to fill, of the frame's size rounded up to even.
pub struct Video<'a> {
    pub y: Plane<'a>,
    pub uv: Colour<'a>,
}

pub enum Colour<'a> {
    /// U and V in turns (NV12).
    Together(Plane<'a>),
    /// Each by itself (YUV420P).
    Apart(Plane<'a>, Plane<'a>),
}

/// Convert `part` of a frame, and what shares its colour with it.
pub fn convert(from: &Frame, part: R, to: &mut Video) {
    #[cfg(target_arch = "x86_64")]
    if std::arch::is_x86_feature_detected!("avx2") {
        // SAFETY: the CPU has it.
        return unsafe { convert_avx2(from, part, to) };
    }
    rows(from, part, to);
}

/// The same code; the compiler makes it work on twice as many pixels at once
/// or more.
#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2")]
fn convert_avx2(from: &Frame, part: R, to: &mut Video) {
    rows(from, part, to);
}

#[inline(always)]
fn rows(from: &Frame, part: R, to: &mut Video) {
    let Some(part) = part.intersect(R::new(0, 0, from.w as i32, from.h as i32)) else { return };
    let (x0, y0) = (part.x as usize & !1, part.y as usize & !1);
    let (x1, y1) = ((part.x + part.w) as usize, (part.y + part.h) as usize);
    // Whole pairs up to `even`; the last column of an odd width is one with itself.
    let even = if x1 == from.w { x1 & !1 } else { x1.next_multiple_of(2) };
    for y in (y0..y1).step_by(2) {
        for y in [y, y + 1] {
            let row = from.row(y, x0, x1.max(even));
            let out = &mut to.y.px[y * to.y.stride..][x0..x1.next_multiple_of(2)];
            luma(row, out);
            if even < x1 {
                out[x1 - x0] = out[x1 - x0 - 1];
            }
        }
        let (above, below) = (from.row(y, x0, even), from.row(y + 1, x0, even));
        let last = (even < x1).then(|| [from.row(y, even, x1)[0], from.row(y + 1, even, x1)[0]]).map(|[a, b]| {
            let sum = sum(&[a, a], &[b, b]);
            (chroma(U, sum), chroma(V, sum))
        });
        let pairs = above.as_chunks::<2>().0.iter().zip(below.as_chunks::<2>().0);
        let (at, n) = (x0 / 2, x1.div_ceil(2) - x0 / 2);
        match &mut to.uv {
            Colour::Together(p) => {
                let out = p.px[y / 2 * p.stride..][at * 2..(at + n) * 2].as_chunks_mut::<2>().0;
                for (out, (a, b)) in out.iter_mut().zip(pairs) {
                    let sum = sum(a, b);
                    *out = [chroma(U, sum), chroma(V, sum)];
                }
                if let Some((u, v)) = last {
                    out[n - 1] = [u, v];
                }
            }
            Colour::Apart(u, v) => {
                let us = &mut u.px[y / 2 * u.stride..][at..at + n];
                let vs = &mut v.px[y / 2 * v.stride..][at..at + n];
                for ((u, v), (a, b)) in us.iter_mut().zip(vs.iter_mut()).zip(pairs) {
                    let sum = sum(a, b);
                    (*u, *v) = (chroma(U, sum), chroma(V, sum));
                }
                if let Some((u, v)) = last {
                    (us[n - 1], vs[n - 1]) = (u, v);
                }
            }
        }
    }
}

#[inline(always)]
fn luma(row: &[[u8; 4]], out: &mut [u8]) {
    for (out, p) in out.iter_mut().zip(row) {
        *out = ((p[0] as i32 * Y[0] + p[1] as i32 * Y[1] + p[2] as i32 * Y[2] + (16 << 16) + (1 << 15)) >> 16) as u8;
    }
}

/// Red, green and blue of four pixels together.
#[inline(always)]
fn sum(a: &[[u8; 4]; 2], b: &[[u8; 4]; 2]) -> [i32; 3] {
    [0, 1, 2].map(|c| a[0][c] as i32 + a[1][c] as i32 + b[0][c] as i32 + b[1][c] as i32)
}

/// U or V of such a sum.
#[inline(always)]
fn chroma(share: [i32; 3], sum: [i32; 3]) -> u8 {
    ((sum[0] * share[0] + sum[1] * share[1] + sum[2] * share[2] + (128 << 18) + (1 << 17)) >> 18) as u8
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Noise, the same each time.
    fn noise(n: usize, mut seed: u32) -> Vec<u8> {
        (0..n).map(|_| { seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223); (seed >> 24) as u8 }).collect()
    }

    /// Its Y, U and V planes, with `parts` converted over `before`.
    fn converted(f: &Frame, parts: &[R], before: Option<[Vec<u8>; 3]>, together: bool) -> [Vec<u8>; 3] {
        let (w, h) = (f.w.next_multiple_of(2), f.h.next_multiple_of(2));
        let [mut y, mut u, mut v] = before.unwrap_or_else(|| [vec![0; w * h], vec![0; w * h / 4], vec![0; w * h / 4]]);
        let mut uv: Vec<u8> = u.iter().zip(&v).flat_map(|(u, v)| [*u, *v]).collect();
        let colour = if together {
            Colour::Together(Plane { px: &mut uv, stride: w })
        } else {
            Colour::Apart(Plane { px: &mut u, stride: w / 2 }, Plane { px: &mut v, stride: w / 2 })
        };
        let mut to = Video { y: Plane { px: &mut y, stride: w }, uv: colour };
        parts.iter().for_each(|r| convert(f, *r, &mut to));
        if together {
            (u, v) = uv.as_chunks::<2>().0.iter().map(|[u, v]| (*u, *v)).unzip();
        }
        [y, u, v]
    }

    #[test]
    fn colours_are_those_of_the_standard() {
        for (w, h) in [(64, 6), (37, 5), (1, 1), (2, 3)] {
            let rgba = noise(w * h * 4, 7);
            let f = Frame { rgba: &rgba, w, h, stride: w * 4, flipped: false };
            let all = R::new(0, 0, w as i32, h as i32);
            let got = converted(&f, &[all], None, true);
            assert!(got == converted(&f, &[all], None, false), "{w}x{h}: both layouts");
            let ew = w.next_multiple_of(2);
            let at = |x: usize, y: usize| [0, 1, 2].map(|c| rgba[(y.min(h - 1) * w + x.min(w - 1)) * 4 + c] as f64);
            let bright = |[r, g, b]: [f64; 3]| 0.299 * r + 0.587 * g + 0.114 * b;
            let near = |got: u8, want: f64, what: &str| assert!((got as f64 - want).abs() <= 0.52, "{w}x{h}, {what}: {got}, not {want}");
            for (i, got) in got[0].iter().enumerate() {
                near(*got, 16.0 + bright(at(i % ew, i / ew)) * 219.0 / 255.0, "Y");
            }
            for (i, (u, v)) in got[1].iter().zip(&got[2]).enumerate() {
                let (x, y) = (i % (ew / 2) * 2, i / (ew / 2) * 2);
                let four = [at(x, y), at(x + 1, y), at(x, y + 1), at(x + 1, y + 1)];
                let p = [0, 1, 2].map(|c| four.iter().map(|p| p[c]).sum::<f64>() / 4.0);
                near(*u, 128.0 + (p[2] - bright(p)) / 1.772 * 224.0 / 255.0, "U");
                near(*v, 128.0 + (p[0] - bright(p)) / 1.402 * 224.0 / 255.0, "V");
            }
        }
    }

    #[test]
    fn a_changed_part_comes_out_as_in_the_whole() {
        for (w, h) in [(64usize, 48usize), (63, 47)] {
            let whole = R::new(0, 0, w as i32, h as i32);
            for (n, together) in (0..200u32).map(|n| (n, n % 2 == 0)) {
                let old = noise(w * h * 4, 1);
                let r = noise(4, n + 2);
                let (x, y) = (r[0] as usize % w, r[1] as usize % h);
                let part = R::new(x as i32, y as i32, (r[2] as usize % (w - x) + 1) as i32, (r[3] as usize % (h - y) + 1) as i32);
                let mut new = old.clone();
                let other = noise(w * h * 4, 3);
                for y in y..y + part.h as usize {
                    let row = (y * w + x) * 4..(y * w + x + part.w as usize) * 4;
                    new[row.clone()].copy_from_slice(&other[row]);
                }
                let frame = |rgba| Frame { rgba, w, h, stride: w * 4, flipped: false };
                let before = converted(&frame(&old), &[whole], None, together);
                assert!(converted(&frame(&new), &[part], Some(before), together) == converted(&frame(&new), &[whole], None, together), "{w}x{h}: {part:?}");
            }
        }
    }

    /// What CPUs without the faster instructions get.
    #[test]
    fn it_comes_out_the_same_on_every_cpu() {
        let (w, h) = (101, 31);
        let rgba = noise(w * h * 4, 9);
        let f = Frame { rgba: &rgba, w, h, stride: w * 4, flipped: false };
        let all = R::new(0, 0, w as i32, h as i32);
        let (mut y, mut uv) = (vec![0; 102 * 32], vec![0; 102 * 16]);
        rows(&f, all, &mut Video { y: Plane { px: &mut y, stride: 102 }, uv: Colour::Together(Plane { px: &mut uv, stride: 102 }) });
        let fast = converted(&f, &[all], None, true);
        assert!(y == fast[0] && uv.iter().step_by(2).eq(&fast[1]) && uv.iter().skip(1).step_by(2).eq(&fast[2]));
    }
}
