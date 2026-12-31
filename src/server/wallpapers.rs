//! Wallpapers from the server: the pictures installed on it, and one
//! picture for the page, scaled down to its screen (or to a preview), as
//! those files are often far bigger than any screen showing them.
//!
//! Decoding is FFmpeg's, as everywhere else in WebDE. What it can't read but
//! browsers can (SVG, AVIF) is sent as it is.

// FFmpeg's constants have integer types that differ between its versions.
#![allow(clippy::unnecessary_cast)]

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::ptr;
use std::sync::Mutex;

use ffmpeg_sys_next as ff;
use serde_json::{Value as Json, json};

use crate::icons::data_dirs;

/// The folders in the data dirs that hold wallpapers: GNOME's and most
/// distributions', and KDE's.
const FOLDERS: [&str; 2] = ["backgrounds", "wallpapers"];
/// How deep they're searched (distributions sort theirs by release and theme).
const MAX_DEPTH: usize = 4;
/// At most this many are listed.
const MAX_LISTED: usize = 500;
/// Files bigger than this aren't read.
const MAX_FILE: u64 = 100 << 20;
/// Bigger pictures aren't decoded: a bit over 12K (decoded, one takes
/// hundreds of megabytes).
const MAX_PIXELS: i64 = 90_000_000;
/// The longest side of what's sent: at least a preview, at most 4K.
const SIZES: std::ops::RangeInclusive<u32> = 64..=3840;
/// A picture that's small enough already is sent as it is, up to this many
/// bytes. (GIF and WebP may move, which a JPEG doesn't.)
const KEEP_BYTES: usize = 2 << 20;
/// Others only while a JPEG wouldn't be less than half of it, as of photos
/// saved as PNG; that's not looked at below this many bytes.
const KEEP_ALWAYS: usize = 200 << 10;
/// Those made are kept, up to this many bytes in all: making one from a big
/// photo takes a few hundred milliseconds.
const KEPT_BYTES: usize = 48 << 20;
/// High enough that smooth skies don't show steps.
const JPEG_QUALITY: i32 = 88;
/// FFmpeg's flag for how a picture is scaled. Written out: its binding has
/// another name for each FFmpeg version (the value is the same in all).
const SWS_BICUBIC: i32 = 4;

/// A picture's format, by its first bytes.
#[derive(Clone, Copy, PartialEq, Debug)]
enum Kind { Jpeg, Png, Webp, Gif, Bmp, Tiff, Jxl, Avif, Svg }

impl Kind {
    fn of(data: &[u8]) -> Option<Kind> {
        Some(match data {
            [0xff, 0xd8, 0xff, ..] => Kind::Jpeg,
            [0x89, b'P', b'N', b'G', ..] => Kind::Png,
            [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Kind::Webp,
            [b'G', b'I', b'F', b'8', ..] => Kind::Gif,
            [b'B', b'M', ..] => Kind::Bmp,
            [b'I', b'I', 42, 0, ..] | [b'M', b'M', 0, 42, ..] => Kind::Tiff,
            [0xff, 0x0a, ..] | [0, 0, 0, 12, b'J', b'X', b'L', b' ', ..] => Kind::Jxl,
            [_, _, _, _, b'f', b't', b'y', b'p', b'a', b'v', b'i', b'f' | b's', ..] => Kind::Avif,
            _ => {
                // XML: a comment or a doctype may come before the <svg>.
                let start = String::from_utf8_lossy(&data[..data.len().min(4096)]);
                let text = start.trim_start_matches('\u{feff}').trim_start();
                if text.starts_with('<') && text.contains("<svg") { Kind::Svg } else { return None }
            }
        })
    }

    fn of_name(path: &Path) -> Option<Kind> {
        Some(match path.extension()?.to_str()?.to_lowercase().as_str() {
            "jpg" | "jpeg" => Kind::Jpeg,
            "png" => Kind::Png,
            "webp" => Kind::Webp,
            "gif" => Kind::Gif,
            "bmp" => Kind::Bmp,
            "tif" | "tiff" => Kind::Tiff,
            "jxl" => Kind::Jxl,
            "avif" => Kind::Avif,
            "svg" => Kind::Svg,
            _ => return None,
        })
    }

    /// As browsers know it; None: they don't show it (all of them, at least).
    fn mime(self) -> Option<&'static str> {
        Some(match self {
            Kind::Jpeg => "image/jpeg",
            Kind::Png => "image/png",
            Kind::Webp => "image/webp",
            Kind::Gif => "image/gif",
            Kind::Avif => "image/avif",
            Kind::Svg => "image/svg+xml",
            Kind::Bmp | Kind::Tiff | Kind::Jxl => return None,
        })
    }

