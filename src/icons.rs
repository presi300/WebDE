//! App icons for the taskbar and title bars.
//!
//! Like other desktops: look up the `.desktop` file matching the app id (or
//! X11 class) and find its `Icon=` in the icon theme.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

#[derive(Clone)]
pub struct Icon {
    pub mime: &'static str,
    pub data: Vec<u8>,
}

/// The sizes icons are made smaller to (pixels). Few, so that a browser has
/// most of them already wherever they're shown.
const SIZES: [u32; 2] = [96, 192];

impl Icon {
    /// The same for showing `size` pixels wide: a big PNG (themes and apps
    /// have them up to 512) made smaller, at the next of `SIZES`. Others stay
    /// as they are: SVG, and what wouldn't get smaller by it.
    pub fn at(self, size: u32) -> Icon {
        type Made = HashMap<([u8; 32], u32), Icon>;
        static MADE: OnceLock<Mutex<Made>> = OnceLock::new();
        let Some(&size) = SIZES.iter().find(|s| **s >= size) else { return self };
        if self.mime != "image/png" {
            return self;
        }
        // (By what's in it: an update of the app may bring another.)
        let hash = ring::digest::digest(&ring::digest::SHA256, &self.data);
        let key = (hash.as_ref().try_into().unwrap(), size);
        let made = MADE.get_or_init(Default::default);
        if let Some(icon) = made.lock().unwrap().get(&key) {
            return icon.clone();
        }
        let icon = match smaller(&self.data, size) {
            Some(data) if data.len() < self.data.len() => Icon { mime: "image/webp", data },
            _ => self,
        };
        made.lock().unwrap().insert(key, icon.clone());
        icon
    }
}

/// A PNG at most `size` pixels wide and high, as a lossless WebP. `None`: it
/// is already, or can't be read.
fn smaller(png: &[u8], size: u32) -> Option<Vec<u8>> {
    /// Bigger pictures aren't icons (and take much memory).
    const MOST: u32 = 2048;
    let mut decoder = png::Decoder::new(std::io::Cursor::new(png));
    decoder.set_transformations(png::Transformations::normalize_to_color8() | png::Transformations::ALPHA);
    let mut reader = decoder.read_info().ok()?;
    let (w, h) = (reader.info().width, reader.info().height);
    if w.max(h) <= size || w.max(h) > MOST {
        return None;
    }
    let mut px = vec![0; reader.output_buffer_size()?];
    let frame = reader.next_frame(&mut px).ok()?;
    // Grey with alpha, or RGBA.
    let channels = frame.color_type.samples();
    if frame.width != w || frame.height != h || !matches!(channels, 2 | 4) {
        return None;
    }
    let to = |v: u32| (v as u64 * size as u64 / w.max(h) as u64).max(1) as u32;
    let (tw, th) = (to(w), to(h));
    // Each pixel is the average of those it covers, by how much of them it
    // does; colours count by their opacity, or edges get dark.
    let covers = |i: u32, from: u32, to: u32| {
        let (a, b) = (i as f32 * from as f32 / to as f32, (i + 1) as f32 * from as f32 / to as f32);
        (a as u32..(b.ceil() as u32).min(from)).map(move |p| (p, (b.min(p as f32 + 1.0) - a.max(p as f32)).max(0.0)))
    };
    let mut out = Vec::with_capacity((tw * th * 4) as usize);
    for y in 0..th {
        for x in 0..tw {
            let (mut sum, mut area) = ([0f32; 4], 0f32);
            for (sy, part) in covers(y, h, th) {
                for (sx, across) in covers(x, w, tw) {
                    let at = sy as usize * frame.line_size + sx as usize * channels;
                    let p = &px[at..at + channels];
                    let (rgb, alpha) = if channels == 4 { ([p[0], p[1], p[2]], p[3]) } else { ([p[0]; 3], p[1]) };
                    let weight = part * across;
                    let opaque = alpha as f32 * weight;
                    for (s, c) in sum.iter_mut().zip(rgb) {
                        *s += c as f32 * opaque;
                    }
                    sum[3] += opaque;
                    area += weight;
                }
            }
            let colour = |s: f32| if sum[3] > 0.0 { (s / sum[3]).round() as u8 } else { 0 };
            out.extend_from_slice(&[colour(sum[0]), colour(sum[1]), colour(sum[2]), (sum[3] / area.max(f32::EPSILON)).round() as u8]);
        }
    }
    Some(webp::Encoder::from_rgba(&out, tw, th).encode_lossless().to_vec())
}

