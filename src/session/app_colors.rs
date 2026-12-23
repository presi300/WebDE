//! The colour scheme, in GTK and KDE apps.
//!
//! GTK 4 (libadwaita) and GTK 3 (with the adw-gtk3 theme) take colours only
//! from the user's `gtk.css`, in `gtk-4.0` and `gtk-3.0` of their config
//! folder. So WebDE writes a file of its own there, `webde.css`, and a first
//! line in `gtk.css` that includes it: what the user has in theirs comes
//! after, and wins. Turned off, both go again. A `gtk.css` that something
//! else looks after (a link, as Stylix, Home Manager and dotfile managers
//! make, or one that can't be written) is left alone, and the page is told.
//!
//! KDE's apps outside Plasma use the schemes called BreezeDark and
//! BreezeLight, by the portal's dark or light. The session has a folder of
//! its own first in `XDG_DATA_DIRS` (services/portal.rs) and puts the scheme
//! there under both names, so this reaches only the session's apps.
//!
//! Apps read all this as they start: open ones keep their colours.
//!
//! KDE's apps get the icon theme here too, from a `kdeglobals` in the
//! session's own config folder. (GTK's ask the Settings portal for it.)

use std::path::{Path, PathBuf};

use crate::session::state::State;
use crate::logging::OrLog;

const GTK: [&str; 2] = ["gtk-3.0", "gtk-4.0"];
const OURS: &str = "webde.css";
/// What the line in `gtk.css` starts with, to find it again.
const IMPORT: &str = "@import url(\"webde.css\");";
const IMPORT_LINE: &str = "@import url(\"webde.css\"); /* WebDE's colour scheme: Settings, Appearance */\n";

// base16's places (web/packages/shell/src/shell/schemes.ts).
const WINDOW: usize = 0;
const PANEL: usize = 1;
const SELECTION: usize = 2;
const WEAK: usize = 4;
const TEXT: usize = 5;
const RED: usize = 8;
const ORANGE: usize = 9;
const YELLOW: usize = 10;
const GREEN: usize = 11;
const PURPLE: usize = 14;
const BROWN: usize = 15;

type Rgb = [u8; 3];

/// The scheme's sixteen and the accent.
struct Colors {
    base: [Rgb; 16],
    accent: Rgb,
}

fn parse(hex: &str) -> Option<Rgb> {
    let n = u32::from_str_radix(hex.strip_prefix('#')?, 16).ok()?;
    let [_, r, g, b] = n.to_be_bytes();
    Some([r, g, b])
}

/// How light it looks, 0..1 (WCAG's relative luminance).
fn luminance(c: Rgb) -> f64 {
    let [r, g, b] = c.map(|v| {
        let v = f64::from(v) / 255.0;
        if v <= 0.04045 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) }
    });
    0.2126 * r + 0.7152 * g + 0.0722 * b
}

fn contrast(a: Rgb, b: Rgb) -> f64 {
    let (a, b) = (luminance(a), luminance(b));
    (a.max(b) + 0.05) / (a.min(b) + 0.05)
}

impl Colors {
    fn new(colors: &[String], accent: (f64, f64, f64)) -> Option<Colors> {
        let base: Vec<Rgb> = colors.iter().filter_map(|c| parse(c)).collect();
        let part = |v: f64| (v * 255.0).round() as u8;
        Some(Colors { base: base.try_into().ok()?, accent: [part(accent.0), part(accent.1), part(accent.2)] })
    }

    /// Text on that colour: the scheme's background or its text, whichever
    /// is easier to read.
    fn on(&self, c: Rgb) -> Rgb {
        let (dark, light) = (self.base[WINDOW], self.base[TEXT]);
        if contrast(dark, c) >= contrast(light, c) { dark } else { light }
    }

    /// The colours libadwaita and adw-gtk3 have names for.
    fn gtk(&self) -> String {
        let hex = |[r, g, b]: Rgb| format!("#{r:02x}{g:02x}{b:02x}");
        let mut css = String::from("/* Written by WebDE (Settings, Appearance, Colour GTK and KDE apps), again\n   whenever its colour scheme changes. Your own rules go in gtk.css. */\n");
        let mut define = |name: &str, value: &str| css.push_str(&format!("@define-color {name} {value};\n"));
        for (name, c) in [("accent", self.accent), ("destructive", self.base[RED]), ("success", self.base[GREEN]), ("warning", self.base[YELLOW]), ("error", self.base[RED])] {
            define(&format!("{name}_color"), &hex(c));
            define(&format!("{name}_bg_color"), &hex(c));
            define(&format!("{name}_fg_color"), &hex(self.on(c)));
        }
        for (name, back) in [("window", WINDOW), ("view", WINDOW), ("headerbar", PANEL), ("sidebar", PANEL), ("secondary_sidebar", PANEL), ("card", PANEL), ("thumbnail", PANEL), ("dialog", PANEL), ("popover", PANEL)] {
            define(&format!("{name}_bg_color"), &hex(self.base[back]));
            define(&format!("{name}_fg_color"), &hex(self.base[TEXT]));
        }
        // (Those of windows that aren't in use.)
        for name in ["headerbar", "sidebar", "secondary_sidebar"] {
            define(&format!("{name}_backdrop_color"), "@window_bg_color");
        }
        define("headerbar_border_color", &hex(self.base[TEXT]));
        for (name, shades) in [("blue", self.accent), ("green", self.base[GREEN]), ("yellow", self.base[YELLOW]), ("orange", self.base[ORANGE]), ("red", self.base[RED]), ("purple", self.base[PURPLE]), ("brown", self.base[BROWN])] {
            for n in 1..=5 {
                define(&format!("{name}_{n}"), &hex(shades));
            }
        }
        css
    }

