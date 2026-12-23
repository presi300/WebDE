//! Several files or a folder as one zip, written as it's sent.
//!
//! Nothing is compressed: what's big (pictures, video, archives) mostly is
//! already, and so the zip's length is known before its first byte. The
//! browser can show how far a download is, and notices one that was cut
//! short. A file's checksum is only known once it has been read, so it
//! comes after the file (a "data descriptor"). Zip64 where the old fields
//! are too small: files or zips from 4 GiB, or more than 65,534 entries.

use std::fs::File;
use std::io::{Error, ErrorKind, Read, Result, Write};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

/// What the old fields can't say ends here (this value means "see zip64").
const MAX32: u64 = 0xffff_ffff;
const MAX16: u64 = 0xffff;
/// Bytes read and sent at a time.
const CHUNK: usize = 256 << 10;
/// Says what the zip doesn't have, if anything.
const MISSING: &str = "Not in this zip.txt";
/// The zip versions needed to read an entry: with folders, and with zip64.
const PLAIN: u16 = 20;
const ZIP64: u16 = 45;
/// Names are UTF-8; the checksum follows the data.
const UTF8: u16 = 1 << 11;
const CHECKSUM_LATER: u16 = 1 << 3;

enum From {
    Folder,
    File(PathBuf),
    Text(String),
}

struct Entry {
    /// With the folders it's in; a folder's own ends in "/".
    name: String,
    from: From,
    size: u64,
    /// Changed, as (date, time) the way DOS has them.
    changed: (u16, u16),
    mode: u32,
}

impl Entry {
    fn big(&self) -> bool {
        self.size >= MAX32
    }

    /// Its header, data and checksum.
    fn length(&self) -> u64 {
        let header = 30 + self.name.len() as u64 + if self.big() { 20 } else { 0 };
        let after = match self.from {
            From::Folder => 0,
            _ if self.big() => 24,
            _ => 16,
        };
        header + self.size + after
    }

    fn flags(&self) -> u16 {
        if matches!(self.from, From::Folder) { UTF8 } else { UTF8 | CHECKSUM_LATER }
    }
}

/// A zip to be written.
pub struct Zip {
    entries: Vec<Entry>,
}

impl Zip {
    /// Of these files and folders, with all that's in them.
    pub fn of(paths: &[PathBuf]) -> Zip {
        let mut zip = Zip { entries: Vec::new() };
        let mut missing = Vec::new();
        for path in paths {
            let name = path.file_name().map_or("Files".into(), |n| n.to_string_lossy().into_owned());
            let name = zip.free_name(&name);
            zip.add(path, name, true, &mut missing);
        }
        if !missing.is_empty() {
            let text = format!("These couldn't be read, or are links to folders:\n\n{}\n", missing.join("\n"));
            let name = zip.free_name(MISSING);
            zip.entries.push(Entry { name, size: text.len() as u64, from: From::Text(text), changed: dos_time(crate::login::access::now() as i64), mode: 0o100644 });
        }
        zip
    }

    /// Two files of that name can come from different folders.
    fn free_name(&self, name: &str) -> String {
        let taken = |n: &str| self.entries.iter().any(|e| e.name.trim_end_matches('/') == n);
        let (stem, ext) = match name.rfind('.') {
            Some(i) if i > 0 => name.split_at(i),
            _ => (name, ""),
        };
        std::iter::once(name.to_string()).chain((2..).map(|i| format!("{stem} ({i}){ext}"))).find(|n| !taken(n)).unwrap()
    }

    /// `chosen`: picked by the user, so a link stands for its folder.
    /// (Elsewhere one could lead back to where it is, for ever.)
    fn add(&mut self, path: &Path, name: String, chosen: bool, missing: &mut Vec<String>) {
        let Ok(meta) = std::fs::metadata(path) else { return missing.push(name) };
        let (changed, mode) = (dos_time(meta.mtime()), meta.mode());
        if meta.is_dir() {
            if !chosen && path.is_symlink() {
                return missing.push(name);
            }
            let Ok(dir) = std::fs::read_dir(path) else { return missing.push(name) };
            self.entries.push(Entry { name: format!("{name}/"), from: From::Folder, size: 0, changed, mode });
            let mut inside: Vec<_> = dir.flatten().map(|e| (e.path(), e.file_name())).collect();
            inside.sort();
            for (path, file) in inside {
                self.add(&path, format!("{name}/{}", file.to_string_lossy()), false, missing);
            }
        } else if meta.is_file() {
            if name.len() as u64 > MAX16 || File::open(path).is_err() {
                return missing.push(name);
            }
            self.entries.push(Entry { name, from: From::File(path.into()), size: meta.len(), changed, mode });
        }
        // (Sockets and the like aren't files anyone wants.)
    }

