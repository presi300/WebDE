//! Cursor themes (Xcursor) for the page.
//!
//! The browser draws the pointer. Apps name their cursors (cursor-shape-v1,
//! CSS names), and the shell has its own; with a cursor theme chosen in
//! Settings, the page draws them from the theme's images, which it gets
//! here as PNGs (`GET /api/cursor/<theme>/<size>/<name>`). Apps that draw
//! their own cursors get the theme through XCURSOR_THEME and the Settings
//! portal.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::{Value as Json, json};

/// Where icon themes live, in lookup order.
fn icon_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Ok(home) = std::env::var("HOME") {
        dirs.push(Path::new(&home).join(".icons"));
        dirs.push(std::env::var_os("XDG_DATA_HOME").map(PathBuf::from).unwrap_or_else(|| Path::new(&home).join(".local/share")).join("icons"));
    }
    let data = std::env::var("XDG_DATA_DIRS").unwrap_or_else(|_| "/usr/local/share:/usr/share".into());
    dirs.extend(std::env::split_paths(&data).map(|d| d.join("icons")));
    dirs.extend(["/run/current-system/sw/share/icons", "/usr/share/icons", "/usr/share/pixmaps"].map(PathBuf::from));
    let mut seen = std::collections::HashSet::new();
    dirs.retain(|d| seen.insert(d.clone()));
    dirs
}

/// Installed cursor themes (themes with a `cursors` folder).
pub fn themes() -> Json {
    let mut names: Vec<String> = Vec::new();
    for d in icon_dirs() {
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if e.path().join("cursors").is_dir() && !names.contains(&name) {
                names.push(name);
            }
        }
    }
    names.sort_by_key(|n| n.to_lowercase());
    json!(names)
}

/// CSS cursor names → Xcursor names to try.
fn candidates(css: &str) -> Vec<&str> {
    let alias: &[&str] = match css {
        "default" => &["default", "left_ptr", "arrow", "top_left_arrow"],
        "pointer" => &["pointer", "hand2", "hand1", "pointing_hand"],
        "text" => &["text", "xterm", "ibeam"],
        "vertical-text" => &["vertical-text", "text", "xterm"],
        "wait" => &["wait", "watch"],
        "progress" => &["progress", "left_ptr_watch", "half-busy"],
        "crosshair" => &["crosshair", "cross", "tcross"],
        "move" => &["move", "fleur", "size_all"],
        "all-scroll" => &["all-scroll", "fleur"],
        "not-allowed" => &["not-allowed", "crossed_circle", "forbidden", "circle"],
        "no-drop" => &["no-drop", "dnd-no-drop", "not-allowed", "crossed_circle"],
        "grab" => &["grab", "openhand", "hand1"],
        "grabbing" => &["grabbing", "closedhand", "fleur"],
        "help" => &["help", "question_arrow", "whats_this"],
        "context-menu" => &["context-menu", "left_ptr"],
        "cell" => &["cell", "plus"],
        "copy" => &["copy", "dnd-copy"],
        "alias" => &["alias", "dnd-link", "link"],
        "zoom-in" => &["zoom-in"],
        "zoom-out" => &["zoom-out"],
        "ew-resize" | "col-resize" => &["ew-resize", "col-resize", "sb_h_double_arrow", "h_double_arrow", "size_hor"],
        "ns-resize" | "row-resize" => &["ns-resize", "row-resize", "sb_v_double_arrow", "v_double_arrow", "size_ver"],
        "nwse-resize" => &["nwse-resize", "bd_double_arrow", "size_fdiag"],
        "nesw-resize" => &["nesw-resize", "fd_double_arrow", "size_bdiag"],
        "n-resize" => &["n-resize", "top_side"],
        "s-resize" => &["s-resize", "bottom_side"],
        "e-resize" => &["e-resize", "right_side"],
        "w-resize" => &["w-resize", "left_side"],
        "ne-resize" => &["ne-resize", "top_right_corner"],
        "nw-resize" => &["nw-resize", "top_left_corner"],
        "se-resize" => &["se-resize", "bottom_right_corner"],
        "sw-resize" => &["sw-resize", "bottom_left_corner"],
        _ => &[],
    };
    let mut v: Vec<&str> = alias.to_vec();
    if !v.contains(&css) {
        v.insert(0, css);
    }
    v
}