    /// FFmpeg's decoder; None: there's none (or this FFmpeg was built
    /// without it, as JPEG XL's often is).
    fn decoder(self) -> Option<*const ff::AVCodec> {
        let id = match self {
            Kind::Jpeg => ff::AVCodecID::AV_CODEC_ID_MJPEG,
            Kind::Png => ff::AVCodecID::AV_CODEC_ID_PNG,
            Kind::Webp => ff::AVCodecID::AV_CODEC_ID_WEBP,
            Kind::Gif => ff::AVCodecID::AV_CODEC_ID_GIF,
            Kind::Bmp => ff::AVCodecID::AV_CODEC_ID_BMP,
            Kind::Tiff => ff::AVCodecID::AV_CODEC_ID_TIFF,
            Kind::Jxl => ff::AVCodecID::AV_CODEC_ID_JPEGXL,
            // (AVIF's container is libavformat's, which WebDE doesn't use.)
            Kind::Avif | Kind::Svg => return None,
        };
        // SAFETY: only looks it up.
        let av = unsafe { ff::avcodec_find_decoder(id) };
        (!av.is_null()).then_some(av)
    }

    fn shown(self) -> bool {
        matches!(self, Kind::Svg | Kind::Avif) || self.decoder().is_some()
    }
}

/// The wallpapers installed on the server: each its name and path.
pub fn installed() -> Json {
    let mut found = Found::default();
    for dir in data_dirs() {
        for folder in FOLDERS {
            found.search(&dir.join(folder), MAX_DEPTH);
        }
    }
    found.list.sort_by_key(|(name, path)| (name.to_lowercase(), path.clone()));
    found.list.iter().map(|(name, path)| json!({"name": name, "path": path})).collect()
}

#[derive(Default)]
struct Found {
    list: Vec<(String, PathBuf)>,
    /// Where the links lead: the same folder is often in several data dirs.
    seen: HashSet<PathBuf>,
}

impl Found {
    fn search(&mut self, dir: &Path, depth: usize) {
        let Ok(entries) = std::fs::read_dir(dir) else { return };
        for path in entries.flatten().map(|e| e.path()) {
            if path.is_dir() {
                // KDE's are folders, with the same picture in several sizes.
                let images = path.join("contents/images");
                if images.is_dir() {
                    if let Some(best) = largest(&images) {
                        self.add(title(&path), best);
                    }
                } else if depth > 1 {
                    self.search(&path, depth - 1);
                }
            } else if path.is_file() && Kind::of_name(&path).is_some_and(Kind::shown) {
                self.add(title(&path.with_extension("")), path);
            }
        }
    }

    fn add(&mut self, name: String, path: PathBuf) {
        // (The page gets the path as text.)
        if self.list.len() < MAX_LISTED && path.to_str().is_some() && self.seen.insert(path.canonicalize().unwrap_or(path.clone())) {
            self.list.push((name, path));
        }
    }
}

/// The biggest picture of a KDE wallpaper, named after its size
/// (`3840x2160.png`); those held upright (for phones) only when there's no other.
fn largest(images: &Path) -> Option<PathBuf> {
    let size = |p: &Path| {
        let (w, h) = p.file_stem()?.to_str()?.split_once('x')?;
        Some((w.parse::<u64>().ok()?, h.parse::<u64>().ok()?))
    };
    std::fs::read_dir(images).ok()?.flatten().map(|e| e.path())
        .filter(|p| p.is_file() && Kind::of_name(p).is_some_and(Kind::shown))
        .max_by_key(|p| size(p).map(|(w, h)| (w >= h, w.saturating_mul(h))))
}

/// A name to show, from a file's or folder's: `blue-hills_4k` is "Blue hills 4k".
fn title(path: &Path) -> String {
    let name = path.file_name().unwrap_or_default().to_string_lossy().replace(['-', '_'], " ");
    let mut chars = name.trim().chars();
    chars.next().map(|c| c.to_uppercase().chain(chars).collect()).unwrap_or_default()
}

