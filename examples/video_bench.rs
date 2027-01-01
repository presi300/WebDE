#![allow(dead_code)]
// Video encoder speed (each encoder, H.264 and HEVC) on synthetic frames:
//   cargo run --release --example video_bench [-- WIDTH HEIGHT]
#[path = "../src/config.rs"] mod config;
#[path = "../src/picture"]
mod picture {
    pub mod pixels;
    pub mod vaapi;
    pub mod video;
    pub mod vulkan;
    pub mod vulkan_frames;
    pub mod x264;
    pub mod yuv;
}
/// What config.rs needs from logging.rs (all of it would pull in the rest
/// of WebDE).
mod logging {
    pub const LEVELS: &[&str] = &["error", "warn", "info", "debug", "trace"];
}
use picture::video;
use std::time::Instant;

fn main() {
    video::init_logging();
    let args: Vec<u32> = std::env::args().skip(1).filter_map(|a| a.parse().ok()).collect();
    let (w, h) = if args.len() == 2 { (args[0], args[1]) } else { (1921, 1080) }; // odd width on purpose
    let all = video::Kind::ALL.into_iter().flat_map(|k| [(k, false), (k, true)]);
    for (kind, hevc) in all.filter(|(k, hevc)| !hevc || k.about().hevc.is_some()) {
        let t = Instant::now();
        let mut enc = match video::Encoder::new(kind, hevc, (w, h), (w, h), 60, 8000, "/dev/dri/renderD128") {
            Ok(e) => e, Err(e) => { println!("{kind:?} hevc {hevc}: {e}"); continue }
        };
        println!("{kind:?} hevc {hevc}: open {:?}", t.elapsed());
        let mut img = vec![0u8; (w * h * 4) as usize];
        let (mut total, mut bytes, mut worst) = (0.0, 0, 0.0f64);
        for f in 0..120u32 {
            // moving gradient + a moving box
            for y in 0..h { for x in 0..w {
                let i = ((y * w + x) * 4) as usize;
                img[i] = (x + f * 4) as u8; img[i + 1] = (y + f * 2) as u8; img[i + 2] = ((x ^ y) as u8).wrapping_add(f as u8); img[i + 3] = 255;
            }}
            let t = Instant::now();
            let (au, key) = enc.encode(&picture::yuv::Frame::new(&img, w, h), None, f as i64 * 16, f == 0 || f == 60).unwrap();
            let ms = t.elapsed().as_secs_f64() * 1000.0;
            assert!(!au.is_empty(), "no output for frame {f} (encoder buffering)");
            if f == 0 || f == 60 { assert!(key, "frame {f} not key"); }
            total += ms; worst = worst.max(ms); bytes += au.len();
        }
        println!("  per frame avg {:.2} ms worst {:.2} ms, {:.0} KiB/frame avg", total / 120.0, worst, bytes as f64 / 120.0 / 1024.0);
    }
}