/// Directories that may contain `applications/`, `icons/` and wallpapers.
pub(crate) fn data_dirs() -> &'static [PathBuf] {
    static DIRS: OnceLock<Vec<PathBuf>> = OnceLock::new();
    DIRS.get_or_init(|| {
        let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default();
        let mut dirs = vec![std::env::var_os("XDG_DATA_HOME").map(PathBuf::from).unwrap_or(home.join(".local/share"))];
        let sys = std::env::var("XDG_DATA_DIRS").unwrap_or_else(|_| "/usr/local/share:/usr/share".into());
        dirs.extend(sys.split(':').filter(|d| !d.is_empty()).map(PathBuf::from));
        // NixOS profiles and Flatpak exports, in case XDG_DATA_DIRS lacks them.
        let user = std::env::var("USER").unwrap_or_default();
        for d in [
            home.join(".nix-profile/share"),
            PathBuf::from(format!("/etc/profiles/per-user/{user}/share")),
            PathBuf::from("/run/current-system/sw/share"),
            home.join(".local/share/flatpak/exports/share"),
            PathBuf::from("/var/lib/flatpak/exports/share"),
            PathBuf::from("/usr/share"),
        ] {
            if !dirs.contains(&d) {
                dirs.push(d);
            }
        }
        // The user's own stays: it may be made later, by the first app they install.
        let own = dirs[0].clone();
        dirs.retain(|d| *d == own || d.is_dir());
        dirs
    })
}

/// Lowercased app id / WM class → `Icon=` value, from all .desktop files.
fn desktop_index() -> &'static HashMap<String, String> {
    static INDEX: OnceLock<HashMap<String, String>> = OnceLock::new();
    INDEX.get_or_init(|| {
        let mut index = HashMap::new();
        for dir in data_dirs().iter().rev() {
            let Ok(entries) = std::fs::read_dir(dir.join("applications")) else { continue };
            for e in entries.flatten() {
                let path = e.path();
                if path.extension().is_none_or(|x| x != "desktop") {
                    continue;
                }
                let Ok(text) = std::fs::read_to_string(&path) else { continue };
                let mut icon = None;
                let mut wm_class = None;
                let mut in_entry = false;
                for line in text.lines() {
                    let line = line.trim();
                    if line.starts_with('[') {
                        in_entry = line == "[Desktop Entry]";
                    } else if in_entry {
                        if let Some(v) = line.strip_prefix("Icon=") {
                            icon = Some(v.trim().to_string());
                        } else if let Some(v) = line.strip_prefix("StartupWMClass=") {
                            wm_class = Some(v.trim().to_lowercase());
                        }
                    }
                }
                let Some(icon) = icon else { continue };
                let stem = path.file_stem().unwrap_or_default().to_string_lossy().to_lowercase();
                // org.gnome.Nautilus → also "nautilus"
                if let Some(last) = stem.rsplit('.').next().filter(|l| *l != stem) {
                    index.entry(last.to_string()).or_insert(icon.clone());
                }
                if let Some(c) = wm_class {
                    index.insert(c, icon.clone());
                }
                index.insert(stem, icon);
            }
        }
        index
    })
}

pub fn read_icon_file(path: &Path) -> Option<Icon> {
    let ext = path.extension().and_then(|x| x.to_str());
    if ext.is_some_and(|x| x != "svg" && x != "png") {
        return None;
    }
    if std::fs::metadata(path).ok()?.len() >= 4 << 20 {
        return None;
    }
    let data = std::fs::read(path).ok()?;
    // By the extension, or (without one) by what the file holds.
    let mime = match ext {
        Some("svg") => "image/svg+xml",
        Some(_) => "image/png",
        None if data.starts_with(b"\x89PNG\r\n\x1a\n") => "image/png",
        None if String::from_utf8_lossy(&data[..data.len().min(512)]).contains("<svg") => "image/svg+xml",
        None => return None,
    };
    Some(Icon { mime, data })
}

/// Themes that others fall back to, and links to a cursor theme: none to
/// choose for its icons.
const NOT_CHOSEN: &[&str] = &["hicolor", "default"];