/// The picture at `path`, its longest side `size` at most: its type and its
/// bytes. Anything that isn't a picture is an error, with nothing of it told.
pub fn picture(path: &Path, size: u32) -> Result<(&'static str, Vec<u8>), String> {
    // (Opening a pipe or a device could wait forever.)
    let meta = std::fs::metadata(path).map_err(|e| e.to_string())?;
    if !path.is_absolute() || !meta.is_file() {
        return Err("this isn’t a file".into());
    }
    if meta.len() > MAX_FILE {
        return Err("the file is too large".into());
    }
    let size = size.clamp(*SIZES.start(), *SIZES.end());
    let key = Key { path: path.into(), changed: meta.modified().ok(), len: meta.len(), size };
    static KEPT: Mutex<Kept> = Mutex::new(Kept(Vec::new()));
    if let Some(made) = KEPT.lock().unwrap().get(&key) {
        return Ok(made);
    }
    let made = make(path, size)?;
    KEPT.lock().unwrap().keep(key, &made);
    Ok(made)
}

/// Which picture, as the file is now, and how big.
#[derive(PartialEq)]
struct Key { path: PathBuf, changed: Option<std::time::SystemTime>, len: u64, size: u32 }

type Made = (&'static str, Vec<u8>);

/// Pictures made before, the one used last at the end.
struct Kept(Vec<(Key, Made)>);

impl Kept {
    fn get(&mut self, key: &Key) -> Option<Made> {
        let at = self.0.iter().position(|(k, _)| k == key)?;
        let found = self.0.remove(at);
        let made = found.1.clone();
        self.0.push(found);
        Some(made)
    }

    fn keep(&mut self, key: Key, made: &Made) {
        self.0.retain(|(k, _)| *k != key);
        self.0.push((key, made.clone()));
        let mut all: usize = self.0.iter().map(|(_, (_, data))| data.len()).sum();
        while all > KEPT_BYTES {
            all -= self.0.remove(0).1.1.len();
        }
    }
}

fn make(path: &Path, size: u32) -> Result<Made, String> {
    let data = std::fs::read(path).map_err(|e| e.to_string())?;
    let kind = Kind::of(&data).ok_or("not a picture")?;
    crate::picture::video::init_logging();
    let Some(decoder) = kind.decoder() else {
        return kind.mime().map(|m| (m, data)).ok_or("WebDE can't read this kind of picture".into());
    };
    // One at a time: a list of previews asks for many at once.
    static TURN: Mutex<()> = Mutex::new(());
    let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
    let (made, whole) = scaled(decoder, &data, kind, size)?;
    match kind.mime() {
        Some(mime) if whole && data.len() <= if matches!(kind, Kind::Gif | Kind::Webp) { KEEP_BYTES } else { KEEP_ALWAYS } => Ok((mime, data)),
        mime => {
            let ti = turbojpeg::Image { pixels: &made.px[..], width: made.w, pitch: made.w * 4, height: made.h, format: turbojpeg::PixelFormat::RGBA };
            let jpeg = turbojpeg::compress(ti, JPEG_QUALITY, turbojpeg::Subsamp::Sub2x2).map_err(|e| e.to_string())?;
            let keep = if kind == Kind::Jpeg { jpeg_notes(&data) } else { Vec::new() };
            match mime {
                Some(mime) if whole && data.len() <= KEEP_BYTES.min(jpeg.len() * 2) => Ok((mime, data)),
                _ => Ok(("image/jpeg", with_notes(&jpeg, &keep))),
            }
        }
    }
}

/// Decoded and scaled, RGBA, all of it opaque.
struct Pixels { w: usize, h: usize, px: Vec<u8> }

/// What decoding allocates, freed however it ends.
struct Decoding { ctx: *mut ff::AVCodecContext, packet: *mut ff::AVPacket, frame: *mut ff::AVFrame, out: *mut ff::AVFrame, sws: *mut ff::SwsContext }

impl Drop for Decoding {
    fn drop(&mut self) {
        // SAFETY: ours, and these take null.
        unsafe {
            ff::sws_freeContext(self.sws);
            ff::av_frame_free(&mut self.frame);
            ff::av_frame_free(&mut self.out);
            ff::av_packet_free(&mut self.packet);
            ff::avcodec_free_context(&mut self.ctx);
        }
    }
}

fn check(e: i32, what: &str) -> Result<(), String> {
    if e < 0 { Err(format!("{what}: FFmpeg error {e}")) } else { Ok(()) }
}

/// Also whether it's the picture's own size.
fn scaled(decoder: *const ff::AVCodec, data: &[u8], kind: Kind, size: u32) -> Result<(Pixels, bool), String> {
    // JPEGs can be decoded at a half, a quarter or an eighth, far quicker.
    let mut shrink = 0;
    if kind == Kind::Jpeg {
        let head = turbojpeg::read_header(data).map_err(|e| e.to_string())?;
        let longest = head.width.max(head.height);
        while shrink < 3 && longest >> (shrink + 1) >= size as usize {
            shrink += 1;
        }
    }
    // SAFETY: each pointer is checked before it's used, and Decoding frees
    // them; the packet's data is copied (av_new_packet adds the padding
    // decoders read into); what's read of a frame is within its rows.
    unsafe {
        let d = &mut Decoding {
            ctx: ff::avcodec_alloc_context3(decoder), packet: ff::av_packet_alloc(),
            frame: ff::av_frame_alloc(), out: ff::av_frame_alloc(), sws: ptr::null_mut(),
        };
        if d.ctx.is_null() || d.packet.is_null() || d.frame.is_null() || d.out.is_null() {
            return Err("out of memory".into());
        }
        (*d.ctx).thread_count = 1;
        (*d.ctx).max_pixels = MAX_PIXELS;
        (*d.ctx).lowres = shrink;
        check(ff::avcodec_open2(d.ctx, decoder, ptr::null_mut()), "opening the decoder")?;
        check(ff::av_new_packet(d.packet, data.len() as i32), "a packet")?;
        ptr::copy_nonoverlapping(data.as_ptr(), (*d.packet).data, data.len());
        check(ff::avcodec_send_packet(d.ctx, d.packet), "decoding")?;
        check(ff::avcodec_send_packet(d.ctx, ptr::null()), "decoding")?;
        check(ff::avcodec_receive_frame(d.ctx, d.frame), "decoding")?;

        let f = &*d.frame;
        let (w, h) = within((f.width, f.height), size as i32);
        let format = std::mem::transmute::<i32, ff::AVPixelFormat>(f.format);
        let to = ff::AVPixelFormat::AV_PIX_FMT_RGBA;
        d.sws = ff::sws_getContext(f.width, f.height, format, w, h, to, SWS_BICUBIC, ptr::null_mut(), ptr::null_mut(), ptr::null());
        let about = ff::av_pix_fmt_desc_get(format);
        if d.sws.is_null() || about.is_null() {
            return Err(format!("can't convert pixel format {}", f.format));
        }
        if (*about).flags & ff::AV_PIX_FMT_FLAG_RGB as u64 == 0 {
            let full = f.color_range == ff::AVColorRange::AVCOL_RANGE_JPEG;
            let coeffs = ff::sws_getCoefficients(ff::SWS_CS_DEFAULT as i32);
            ff::sws_setColorspaceDetails(d.sws, coeffs, full as i32, coeffs, 1, 0, 1 << 16, 1 << 16);
        }
        // (A frame of FFmpeg's own: it writes whole blocks of pixels, past
        // the end of some rows.)
        let o = &mut *d.out;
        (o.width, o.height, o.format) = (w, h, to as i32);
        check(ff::av_frame_get_buffer(o, 0), "a scaled picture")?;
        check(ff::sws_scale(d.sws, f.data.as_ptr().cast(), f.linesize.as_ptr(), 0, f.height, o.data.as_ptr(), o.linesize.as_ptr()), "scaling")?;
        let mut px = Vec::with_capacity(w as usize * h as usize * 4);
        for row in 0..h as usize {
            px.extend_from_slice(std::slice::from_raw_parts(o.data[0].add(row * o.linesize[0] as usize), w as usize * 4));
        }
        // JPEG has no transparency: what's behind is black.
        for p in px.as_chunks_mut::<4>().0.iter_mut().filter(|p| p[3] != 255) {
            let a = p[3] as u32;
            *p = [(p[0] as u32 * a / 255) as u8, (p[1] as u32 * a / 255) as u8, (p[2] as u32 * a / 255) as u8, 255];
        }
        Ok((Pixels { w: w as usize, h: h as usize, px }, shrink == 0 && (w, h) == (f.width, f.height)))
    }
}

/// A picture's size with its longest side `max` at most.
fn within((w, h): (i32, i32), max: i32) -> (i32, i32) {
    let longest = w.max(h);
    if longest <= max {
        return (w, h);
    }
    let k = |v: i32| ((v as i64 * max as i64 + longest as i64 / 2) / longest as i64).max(1) as i32;
    (k(w), k(h))
}

/// A JPEG's notes on how to show it, which the one made from it needs too:
/// which way up (EXIF: phones turn their pictures that way) and its colours
/// (an ICC profile; only for RGB, which is what the new one is).
fn jpeg_notes(data: &[u8]) -> Vec<u8> {
    let (mut notes, mut profile, mut at) = (Vec::new(), None, 2);
    while let Some(&[0xff, marker, a, b]) = data.get(at..at + 4) {
        let len = 2 + u16::from_be_bytes([a, b]) as usize;
        let Some(segment) = data.get(at..at + len) else { break };
        let body = segment.get(4..).unwrap_or_default();
        let keep = match marker {
            // The picture itself starts.
            0xda => break,
            0xe1 => body.starts_with(b"Exif\0\0"),
            // In several parts when it's long; the first says what it's for.
            0xe2 if body.starts_with(b"ICC_PROFILE\0") => *profile.get_or_insert(body.get(30..34) == Some(b"RGB ")),
            _ => false,
        };
        if keep {
            notes.extend_from_slice(segment);
        }
        at += len;
    }
    notes
}

/// `jpeg` with `notes` after its first segment (JFIF's header).
fn with_notes(jpeg: &[u8], notes: &[u8]) -> Vec<u8> {
    let at = match jpeg {
        [_, _, 0xff, 0xe0, a, b, ..] => 4 + u16::from_be_bytes([*a, *b]) as usize,
        _ => 2,
    };
    [&jpeg[..at], notes, &jpeg[at..]].concat()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("webde-wallpapers-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Red on the left, blue on the right.
    fn halves(w: usize, h: usize) -> Vec<u8> {
        (0..w * h).flat_map(|i| if i % w < w / 2 { [255, 0, 0, 255] } else { [0, 0, 255, 255] }).collect()
    }

    fn png(w: usize, h: usize, px: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        let mut e = png::Encoder::new(&mut out, w as u32, h as u32);
        e.set_color(png::ColorType::Rgba);
        e.write_header().unwrap().write_image_data(px).unwrap();
        out
    }

    fn jpeg(w: usize, h: usize, px: &[u8]) -> Vec<u8> {
        let ti = turbojpeg::Image { pixels: px, width: w, pitch: w * 4, height: h, format: turbojpeg::PixelFormat::RGBA };
        turbojpeg::compress(ti, 95, turbojpeg::Subsamp::None).unwrap().to_vec()
    }

    fn segment(marker: u8, body: &[u8]) -> Vec<u8> {
        [&[0xff, marker], &((body.len() + 2) as u16).to_be_bytes()[..], body].concat()
    }

    /// The picture as sent, decoded: its size, and a pixel in each half.
    fn sent(dir: &Path, data: &[u8], size: u32) -> (&'static str, (usize, usize), [[u8; 3]; 2]) {
        let path = dir.join("p");
        std::fs::write(&path, data).unwrap();
        let (mime, out) = picture(&path, size).unwrap();
        assert_eq!(mime, "image/jpeg");
        let i = turbojpeg::decompress(&out, turbojpeg::PixelFormat::RGB).unwrap();
        let at = |x: usize| { let p = i.height / 2 * i.pitch + x * 3; [i.pixels[p], i.pixels[p + 1], i.pixels[p + 2]] };
        (mime, (i.width, i.height), [at(i.width / 4), at(i.width * 3 / 4)])
    }

    fn red_and_blue([l, r]: [[u8; 3]; 2]) -> bool {
        l[0] > 240 && l[1] < 15 && l[2] < 15 && r[0] < 15 && r[1] < 15 && r[2] > 240
    }

    #[test]
    fn scaled_down_with_its_colours() {
        let dir = folder("scaled");
        let px = halves(1600, 900);
        for data in [png(1600, 900, &px), jpeg(1600, 900, &px)] {
            for (size, is) in [(800, (800, 450)), (500, (500, 281)), (130, (130, 73))] {
                let (_, got, colours) = sent(&dir, &data, size);
                assert_eq!(got, is);
                assert!(red_and_blue(colours), "{colours:?}");
            }
        }
        // See-through: over black.
        let faint: Vec<u8> = halves(400, 200).as_chunks::<4>().0.iter().flat_map(|p| [p[0], p[1], p[2], 0]).collect();
        let (_, _, [l, _]) = sent(&dir, &png(400, 200, &faint), 100);
        assert!(l[0] < 5, "{l:?}");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn small_enough_ones_stay_as_they_are() {
        let dir = folder("same");
        let data = png(320, 200, &halves(320, 200));
        std::fs::write(dir.join("p"), &data).unwrap();
        assert_eq!(picture(&dir.join("p"), 320).unwrap(), ("image/png", data));
        let svg = b"<?xml version=\"1.0\"?>\n<!-- hills -->\n<svg xmlns=\"http://www.w3.org/2000/svg\"/>";
        std::fs::write(dir.join("p"), svg).unwrap();
        assert_eq!(picture(&dir.join("p"), 320).unwrap(), ("image/svg+xml", svg.to_vec()));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn only_pictures() {
        let dir = folder("only");
        for (name, data) in [("text", &b"root:x:0:0"[..]), ("page", b"<html><body>"), ("empty", b""), ("cut", b"\x89PNG\r\n\x1a\n"), ("jpeg", b"\xff\xd8\xff\xe0\0")] {
            std::fs::write(dir.join(name), data).unwrap();
            assert!(picture(&dir.join(name), 100).is_err(), "{name}");
        }
        assert!(picture(&dir, 100).is_err());
        assert!(picture(Path::new("/dev/zero"), 100).is_err());
        assert!(picture(&dir.join("none"), 100).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_jpeg_keeps_which_way_up_it_is_and_its_colours() {
        let dir = folder("notes");
        let exif = segment(0xe1, b"Exif\0\0MM\0\x2a");
        let profile = |space: &[u8]| segment(0xe2, &[b"ICC_PROFILE\0\x01\x01", &[0; 16][..], space].concat());
        let comment = segment(0xfe, b"hello");
        let plain = jpeg(400, 200, &halves(400, 200));
        let with = with_notes(&plain, &[exif.clone(), comment, profile(b"RGB ")].concat());
        assert_eq!(jpeg_notes(&with), [exif.clone(), profile(b"RGB ")].concat());
        assert_eq!(jpeg_notes(&with_notes(&plain, &profile(b"CMYK"))), b"");
        assert_eq!(jpeg_notes(&plain), b"");
        assert_eq!(jpeg_notes(&with[..30]), b"", "cut short");
        std::fs::write(dir.join("p"), &with).unwrap();
        let (_, out) = picture(&dir.join("p"), 100).unwrap();
        assert_eq!(jpeg_notes(&out), [exif, profile(b"RGB ")].concat());
        assert_eq!(turbojpeg::read_header(&out).unwrap().width, 100);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn finds_them_by_folder_and_kde_package() {
        let dir = folder("found");
        for file in ["blue-hills.jpg", "f40/default/day_4k.png", "readme.txt", "Waves/contents/screenshot.png",
            "Waves/contents/images/1920x1080.png", "Waves/contents/images/3840x2160.png", "Waves/contents/images/2160x5120.png"] {
            let path = dir.join(file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, "").unwrap();
        }
        // The same ones again, and round in circles.
        std::os::unix::fs::symlink(dir.join("blue-hills.jpg"), dir.join("again.jpg")).unwrap();
        std::os::unix::fs::symlink(&dir, dir.join("f40/loop")).unwrap();
        let mut found = Found::default();
        found.search(&dir, MAX_DEPTH);
        let mut names: Vec<_> = found.list.iter().map(|(n, p)| (n.as_str(), p.file_name().unwrap().to_str().unwrap())).collect();
        names.sort();
        assert_eq!(names.len(), 3, "{names:?}");
        assert!(matches!(names[0].0, "Again" | "Blue hills"));
        assert_eq!(names[1..], [("Day 4k", "day_4k.png"), ("Waves", "3840x2160.png")]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn sizes() {
        assert_eq!(within((3840, 2160), 1920), (1920, 1080));
        assert_eq!(within((1080, 1920), 480), (270, 480));
        assert_eq!(within((800, 600), 1920), (800, 600));
        assert_eq!(within((9000, 1), 100), (100, 1));
    }
}