    /// How many bytes `write` writes.
    pub fn length(&self) -> u64 {
        let mut at = 0;
        let mut list = 0;
        for e in &self.entries {
            list += 46 + e.name.len() as u64 + if e.big() || at >= MAX32 { 28 } else { 0 };
            at += e.length();
        }
        at + list + if self.needs_zip64(at, list) { 56 + 20 } else { 0 } + 22
    }

    fn needs_zip64(&self, at: u64, list: u64) -> bool {
        self.entries.len() as u64 >= MAX16 || at >= MAX32 || list >= MAX32
    }

    pub fn write(&self, out: &mut impl Write) -> Result<()> {
        let mut at = 0;
        // The list of what's in it, at the end.
        let mut list = Vec::new();
        for e in &self.entries {
            let big = e.big();
            let size = if big { MAX32 } else { e.size } as u32;
            let mut b = Vec::with_capacity(64 + e.name.len());
            u32s(&mut b, &[0x0403_4b50]);
            u16s(&mut b, &[if big { ZIP64 } else { PLAIN }, e.flags(), 0, e.changed.1, e.changed.0]);
            // The sizes are known already: for readers that go from the
            // start they say where the file ends.
            u32s(&mut b, &[0, size, size]);
            u16s(&mut b, &[e.name.len() as u16, if big { 20 } else { 0 }]);
            b.extend_from_slice(e.name.as_bytes());
            if big {
                u16s(&mut b, &[1, 16]);
                u64s(&mut b, &[e.size, e.size]);
            }
            out.write_all(&b)?;
            let crc = match &e.from {
                From::Folder => 0,
                From::Text(text) => copy(&mut text.as_bytes(), e.size, out)?,
                From::File(path) => copy(&mut File::open(path)?, e.size, out)?,
            };
            if e.flags() & CHECKSUM_LATER != 0 {
                b.clear();
                u32s(&mut b, &[0x0807_4b50, crc]);
                if big { u64s(&mut b, &[e.size, e.size]) } else { u32s(&mut b, &[size, size]) }
                out.write_all(&b)?;
            }

            let far = big || at >= MAX32;
            let size = if far { MAX32 as u32 } else { size };
            u32s(&mut list, &[0x0201_4b50]);
            // (3: the mode below is Unix's.)
            u16s(&mut list, &[3 << 8 | ZIP64, if far { ZIP64 } else { PLAIN }, e.flags(), 0, e.changed.1, e.changed.0]);
            u32s(&mut list, &[crc, size, size]);
            u16s(&mut list, &[e.name.len() as u16, if far { 28 } else { 0 }, 0, 0, 0]);
            let folder = if matches!(e.from, From::Folder) { 0x10 } else { 0 };
            u32s(&mut list, &[e.mode << 16 | folder, if far { MAX32 as u32 } else { at as u32 }]);
            list.extend_from_slice(e.name.as_bytes());
            if far {
                u16s(&mut list, &[1, 24]);
                u64s(&mut list, &[e.size, e.size, at]);
            }
            at += e.length();
        }
        let (count, listed) = (self.entries.len() as u64, list.len() as u64);
        if self.needs_zip64(at, listed) {
            u32s(&mut list, &[0x0606_4b50]);
            u64s(&mut list, &[44]);
            u16s(&mut list, &[3 << 8 | ZIP64, ZIP64]);
            u32s(&mut list, &[0, 0]);
            u64s(&mut list, &[count, count, listed, at]);
            u32s(&mut list, &[0x0706_4b50, 0]);
            u64s(&mut list, &[at + listed]);
            u32s(&mut list, &[1]);
        }
        u32s(&mut list, &[0x0605_4b50]);
        let count = count.min(MAX16) as u16;
        u16s(&mut list, &[0, 0, count, count]);
        u32s(&mut list, &[listed.min(MAX32) as u32, at.min(MAX32) as u32]);
        u16s(&mut list, &[0]);
        out.write_all(&list)
    }
}

fn u16s(b: &mut Vec<u8>, v: &[u16]) {
    v.iter().for_each(|v| b.extend_from_slice(&v.to_le_bytes()));
}
fn u32s(b: &mut Vec<u8>, v: &[u32]) {
    v.iter().for_each(|v| b.extend_from_slice(&v.to_le_bytes()));
}
fn u64s(b: &mut Vec<u8>, v: &[u64]) {
    v.iter().for_each(|v| b.extend_from_slice(&v.to_le_bytes()));
}