    /// A KDE colour scheme.
    fn kde(&self) -> String {
        let rgb = |[r, g, b]: Rgb| format!("{r},{g},{b}");
        let mut text = String::from("# Written by WebDE for this session.\n[General]\nName=WebDE\n");
        let mut group = |name: &str, back: Rgb, other: Rgb, front: Rgb, weak: Rgb, link: Rgb| {
            text.push_str(&format!("\n[Colors:{name}]\n"));
            for (key, c) in [
                ("BackgroundNormal", back), ("BackgroundAlternate", other),
                ("DecorationFocus", self.accent), ("DecorationHover", self.accent),
                ("ForegroundNormal", front), ("ForegroundActive", link), ("ForegroundInactive", weak),
                ("ForegroundLink", link), ("ForegroundVisited", if link == front { front } else { self.base[PURPLE] }),
                ("ForegroundNegative", self.base[RED]), ("ForegroundNeutral", self.base[ORANGE]), ("ForegroundPositive", self.base[GREEN]),
            ] {
                text.push_str(&format!("{key}={}\n", rgb(c)));
            }
        };
        for (name, back, other) in [("Window", WINDOW, PANEL), ("View", WINDOW, PANEL), ("Button", SELECTION, PANEL), ("Header", PANEL, WINDOW), ("Tooltip", PANEL, SELECTION), ("Complementary", PANEL, SELECTION)] {
            group(name, self.base[back], self.base[other], self.base[TEXT], self.base[WEAK], self.accent);
        }
        let on = self.on(self.accent);
        group("Selection", self.accent, self.accent, on, on, on);
        text
    }
}

/// The user's config folder (where GTK looks).
fn config_home() -> Option<PathBuf> {
    std::env::var_os("XDG_CONFIG_HOME").filter(|d| !d.is_empty()).map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))
}

fn writable(path: &Path) -> bool {
    use std::os::unix::ffi::OsStrExt;
    let Ok(path) = std::ffi::CString::new(path.as_os_str().as_bytes()) else { return false };
    // SAFETY: a valid C string, only read.
    unsafe { libc::access(path.as_ptr(), libc::W_OK) == 0 }
}

/// Whether something else looks after that folder's `gtk.css`.
fn managed(folder: &Path) -> bool {
    let css = folder.join("gtk.css");
    let link = |p: &Path| p.symlink_metadata().is_ok_and(|m| m.is_symlink());
    link(folder) || link(&css) || (folder.exists() && !writable(folder)) || (css.exists() && !writable(&css))
}

/// Write a file whole, if it says anything else: an app starting now reads
/// the old one or the new one.
fn write(path: &Path, text: &str) -> std::io::Result<()> {
    if std::fs::read_to_string(path).is_ok_and(|now| now == text) {
        return Ok(());
    }
    let tmp = path.with_extension("webde-tmp");
    std::fs::write(&tmp, text)?;
    if let Ok(m) = path.metadata() {
        std::fs::set_permissions(&tmp, m.permissions())?;
    }
    std::fs::rename(tmp, path)
}

/// The user's `gtk.css` with the line that includes ours, or without it.
fn with_import(css: &str, on: bool) -> String {
    let rest: String = css.split_inclusive('\n').filter(|l| !l.starts_with(IMPORT)).collect();
    if on { format!("{IMPORT_LINE}{rest}") } else { rest }
}