/// A theme's `index.theme`.
struct Theme {
    inherits: Vec<String>,
    /// Its folders with app and status icons, the biggest first.
    folders: Vec<String>,
}

/// A name that's one folder's: it's put in a path.
fn is_theme_name(name: &str) -> bool {
    !name.is_empty() && !name.starts_with('.') && !name.contains('/')
}

impl Theme {
    fn parse(text: &str) -> Theme {
        let mut inherits = Vec::new();
        let mut listed: Vec<&str> = Vec::new();
        // By folder: what's in it and how big.
        let mut about: HashMap<&str, (&str, u32, bool)> = HashMap::new();
        let mut group = "";
        for line in text.lines().map(str::trim) {
            if let Some(name) = line.strip_prefix('[').and_then(|l| l.strip_suffix(']')) {
                group = name;
                continue;
            }
            let Some((key, value)) = line.split_once('=').map(|(k, v)| (k.trim(), v.trim())) else { continue };
            let names = || value.split(',').map(str::trim).filter(|n| !n.is_empty());
            match key {
                "Inherits" if group == "Icon Theme" => inherits = names().filter(|n| is_theme_name(n)).map(String::from).collect(),
                "Directories" if group == "Icon Theme" => listed = names().collect(),
                "Context" => about.entry(group).or_default().0 = value,
                "Size" => about.entry(group).or_default().1 = value.parse().unwrap_or(0),
                // (The same again for sharper screens.)
                "Scale" => about.entry(group).or_default().2 = value != "1",
                _ => {}
            }
        }
        let mut folders: Vec<(u32, &str)> = listed.into_iter().filter_map(|folder| {
            let (context, size, again) = *about.get(folder)?;
            let wanted = ["Applications", "Status", "Panel"].iter().any(|c| c.eq_ignore_ascii_case(context));
            (wanted && !again && !folder.contains("symbolic") && !folder.split('/').any(|p| p == "..")).then_some((size, folder))
        }).collect();
        folders.sort_by_key(|(size, _)| std::cmp::Reverse(*size));
        Theme { inherits, folders: folders.into_iter().map(|(_, f)| f.to_string()).collect() }
    }

    fn read(name: &str) -> Option<Theme> {
        data_dirs().iter().find_map(|d| std::fs::read_to_string(d.join(format!("icons/{name}/index.theme"))).ok()).map(|text| Theme::parse(&text))
    }

    /// One of `name`'s icons, by the theme's rules.
    fn find(&self, theme: &str, name: &str) -> Option<Icon> {
        self.folders.iter().find_map(|folder| data_dirs().iter().find_map(|dir| {
            ["svg", "png"].iter().find_map(|ext| {
                let p = dir.join(format!("icons/{theme}/{folder}/{name}.{ext}"));
                p.is_file().then(|| read_icon_file(&p)).flatten()
            })
        }))
    }
}

/// Installed icon themes, by name.
pub fn themes() -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    for dir in data_dirs() {
        let Ok(entries) = std::fs::read_dir(dir.join("icons")) else { continue };
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if NOT_CHOSEN.contains(&name.as_str()) || names.contains(&name) {
                continue;
            }
            // (Cursor themes have no folders of icons.)
            let Ok(text) = std::fs::read_to_string(e.path().join("index.theme")) else { continue };
            if !Theme::parse(&text).folders.is_empty() && !text.lines().any(|l| l.trim() == "Hidden=true") {
                names.push(name);
            }
        }
    }
    names.sort_by_key(|n| n.to_lowercase());
    names
}

/// An icon by its name, as the chosen theme has it, or the themes it builds
/// on. (None: `by_name` knows more places.)
pub fn in_theme(theme: &str, name: &str) -> Option<Icon> {
    if !is_theme_name(theme) || name.contains('/') {
        return None;
    }
    type Cache = HashMap<(String, String), Option<Icon>>;
    static CACHE: OnceLock<Mutex<Cache>> = OnceLock::new();
    let cache = CACHE.get_or_init(Default::default);
    let key = (theme.to_string(), name.to_string());
    if let Some(hit) = cache.lock().unwrap().get(&key) {
        return hit.clone();
    }
    // (Each once: they can inherit in circles.)
    let mut themes = vec![theme.to_string()];
    let mut found = None;
    let mut at = 0;
    while found.is_none() && at < themes.len() {
        if let Some(t) = Theme::read(&themes[at]) {
            found = t.find(&themes[at], name);
            for parent in t.inherits {
                if parent != "hicolor" && !themes.contains(&parent) {
                    themes.push(parent);
                }
            }
        }
        at += 1;
    }
    cache.lock().unwrap().insert(key, found.clone());
    found
}