/// Send `size` bytes of a file: as many as were promised, also if it grew
/// meanwhile. One that shrank is an error. Its checksum.
pub fn copy(from: &mut impl Read, size: u64, out: &mut impl Write) -> Result<u32> {
    let mut buf = vec![0; CHUNK];
    let mut left = size;
    let mut crc = !0;
    while left > 0 {
        let most = left.min(CHUNK as u64) as usize;
        let n = match from.read(&mut buf[..most]) {
            Ok(0) => return Err(Error::new(ErrorKind::UnexpectedEof, "a file got shorter while it was sent")),
            Ok(n) => n,
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        };
        crc = crc32(crc, &buf[..n]);
        out.write_all(&buf[..n])?;
        left -= n as u64;
    }
    Ok(!crc)
}

/// For CRC-32 eight bytes at a time ("slicing by 8"): a byte at a time
/// would be slower than a fast network.
static TABLES: [[u32; 256]; 8] = {
    let mut t = [[0u32; 256]; 8];
    let mut i = 0;
    while i < 256 {
        let mut c = i as u32;
        let mut bit = 0;
        while bit < 8 {
            c = if c & 1 != 0 { 0xedb8_8320 ^ (c >> 1) } else { c >> 1 };
            bit += 1;
        }
        t[0][i] = c;
        i += 1;
    }
    let mut k = 1;
    while k < 8 {
        let mut i = 0;
        while i < 256 {
            t[k][i] = (t[k - 1][i] >> 8) ^ t[0][(t[k - 1][i] & 0xff) as usize];
            i += 1;
        }
        k += 1;
    }
    t
};

/// Go on with a CRC-32 (from `!0`, inverted at the end).
fn crc32(mut crc: u32, data: &[u8]) -> u32 {
    let (eights, rest) = data.as_chunks::<8>();
    for b in eights {
        let v = u64::from_le_bytes(*b) ^ crc as u64;
        crc = 0;
        for (i, t) in TABLES.iter().rev().enumerate() {
            crc ^= t[(v >> (8 * i)) as usize & 0xff];
        }
    }
    for b in rest {
        crc = (crc >> 8) ^ TABLES[0][((crc ^ *b as u32) & 0xff) as usize];
    }
    crc
}

/// Unix time as (date, time) in the server's time zone, from 1980 on.
fn dos_time(t: i64) -> (u16, u16) {
    // SAFETY: a struct of plain numbers (and a pointer nobody reads), filled
    // in by localtime_r.
    let tm = unsafe {
        let mut tm: libc::tm = std::mem::zeroed();
        libc::localtime_r(&t, &mut tm);
        tm
    };
    if !(80..=207).contains(&tm.tm_year) {
        return (1 << 5 | 1, 0);
    }
    let date = (tm.tm_year - 80) << 9 | (tm.tm_mon + 1) << 5 | tm.tm_mday;
    let time = tm.tm_hour << 11 | tm.tm_min << 5 | (tm.tm_sec / 2);
    (date as u16, time as u16)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checksums() {
        assert_eq!(!crc32(!0, b"123456789"), 0xcbf4_3926);
        let data: Vec<u8> = (0..1000u32).map(|i| (i * 7) as u8).collect();
        let (a, b) = data.split_at(333);
        assert_eq!(crc32(crc32(!0, a), b), crc32(!0, &data));
    }

    #[test]
    fn as_long_as_it_says() {
        let dir = std::env::temp_dir().join(format!("webde-zip-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("in/deep")).unwrap();
        std::fs::create_dir_all(dir.join("other")).unwrap();
        std::fs::write(dir.join("in/deep/é.txt"), "deep").unwrap();
        std::fs::write(dir.join("a.txt"), "one").unwrap();
        std::fs::write(dir.join("other/a.txt"), "two").unwrap();
        std::os::unix::fs::symlink("..", dir.join("in/back")).unwrap();
        let zip = Zip::of(&[dir.join("in"), dir.join("a.txt"), dir.join("other/a.txt"), dir.join("gone")]);
        let names: Vec<&str> = zip.entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, ["in/", "in/deep/", "in/deep/é.txt", "a.txt", "a (2).txt", MISSING]);
        let From::Text(missing) = &zip.entries[5].from else { panic!() };
        assert!(missing.ends_with("\n\nin/back\ngone\n"));
        let mut out = Vec::new();
        zip.write(&mut out).unwrap();
        assert_eq!(out.len() as u64, zip.length());

        // Changed since: longer is cut, shorter is an error, not a zip that
        // looks whole.
        std::fs::write(dir.join("a.txt"), "one and more").unwrap();
        out.clear();
        zip.write(&mut out).unwrap();
        assert_eq!(out.len() as u64, zip.length());
        std::fs::write(dir.join("a.txt"), "").unwrap();
        assert!(zip.write(&mut std::io::sink()).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
