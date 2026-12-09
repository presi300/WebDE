// Encoder speed/size on real screenshots: cargo run --release --example codec_bench -- a.png ...
use std::time::Instant;

fn main() {
    for path in std::env::args().skip(1) {
        let dec = png::Decoder::new(std::io::BufReader::new(std::fs::File::open(&path).unwrap()));
        let mut r = dec.read_info().unwrap();
        let mut buf = vec![0; r.output_buffer_size().unwrap()];
        let info = r.next_frame(&mut buf).unwrap();
        let (w, h) = (info.width, info.height);
        let rgba: Vec<u8> = match info.color_type {
            png::ColorType::Rgba => buf[..info.buffer_size()].to_vec(),
            png::ColorType::Rgb => buf[..info.buffer_size()].chunks(3).flat_map(|p| [p[0], p[1], p[2], 255]).collect(),
            c => panic!("{c:?}"),
        };
        println!("{path}: {w}x{h} raw {} KiB", rgba.len() / 1024);
        let time = |name: &str, f: &dyn Fn() -> Vec<u8>| {
            let t = Instant::now();
            let mut out = Vec::new();
            for _ in 0..5 { out = f(); }
            let ms = t.elapsed().as_secs_f64() * 1000.0 / 5.0;
            println!("  {name:28} {:7.2} ms  {:7} KiB", ms, out.len() / 1024);
        };
        for (name, comp, filter) in [
            ("png fast/up", png::Compression::Fast, png::Filter::Up),
            ("png fast/adaptive", png::Compression::Fast, png::Filter::Adaptive),
            ("png fast/nofilter", png::Compression::Fast, png::Filter::NoFilter),
        ] {
            time(name, &|| {
                let mut out = Vec::new();
                let mut e = png::Encoder::new(&mut out, w, h);
                e.set_color(png::ColorType::Rgba); e.set_depth(png::BitDepth::Eight);
                e.set_compression(comp); e.set_filter(filter);
                e.write_header().unwrap().write_image_data(&rgba).unwrap();
                out
            });
        }
        for (name, comp) in [("png balanced/adaptive", png::Compression::Balanced), ("png high/adaptive", png::Compression::High)] {
            time(name, &|| {
                let mut out = Vec::new();
                let mut e = png::Encoder::new(&mut out, w, h);
                e.set_color(png::ColorType::Rgba); e.set_compression(comp); e.set_filter(png::Filter::Adaptive);
                e.write_header().unwrap().write_image_data(&rgba).unwrap();
                out
            });
        }
        for m in [0, 1] {
            time(&format!("webp lossless m{m}"), &|| {
                let mut cfg = webp::WebPConfig::new().unwrap();
                cfg.lossless = 1; cfg.method = m; cfg.quality = 0.0; cfg.exact = 1;
                webp::Encoder::from_rgba(&rgba, w, h).encode_advanced(&cfg).unwrap().to_vec()
            });
        }
        let rgb: Vec<u8> = rgba.chunks(4).flat_map(|p| [p[0], p[1], p[2]]).collect();
        time("png fast/up RGB", &|| {
            let mut out = Vec::new();
            let mut e = png::Encoder::new(&mut out, w, h);
            e.set_color(png::ColorType::Rgb); e.set_compression(png::Compression::Fast); e.set_filter(png::Filter::Up);
            e.write_header().unwrap().write_image_data(&rgb).unwrap();
            out
        });
        for q in [90, 75, 50] {
            time(&format!("jpeg q{q} 4:2:0"), &|| {
                let img = turbojpeg::Image { pixels: &rgba[..], width: w as usize, pitch: w as usize * 4, height: h as usize, format: turbojpeg::PixelFormat::RGBA };
                turbojpeg::compress(img, q, turbojpeg::Subsamp::Sub2x2).unwrap().to_vec()
            });
        }
        time("jpeg q85 4:4:4", &|| {
            let img = turbojpeg::Image { pixels: &rgba[..], width: w as usize, pitch: w as usize * 4, height: h as usize, format: turbojpeg::PixelFormat::RGBA };
            turbojpeg::compress(img, 85, turbojpeg::Subsamp::None).unwrap().to_vec()
        });
    }
}