/// The cursor file for `name` in `theme` or the themes it inherits.
fn find(theme: &str, names: &[&str], depth: u32) -> Option<PathBuf> {
    if depth > 6 || theme.contains('/') || theme.is_empty() {
        return None;
    }
    let dirs = icon_dirs();
    for name in names {
        for d in &dirs {
            let p = d.join(theme).join("cursors").join(name);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    for d in &dirs {
        let Ok(index) = std::fs::read_to_string(d.join(theme).join("index.theme")) else { continue };
        let inherits = index.lines().find_map(|l| l.strip_prefix("Inherits=")).unwrap_or("");
        for parent in inherits.split([',', ';']).map(str::trim).filter(|p| !p.is_empty() && *p != theme) {
            if let Some(p) = find(parent, names, depth + 1) {
                return Some(p);
            }
        }
    }
    None
}

/// The image of an Xcursor file closest to `size`: (w, h, xhot, yhot, RGBA).
fn load(path: &Path, size: u32) -> Option<(u32, u32, u32, u32, Vec<u8>)> {
    let data = std::fs::read(path).ok()?;
    let u32_at = |o: usize| -> Option<u32> { Some(u32::from_le_bytes(data.get(o..o + 4)?.try_into().ok()?)) };
    if data.get(0..4)? != b"Xcur" {
        return None;
    }
    let ntoc = u32_at(12)? as usize;
    const IMAGE: u32 = 0xfffd0002;
    let mut best: Option<(u32, usize)> = None;
    for i in 0..ntoc.min(1024) {
        let o = 16 + i * 12;
        let (kind, nominal, pos) = (u32_at(o)?, u32_at(o + 4)?, u32_at(o + 8)? as usize);
        if kind != IMAGE {
            continue;
        }
        // The nearest size; of equal ones, the first (animations' first frame).
        if best.is_none_or(|(n, _)| nominal.abs_diff(size) < n.abs_diff(size)) {
            best = Some((nominal, pos));
        }
    }
    let (_, pos) = best?;
    let (w, h, xhot, yhot) = (u32_at(pos + 16)?, u32_at(pos + 20)?, u32_at(pos + 24)?, u32_at(pos + 28)?);
    if w == 0 || h == 0 || w > 512 || h > 512 {
        return None;
    }
    let px = data.get(pos + 36..pos + 36 + (w * h * 4) as usize)?;
    // Premultiplied ARGB (little-endian words) → straight RGBA.
    let mut rgba = Vec::with_capacity(px.len());
    for p in px.as_chunks::<4>().0 {
        let (b, g, r, a) = (p[0] as u32, p[1] as u32, p[2] as u32, p[3] as u32);
        let un = |c: u32| (c * 255 + a / 2).checked_div(a).map_or(0, |v| v.min(255) as u8);
        rgba.extend_from_slice(&[un(r), un(g), un(b), a as u8]);
    }
    Some((w, h, xhot, yhot, rgba))
}

fn png(w: u32, h: u32, rgba: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut out, w, h);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        let mut wr = enc.write_header().ok()?;
        wr.write_image_data(rgba).ok()?;
    }
    Some(out)
}

static CACHE: Mutex<Option<HashMap<String, Json>>> = Mutex::new(None);

/// A theme's cursor as `{png: data URL, x, y}` (the hotspot), scaled to
/// about `size` px; null if the theme has none.
pub fn cursor(theme: &str, size: u32, name: &str) -> Json {
    let key = format!("{theme}/{size}/{name}");
    if let Some(v) = CACHE.lock().unwrap().get_or_insert_with(HashMap::new).get(&key) {
        return v.clone();
    }
    let v = find(theme, &candidates(name), 0)
        .and_then(|p| load(&p, size.clamp(8, 256)))
        .and_then(|(w, h, x, y, rgba)| Some(json!({"png": format!("data:image/png;base64,{}", crate::services::tray::base64(&png(w, h, &rgba)?)), "x": x, "y": y})))
        .unwrap_or(Json::Null);
    CACHE.lock().unwrap().get_or_insert_with(HashMap::new).insert(key, v.clone());
    v
}