/// Find an icon by theme name (or absolute path).
pub fn by_name(name: &str) -> Option<Icon> {
    if name.starts_with('/') {
        return read_icon_file(Path::new(name));
    }
    static CACHE: OnceLock<Mutex<HashMap<String, Option<Icon>>>> = OnceLock::new();
    let cache = CACHE.get_or_init(Default::default);
    if let Some(hit) = cache.lock().unwrap().get(name) {
        return hit.clone();
    }
    let mut found = None;
    'search: for theme in ["hicolor", "Adwaita", "breeze", "Papirus"] {
        for size in ["scalable", "256x256", "512x512", "128x128", "96x96", "64x64", "48x48", "32x32"] {
            for dir in data_dirs() {
                // Tray icons are mostly status icons.
                for cat in ["apps", "status", "panel"] {
                    for ext in ["svg", "png"] {
                        let p = dir.join(format!("icons/{theme}/{size}/{cat}/{name}.{ext}"));
                        if let Some(icon) = p.is_file().then(|| read_icon_file(&p)).flatten() {
                            found = Some(icon);
                            break 'search;
                        }
                    }
                }
            }
        }
    }
    if found.is_none() {
        found = data_dirs().iter().find_map(|d| {
            ["png", "svg"].iter().find_map(|ext| read_icon_file(&d.join(format!("pixmaps/{name}.{ext}"))))
        });
    }
    cache.lock().unwrap().insert(name.to_string(), found.clone());
    found
}

/// An icon file an installed app names by its path (`Icon=/…`): the only
/// paths the icon endpoint serves.
pub fn is_app_icon_path(path: &str) -> bool {
    path.starts_with('/') && desktop_index().values().any(|v| v == path)
}

/// Index the .desktop files ahead of time (it takes a moment).
pub fn warm() {
    desktop_index();
}

/// The icon's name for an app id or X11 class.
pub fn name_for_app(app_id: &str) -> String {
    let key = app_id.to_lowercase();
    desktop_index().get(&key).cloned().unwrap_or(key)
}

/// Icon for an app id or X11 class.
pub fn for_app(app_id: &str) -> Option<Icon> {
    if app_id.is_empty() {
        return None;
    }
    by_name(&name_for_app(app_id))
}

/// An installed app, from its `.desktop` file.
#[derive(Clone, Debug, serde::Serialize)]
pub struct App {
    /// The desktop file's name without `.desktop`.
    pub id: String,
    pub name: String,
    /// Shell command (field codes like `%U` removed).
    pub exec: String,
    pub icon: String,
    pub comment: String,
    /// What kind of app it is (`GenericName=`, e.g. "Web Browser").
    pub generic_name: String,
    /// More words it's found by (`Keywords=`).
    pub keywords: Vec<String>,
    pub categories: Vec<String>,
    pub terminal: bool,
    /// What goes before a command to run it in this app, if it's a terminal
    /// that says so (`X-TerminalArgExec=`).
    #[serde(skip)]
    runs_with: Option<String>,
    /// Its own actions (`[Desktop Action …]`: "New private window"…).
    pub actions: Vec<AppAction>,
}

/// One of an app's own actions, from its desktop file.
#[derive(Clone, Debug, serde::Serialize)]
pub struct AppAction {
    pub name: String,
    /// Shell command (field codes removed).
    pub exec: String,
}