/// Put the colours in one of GTK's folders, or (none) take them out again.
fn set_gtk(folder: &Path, colors: Option<&str>) -> std::io::Result<()> {
    if managed(folder) {
        return Ok(());
    }
    let (css, ours) = (folder.join("gtk.css"), folder.join(OURS));
    let now = match std::fs::read_to_string(&css) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        // (Not text: not to be rewritten.)
        Err(e) => return Err(e),
    };
    if let Some(colors) = colors {
        std::fs::create_dir_all(folder)?;
        // (First, as gtk.css is about to ask for it.)
        write(&ours, colors)?;
        return write(&css, &with_import(&now, true));
    }
    if now.contains(IMPORT) {
        match with_import(&now, false) {
            rest if rest.is_empty() => std::fs::remove_file(&css)?,
            rest => write(&css, &rest)?,
        }
    }
    match std::fs::remove_file(&ours) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// Give new apps the scheme, or their own colours again. `None`: nobody has
/// said (the page's shell doesn't know about it), so what's there stays.
pub fn set(state: &State, on: Option<bool>, colors: &[String], accent: (f64, f64, f64)) {
    let Some(on) = on else { return };
    let colors = if on { Colors::new(colors, accent) } else { None };
    if on && colors.is_none() {
        return; // (Not said yet which: the page will.)
    }
    let css = colors.as_ref().map(Colors::gtk);
    if let Some(config) = config_home() {
        for folder in GTK {
            set_gtk(&config.join(folder), css.as_deref()).or_warn("the colours of GTK apps");
        }
    }
    let kde = crate::services::portal::data_dir(&state.session.dir, &state.session.id).join("color-schemes");
    let done = match &colors {
        Some(c) => std::fs::create_dir_all(&kde).and_then(|()| {
            let text = c.kde();
            write(&kde.join("BreezeDark.colors"), &text)?;
            write(&kde.join("BreezeLight.colors"), &text)
        }),
        None if kde.exists() => std::fs::remove_dir_all(&kde),
        None => Ok(()),
    };
    done.or_warn("the colours of KDE apps");
}

/// The icon theme for new KDE apps; empty: their own. (One chosen in the
/// user's own `kdeglobals` wins.)
pub fn set_icons(state: &State, theme: &str) {
    let file = crate::services::portal::config_dir(&state.session.dir, &state.session.id).join("kdeglobals");
    let done = if theme.is_empty() || theme.contains('\n') {
        std::fs::remove_file(&file).or_else(|e| if e.kind() == std::io::ErrorKind::NotFound { Ok(()) } else { Err(e) })
    } else {
        file.parent().map_or(Ok(()), std::fs::create_dir_all).and_then(|()| write(&file, &format!("# Written by WebDE for this session.\n[Icons]\nTheme={theme}\n")))
    };
    done.or_warn("the icons of KDE apps");
}

/// Whether GTK apps keep the colours something else gives them, for the page.
pub fn gtk_managed() -> bool {
    config_home().is_some_and(|c| GTK.iter().any(|f| managed(&c.join(f))))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("webde-app-colors-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn the_users_own_css_comes_back() {
        let dir = folder("own");
        let css = dir.join("gtk.css");
        let own = "window { color: red; }\n/* @import url(\"webde.css\"); */";
        std::fs::write(&css, own).unwrap();
        set_gtk(&dir, Some("one")).unwrap();
        set_gtk(&dir, Some("two")).unwrap();
        assert_eq!(std::fs::read_to_string(dir.join(OURS)).unwrap(), "two");
        assert_eq!(std::fs::read_to_string(&css).unwrap(), format!("{IMPORT_LINE}{own}"), "one line, first");
        set_gtk(&dir, None).unwrap();
        assert_eq!(std::fs::read_to_string(&css).unwrap(), own);
        assert!(!dir.join(OURS).exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn nothing_is_left_where_there_was_nothing() {
        let dir = folder("none");
        set_gtk(&dir, Some("one")).unwrap();
        set_gtk(&dir, None).unwrap();
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_link_is_somebody_elses() {
        let dir = folder("link");
        std::fs::write(dir.join("theirs"), "theirs").unwrap();
        std::os::unix::fs::symlink(dir.join("theirs"), dir.join("gtk.css")).unwrap();
        assert!(managed(&dir));
        set_gtk(&dir, Some("one")).unwrap();
        assert_eq!(std::fs::read_to_string(dir.join("theirs")).unwrap(), "theirs");
        assert!(!dir.join(OURS).exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn text_on_the_accent_can_be_read() {
        let mut base = vec!["#101010".to_string(); 16];
        base[TEXT] = "#f0f0f0".into();
        let c = |accent| Colors::new(&base, accent).unwrap();
        assert!(c((0.9, 0.9, 0.5)).gtk().contains("@define-color accent_fg_color #101010;"));
        assert!(c((0.1, 0.1, 0.5)).kde().contains("[Colors:Selection]\nBackgroundNormal=26,26,128\nBackgroundAlternate=26,26,128\nDecorationFocus=26,26,128\nDecorationHover=26,26,128\nForegroundNormal=240,240,240\n"));
        assert!(Colors::new(&base[1..], (0.0, 0.0, 0.0)).is_none());
    }
}