/// `Exec=` value without field codes (`%f`, `%U`, ...).
fn strip_field_codes(exec: &str) -> String {
    let mut out = String::new();
    let mut chars = exec.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '%' {
            if let Some('%') = chars.next() { out.push('%') }
        } else {
            out.push(c);
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Whether an app is made for one desktop, not this one: GNOME's Settings, which don't start
/// elsewhere, or the stand-in for Chromium that its snap has for Ubuntu Frame. (Those for
/// several, such as GNOME Terminal, work here too.)
fn for_another_desktop(only_show_in: &str) -> bool {
    let mut desktops = only_show_in.split(';').filter(|d| !d.is_empty());
    matches!((desktops.next(), desktops.next()), (Some(d), None) if d != "WebDE")
}

/// A desktop file's app, if it's one for a launcher (Hidden and NoDisplay
/// ones are None, but still shadow same-named ones further down).
fn parse_entry(id: &str, text: &str) -> Option<App> {
    let mut app = App {
        id: id.into(),
        name: String::new(),
        exec: String::new(),
        icon: String::new(),
        comment: String::new(),
        generic_name: String::new(),
        keywords: Vec::new(),
        categories: Vec::new(),
        terminal: false,
        runs_with: None,
        actions: Vec::new(),
    };
    let (mut hidden, mut is_app) = (false, false);
    // The actions it lists, in order, and what their sections say.
    let mut listed: Vec<String> = Vec::new();
    let mut found: HashMap<String, AppAction> = HashMap::new();
    // None: some other section; Some(None): the entry; Some(Some(a)): action a.
    let mut section: Option<Option<String>> = None;
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with('[') {
            section = if line == "[Desktop Entry]" {
                Some(None)
            } else {
                line.strip_prefix("[Desktop Action ").and_then(|r| r.strip_suffix(']')).map(|a| Some(a.to_string()))
            };
            continue;
        }
        let Some(sec) = &section else { continue };
        let Some((k, v)) = line.split_once('=') else { continue };
        let (k, v) = (k.trim(), v.trim());
        if let Some(action) = sec {
            let a = found.entry(action.clone()).or_insert(AppAction { name: String::new(), exec: String::new() });
            match k {
                "Name" => a.name = v.into(),
                "Exec" => a.exec = strip_field_codes(v),
                _ => {}
            }
            continue;
        }
        match k {
            "Name" => app.name = v.into(),
            "Exec" => app.exec = strip_field_codes(v),
            "Icon" => app.icon = v.into(),
            "Comment" => app.comment = v.into(),
            "GenericName" => app.generic_name = v.into(),
            "Keywords" => app.keywords = v.split(';').filter(|k| !k.is_empty()).map(String::from).collect(),
            "Categories" => app.categories = v.split(';').filter(|c| !c.is_empty()).map(String::from).collect(),
            "Actions" => listed = v.split(';').filter(|a| !a.is_empty()).map(String::from).collect(),
            "Terminal" => app.terminal = v == "true",
            "X-TerminalArgExec" => app.runs_with = Some(v.into()),
            "Type" => is_app = v == "Application",
            "NoDisplay" | "Hidden" if v == "true" => hidden = true,
            "OnlyShowIn" if for_another_desktop(v) => hidden = true,
            _ => {}
        }
    }
    app.actions = listed.iter().filter_map(|a| found.remove(a)).filter(|a| !a.name.is_empty() && !a.exec.is_empty()).collect();
    (is_app && !hidden && !app.name.is_empty() && !app.exec.is_empty()).then_some(app)
}

/// The command that starts the app with this app id or X11 class, if a
/// desktop file is named after it. (Looked up each time: apps get updated.)
pub fn command_of(app_id: &str) -> Option<String> {
    if app_id.is_empty() || app_id.contains('/') {
        return None;
    }
    let names = [app_id.to_string(), app_id.to_lowercase()];
    let text = data_dirs().iter().flat_map(|d| names.iter().map(move |n| d.join("applications").join(format!("{n}.desktop")))).find_map(|p| std::fs::read_to_string(p).ok())?;
    parse_entry(app_id, &text).filter(|a| !a.terminal).map(|a| a.exec)
}

/// Installed apps that belong in a launcher, sorted by name.
pub fn apps() -> Vec<App> {
    let mut by_id: HashMap<String, Option<App>> = HashMap::new();
    // Earlier directories (the user's) take precedence.
    for dir in data_dirs() {
        let Ok(entries) = std::fs::read_dir(dir.join("applications")) else { continue };
        for e in entries.flatten() {
            let path = e.path();
            if path.extension().is_none_or(|x| x != "desktop") {
                continue;
            }
            let id = path.file_stem().unwrap_or_default().to_string_lossy().into_owned();
            if by_id.contains_key(&id) {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(&path) else { continue };
            let app = parse_entry(&id, &text);
            by_id.insert(id, app);
        }
    }
    let mut list: Vec<App> = by_id.into_values().flatten().collect();
    list.sort_by_key(|a| a.name.to_lowercase());
    list
}

/// Terminals, by their program, and what goes before a command to run it in
/// one: the likeliest to be there first. (Weston's own can't.)
const TERMINALS: &[(&str, &str)] = &[
    ("foot", ""), ("kitty", ""), ("alacritty", "-e"), ("ghostty", "-e"), ("wezterm", "-e"), ("konsole", "-e"), ("ptyxis", "--"), ("kgx", "--"),
    ("gnome-terminal", "--"), ("xfce4-terminal", "-x"), ("lxterminal", "-e"), ("st", "-e"), ("urxvt", "-e"), ("xterm", "-e"),
];

/// How a command is run in a terminal here: what goes before it. The one the
/// user `chose` (an app's id), else one of those above, else any that says
/// how. None: there's no terminal.
pub fn terminal(apps: &[App], chose: &str) -> Option<String> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    terminal_of(apps, chose, |program| std::env::split_paths(&path).any(|d| d.join(program).is_file()))
}

fn terminal_of(apps: &[App], chose: &str, there: impl Fn(&str) -> bool) -> Option<String> {
    let with = |program: &str, arg: &str| format!("{program} {arg}").trim_end().to_string();
    let of = |a: &App| {
        let program = a.exec.split(' ').next().filter(|p| there(p))?;
        let name = program.rsplit('/').next()?;
        match TERMINALS.iter().find(|(t, _)| *t == name) {
            Some((_, arg)) => Some(with(program, arg)),
            None => a.runs_with.as_ref().map(|arg| with(&a.exec, arg)),
        }
    };
    apps.iter().find(|a| a.id == chose).and_then(of)
        .or_else(|| TERMINALS.iter().find(|(t, _)| there(t)).map(|(t, arg)| with(t, arg)))
        // (In a Flatpak it would run in there, without the user's programs.)
        .or_else(|| apps.iter().filter(|a| !a.exec.contains("flatpak ")).find_map(of))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn a_png(w: u32, h: u32, colour: png::ColorType, px: &[u8]) -> Icon {
        let mut data = Vec::new();
        let mut e = png::Encoder::new(&mut data, w, h);
        e.set_color(colour);
        e.write_header().unwrap().write_image_data(px).unwrap();
        Icon { mime: "image/png", data }
    }

    #[test]
    fn made_smaller_with_its_colours() {
        // Noise (which doesn't compress), but red on the left; see-through on
        // the right, with a green that mustn't show.
        let px: Vec<u8> = (0..256 * 256u32).flat_map(|i| if i % 256 < 128 { [200 + (i * 7919 % 56) as u8, 0, 0, 255] } else { [0, 255, (i * 7919 % 256) as u8, 0] }).collect();
        let icon = a_png(256, 256, png::ColorType::Rgba, &px);
        for (asked, made) in [(20, 96), (96, 96), (97, 192)] {
            let small = icon.clone().at(asked);
            assert_eq!(small.mime, "image/webp");
            let p = webp::Decoder::new(&small.data).decode().unwrap();
            assert_eq!((p.width(), p.height()), (made, made));
            let at = |x: u32| { let i = ((made / 2 * made + x) * 4) as usize; [p[i], p[i + 1], p[i + 2], p[i + 3]] };
            let [r, g, b, a] = at(made / 4);
            assert!(r > 200 && g == 0 && b == 0 && a == 255);
            assert_eq!(at(made * 3 / 4)[3], 0);
            // (The column at the edge isn't tinted by what can't be seen.)
            assert_eq!(at(made / 2 - 1)[1], 0);
        }
        // Not square, and grey without alpha.
        let grey: Vec<u8> = (0..400 * 200u32).map(|i| (i.wrapping_mul(2_654_435_761) >> 11) as u8).collect();
        let grey = a_png(400, 200, png::ColorType::Grayscale, &grey);
        let p = webp::Decoder::new(&smaller(&grey.data, 96).unwrap()).decode().unwrap();
        assert_eq!((p.width(), p.height()), (96, 48));
    }

    #[test]
    fn left_as_it_is() {
        let small = a_png(64, 64, png::ColorType::Rgba, &[9; 64 * 64 * 4]);
        assert_eq!(small.clone().at(32).data, small.data);
        let big = a_png(256, 256, png::ColorType::Rgba, &(0..256 * 256 * 4u32).map(|i| (i * 7919 % 251) as u8).collect::<Vec<_>>());
        assert_eq!(big.clone().at(200).data, big.data, "bigger than any size it's made at");
        for (mime, data) in [("image/svg+xml", b"<svg/>".to_vec()), ("image/png", b"\x89PNG\r\n\x1a\nnot really".to_vec())] {
            assert_eq!(Icon { mime, data: data.clone() }.at(20).data, data);
        }
    }

    #[test]
    fn a_themes_folders_the_biggest_first() {
        let t = Theme::parse("[Icon Theme]\nName=T\nInherits=breeze, ../../etc,hicolor\nDirectories=16x16/apps,64x64/apps,64x64@2x/apps,48x48/mimetypes,symbolic/apps,../apps\n\n\
            [16x16/apps]\nSize=16\nContext=Applications\n[64x64/apps]\nContext=Applications\nSize=64\nScale=1\n\
            [64x64@2x/apps]\nContext=Applications\nSize=64\nScale=2\n[48x48/mimetypes]\nContext=MimeTypes\nSize=48\n\
            [symbolic/apps]\nContext=Applications\nSize=128\n[../apps]\nContext=Applications\nSize=128\n");
        assert_eq!(t.folders, ["64x64/apps", "16x16/apps"]);
        assert_eq!(t.inherits, ["breeze", "hicolor"]);
        assert!(in_theme("../secret", "x").is_none() && in_theme("Adwaita", "../x").is_none());
    }

    #[test]
    fn a_terminal_thats_there() {
        let app = |id: &str, exec: &str, more: &str| parse_entry(id, &format!("[Desktop Entry]\nType=Application\nName={id}\nExec={exec}\n{more}")).unwrap();
        let apps = [app("Alacritty", "alacritty", ""), app("org.wezfurlong.wezterm", "wezterm start --cwd .", ""), app("new-term", "new-term --window", "X-TerminalArgExec=--\n"), app("gimp", "gimp", "")];
        let is = |chose: &str, there: &[&str]| terminal_of(&apps, chose, |p| there.contains(&p));
        assert_eq!(is("", &["kitty", "xterm"]).as_deref(), Some("kitty"));
        assert_eq!(is("", &["foot", "alacritty"]).as_deref(), Some("foot"));
        assert_eq!(is("Alacritty", &["foot", "alacritty"]).as_deref(), Some("alacritty -e"));
        assert_eq!(is("org.wezfurlong.wezterm", &["foot", "wezterm"]).as_deref(), Some("wezterm -e"));
        // The one chosen is gone, or isn't one.
        assert_eq!(is("Alacritty", &["foot"]).as_deref(), Some("foot"));
        assert_eq!(is("gimp", &["gimp", "foot"]).as_deref(), Some("foot"));
        // One not known here that says how.
        assert_eq!(is("", &["new-term"]).as_deref(), Some("new-term --window --"));
        assert_eq!(is("", &["gimp"]), None);
    }

    #[test]
    fn desktop_entry_with_actions() {
        let text = "[Desktop Entry]\nType=Application\nName=Browser\nExec=browser %U\nActions=new-window;private;missing;\n\n\
                    [Desktop Action private]\nName=New private window\nExec=browser --private %U\n\n\
                    [Desktop Action new-window]\nName=New window\nExec=browser --new-window\n\n\
                    [Other Section]\nName=Not this\n";
        let app = parse_entry("browser", text).expect("an app");
        assert_eq!(app.name, "Browser");
        assert_eq!(app.exec, "browser");
        // In the order the entry lists them; one without a section is left out.
        let names: Vec<(&str, &str)> = app.actions.iter().map(|a| (a.name.as_str(), a.exec.as_str())).collect();
        assert_eq!(names, [("New window", "browser --new-window"), ("New private window", "browser --private")]);
        for (desktops, shown) in [("GNOME;", false), ("UbuntuFrame", false), ("GNOME;Unity;", true), ("WebDE;", true), ("", true)] {
            let text = format!("[Desktop Entry]\nType=Application\nName=X\nExec=x\nOnlyShowIn={desktops}\n");
            assert_eq!(parse_entry("one", &text).is_some(), shown, "{desktops}");
        }
        assert!(parse_entry("hidden", "[Desktop Entry]\nType=Application\nName=X\nExec=x\nNoDisplay=true\n").is_none());
    }
}
