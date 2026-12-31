//! Settings: what there is (`Config` and its parts, with their built-in
//! defaults) and the command-line options. How the layers combine (system
//! defaults, your choices, flags) is in settings.rs.
//!
//! Settings apply to sessions started afterwards (`listen` after a server
//! restart); streaming settings can also be changed per browser, at once.

use std::path::{Path, PathBuf};

use clap::{ArgAction, CommandFactory, FromArgMatches, Parser};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

// (With its path: examples/video_bench.rs includes this file from elsewhere.)
#[path = "config/man.rs"]
mod man;

/// Effective settings.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Config {
    /// Address the web client is served on.
    pub listen: String,
    /// Network interfaces it's also served on, at `listen`'s port, by name
    /// (Tailscale's `tailscale0`, WireGuard's `wg0`), or `*` for every
    /// network. Followed as they come and go, and applied without a
    /// restart (server/listen.rs). Empty: only `listen`.
    pub networks: Vec<String>,
    /// Also serve HTTPS on the same port (browsers only give secure pages
    /// video decoding, sound and the clipboard); plain HTTP from other
    /// devices is sent there.
    pub tls: bool,
    /// Certificate and key (PEM); default: a self-signed one.
    pub tls_cert: Option<PathBuf>,
    pub tls_key: Option<PathBuf>,
    /// Use Tailscale where it's installed (server/tailscale.rs): the
    /// machine's tailnet name with a real certificate, and who each
    /// browser on the tailnet is. Off: WebDE never runs `tailscale`.
    pub tailscale: bool,
    /// Manage VPN connections through NetworkManager (server/vpn.rs) in
    /// Settings → Remote access. Off: WebDE never runs `nmcli`.
    pub network_manager: bool,
    /// Only these tailnet users (their logins, `name@github`) may reach
    /// WebDE over Tailscale, the login page included; they still log in.
    /// Empty: anyone on the tailnet. Needs `tailscale` (server/tailscale.rs).
    pub tailnet_users: Vec<String>,
    /// Apps launched when a session starts.
    pub apps: Vec<String>,
    pub session: Session,
    pub keyboard: Keyboard,
    pub stream: Stream,
    /// Defaults for each browser's own settings.
    pub browser: Browser,
    /// The login session's kiosk (this machine's own screen).
    pub kiosk: Kiosk,
    /// How much WebDE logs: error, warn, info, debug or trace (see
    /// logging.rs; `RUST_LOG` overrides it).
    pub log_level: String,
    /// Other devices may log in with one-time links (Settings → Devices & login →
    /// Add a device). Off: only through a paired login service (WebDE-auth);
    /// this machine's own links still work.
    pub device_links: bool,
    /// How long a login through a login service lasts before the browser
    /// asks it again (hours).
    pub ticket_hours: u32,
    /// The WebDE password (see password.rs), from a file holding it (a
    /// secret, e.g. from agenix or sops). Set here, it can't be changed in
    /// Settings.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub password_file: Option<PathBuf>,
    /// The WebDE password as an Argon2id hash (`webde --hash-password`).
    #[serde(skip_serializing_if = "String::is_empty")]
    pub password_hash: String,
    /// A paired device unused this long asks for the password again (days;
    /// each device can have its own, in Settings → Devices & login).
    pub lock_after_days: u32,
    /// The kiosk locks after this long without input (minutes).
    pub kiosk_lock_minutes: u32,
    /// AI assistants that use WebDE over MCP (Settings → Assistants).
    pub assistants: Assistants,
    /// Serve the shell (the web page) from this folder instead of the
    /// built-in one: a shell's build output, with its index.html (see
    /// docs/SHELLS.md). Read at start.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shell_dir: Option<PathBuf>,
}

/// AI assistants (server/mcp.rs).
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Assistants {
    /// Those that were added may use WebDE. Off: nothing answers at `/mcp`.
    pub enabled: bool,
    /// After the user clicked or typed in a session, an assistant working
    /// there waits until they've been still for so many seconds.
    pub wait_secs: u32,
    /// An assistant's key ends when it goes unused for so many days.
    pub expire_days: u32,
    /// The command of the agent program the chat is with, one that speaks the
    /// Agent Client Protocol (server/chat/). Empty: there's no chat.
    pub chat: String,
    /// The folder the chat's program starts in.
    pub chat_folder: PathBuf,
    pub apps: AssistantApps,
    /// What every assistant is told in the user's own words, before anything
    /// they ask: the chat's program as a system prompt, the others over MCP.
    pub instructions: String,
}

/// The app an assistant opens for each kind, by its id (the desktop file's
/// name without `.desktop`). Empty: it chooses. What each is called:
/// server/mcp.rs's `KINDS`.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct AssistantApps {
    pub browser: String,
    pub email: String,
    pub files: String,
    pub editor: String,
    pub terminal: String,
    pub music: String,
    pub video: String,
    pub pictures: String,
}

impl Default for Assistants {
    fn default() -> Self {
        let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| "/".into());
        let documents = user_folder(&home, "XDG_DOCUMENTS_DIR", "Documents");
        // (Not everyone has one.)
        let chat_folder = if documents.is_dir() { documents } else { home };
        Assistants { enabled: false, wait_secs: 5, expire_days: 90, chat: String::new(), chat_folder, apps: AssistantApps::default(), instructions: String::new() }
    }
}

/// The kiosk: WebDE on this machine's own screen, in a browser on sway
/// (the login screen's WebDE session). Applied to sway as you change it.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Kiosk {
    pub mouse: Pointer,
    pub touchpad: Pointer,
    pub keyboard: KioskKeyboard,
    /// Screens by connector name (HDMI-A-1…); the rest use their preferred mode.
    pub outputs: Vec<KioskOutput>,
    pub shortcuts: Vec<KioskShortcut>,
    /// The browser that shows it, a program's name (Chromium-based). Empty:
    /// the first one found. `WEBDE_KIOSK_BROWSER` overrides it. Read, like
    /// the next, by contrib/webde-session at each login.
    pub browser: String,
    /// The login runs WebDE for other devices only, and shows nothing here.
    /// `WEBDE_HEADLESS` overrides it.
    pub headless: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Pointer {
    /// "adaptive" (accelerated) or "flat".
    pub accel_profile: String,
    /// Speed, -1 to 1.
    pub speed: f64,
    pub natural_scroll: bool,
    pub left_handed: bool,
    /// Scroll distance multiplier.
    pub scroll_factor: f64,
    /// Touchpads: tap to click, and ignore the touchpad while typing.
    pub tap: bool,
    pub disable_while_typing: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct KioskKeyboard {
    /// xkb layout of this machine's keyboard (for typing into the shell;
    /// apps get the layout of the session's own keyboard settings).
    pub layout: String,
    pub variant: String,
    pub options: String,
    /// Key repeat: delay (ms) and rate (per second).
    pub repeat_delay: u32,
    pub repeat_rate: u32,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct KioskOutput {
    pub name: String,
    /// "1920x1080@60Hz"; empty: the screen's preferred mode.
    pub mode: String,
    /// 0: sway's choice.
    pub scale: f64,
    pub adaptive_sync: bool,
    pub enabled: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct KioskShortcut {
    /// sway's syntax: Ctrl+Alt+BackSpace, Mod4+l…
    pub keys: String,
    /// "logout", "screen_off" (toggles), or "command".
    pub action: String,
    /// For "command": run this.
    pub command: String,
}

impl Default for Kiosk {
    fn default() -> Self {
        Kiosk {
            mouse: Pointer { tap: false, disable_while_typing: false, ..Pointer::default() },
            touchpad: Pointer { natural_scroll: true, ..Pointer::default() },
            keyboard: KioskKeyboard::default(),
            outputs: Vec::new(),
            shortcuts: vec![KioskShortcut { keys: "Ctrl+Alt+BackSpace".into(), action: "logout".into(), command: String::new() }],
            browser: String::new(),
            headless: false,
        }
    }
}

impl Default for Pointer {
    fn default() -> Self {
        Pointer { accel_profile: "adaptive".into(), speed: 0.0, natural_scroll: false, left_handed: false, scroll_factor: 1.0, tap: true, disable_while_typing: true }
    }
}

impl Default for KioskKeyboard {
    fn default() -> Self {
        KioskKeyboard { layout: String::new(), variant: String::new(), options: String::new(), repeat_delay: 400, repeat_rate: 30 }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Session {
    /// Import GPU (dmabuf) buffers on a render node.
    pub gpu: bool,
    /// Render node; default: the first /dev/dri/renderD*.
    pub render_node: Option<PathBuf>,
    /// Run X11 apps through Xwayland.
    pub xwayland: bool,
    /// X11 apps draw at the screen's scale, as Wayland apps do. Off, they
    /// draw at 1× and are enlarged: blurry, but the right size for those
    /// that know nothing of scales (Wine).
    pub sharp_x11: bool,
    /// Virtual audio devices streamed to the browser.
    pub audio: bool,
    /// A camera for apps (PipeWire), showing a browser's.
    pub camera: bool,
    /// A private D-Bus session bus, so apps started through D-Bus open in
    /// the session rather than on the host desktop.
    pub dbus: bool,
    /// Services that must not run twice, like the keyring: on the private
    /// bus they're passed through to the host's session bus if it runs
    /// them, and can't be started otherwise.
    pub dbus_forward: Vec<String>,
    /// Where files dropped from the browser are saved.
    pub drop_dir: PathBuf,
    /// Where screenshots are saved.
    pub screenshot_dir: PathBuf,
    /// Program names of apps that run once per user whatever the display
    /// (browsers, Electron apps, Steam). Started in a session while
    /// running on the host's own desktop, their window would open there;
    /// the page offers to close them first. Empty: never ask.
    pub single_instance_apps: Vec<String>,
    /// Debug: check every partial frame update against a full copy.
    pub check_damage: bool,
    /// After a session crashes, or the machine restarts: start its apps
    /// again and put their windows back (see layout.rs).
    pub restore: Restore,
}

/// xkb keymap; empty fields use libxkbcommon's defaults (and its
/// XKB_DEFAULT_* variables).
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Keyboard {
    pub layout: String,
    pub variant: String,
    pub options: String,
    pub model: String,
}

/// How windows are sent to the browser (defaults; each browser can
/// override them in its settings).
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Stream {
    pub quality: Quality,
    /// Quality of games, videos and full-screen windows.
    pub games_quality: GamesQuality,
    /// Video encoder for busy windows.
    pub video: VideoEncoder,
    /// Video codec: H.264, or HEVC where the GPU encodes it and the
    /// browser decodes it.
    pub codec: VideoCodec,
    /// Frame rate cap per window.
    pub max_fps: u32,
    /// Bandwidth cap in kbit/s (0 = none), besides the measured
    /// bandwidth.
    pub max_kbps: u32,
    /// What matters more when a window moves (scrolling, animations):
    /// smoothness or sharpness.
    pub prefer: Prefer,
    /// When a window being resized is told its new size (the page does
    /// this; the session only keeps the default).
    pub resize: Resize,
    /// The share of the browser's screen pixels apps render at, 0.25 to 1
    /// (1: every pixel; 0.5 on a 2× screen is 1×, a quarter of the data).
    /// The page applies it. The old words still read: "device" is 1,
    /// "standard" 0.5.
    #[serde(deserialize_with = "resolution")]
    pub resolution: f64,
    /// Full-screen games and videos with fewer pixels than the browser's
    /// screen are enlarged sharply, with FSR 1 (the page does it).
    pub sharp_upscaling: bool,
    /// How the session's sound is sent: Opus at a bitrate, or uncompressed
    /// (also what browsers that can't decode Opus get).
    pub sound: Sound,
}

fn resolution<'de, D: serde::Deserializer<'de>>(d: D) -> Result<f64, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum R {
        Share(f64),
        Word(String),
    }
    Ok(match R::deserialize(d)? {
        R::Share(v) => v,
        R::Word(w) if w == "standard" => 0.5,
        R::Word(w) if w == "device" => 1.0,
        R::Word(w) => return Err(serde::de::Error::custom(format!("resolution: a share from 0.25 to 1, not \"{w}\""))),
    })
}

/// Defaults for the settings each browser keeps for itself (Settings on
/// that device changes them there).
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Browser {
    /// What the Command key of a Mac sends.
    pub command_key: CommandKey,
    /// Play the session's sound in the browser.
    pub sound: bool,
    /// The browser's processing of the microphone.
    pub echo_cancellation: bool,
    pub noise_suppression: bool,
    pub auto_gain: bool,
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum CommandKey {
    /// Ctrl on a Mac (copy, paste… as on Linux), Super elsewhere.
    #[default]
    Auto,
    Ctrl,
    Super,
}

impl Default for Browser {
    fn default() -> Self {
        Browser { command_key: CommandKey::Auto, sound: true, echo_cancellation: true, noise_suppression: true, auto_gain: true }
    }
}

/// Bringing a session's windows back (`session.restore`).
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Restore {
    /// Offered: the page has a Restore button for each saved session.
    #[default]
    Ask,
    /// Done by itself: when WebDE starts with no sessions running, and when
    /// a session crashes (not again if it crashes soon after).
    Always,
    /// Nothing is saved.
    Never,
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq, clap::ValueEnum)]
#[serde(rename_all = "lowercase")]
pub enum Resize {
    /// Like live on fast networks, otherwise like pause.
    #[default]
    Auto,
    /// While you drag, which can lag on slow networks.
    Live,
    /// When the pointer pauses, and when you let go.
    Pause,
    /// Only when you let go.
    Release,
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq, clap::ValueEnum)]
#[serde(rename_all = "lowercase")]
pub enum Prefer {
    /// Video only for lasting motion, at a higher bitrate; sharpened
    /// quickly.
    Sharpness,
    #[default]
    Balanced,
    /// Video at the first signs of motion, on 2× screens big windows at
    /// half resolution while they move; sharpened once they settle.
    Smoothness,
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq, clap::ValueEnum)]
#[serde(rename_all = "lowercase")]
pub enum Sound {
    /// About 1.5 Mbit/s while sound is playing.
    Uncompressed,
    /// 160 kbit/s. Sounds nearly identical to uncompressed.
    #[default]
    High,
    /// 96 kbit/s. Good for music and calls.
    Standard,
    /// 48 kbit/s. Suits slow connections.
    Low,
}

impl Sound {
    /// Opus's bitrate in kbit/s, or None for uncompressed.
    pub fn opus_kbps(self) -> Option<u32> {
        match self {
            Sound::Uncompressed => None,
            Sound::High => Some(160),
            Sound::Standard => Some(96),
            Sound::Low => Some(48),
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq, clap::ValueEnum)]
#[serde(rename_all = "lowercase")]
pub enum Quality {
    /// Adjusts to the connection, up to best.
    #[default]
    Auto,
    // ("lossless" was a level of its own, without video.)
    /// Up to 150 Mbit/s in games.
    #[serde(alias = "lossless")]
    #[value(alias = "lossless")]
    Best,
    /// Up to 100 Mbit/s in games.
    High,
    /// Up to 50 Mbit/s in games.
    Balanced,
    /// Up to 10 Mbit/s in games.
    Low,
}

impl Quality {
    /// Bits per pixel of video at this level, as far as the connection
    /// allows. At 2560×1440 and 60 fps: 150, 100, 50 and 10 Mbit/s.
    pub fn video_bpp(self) -> f64 {
        match self {
            Quality::Auto | Quality::Best => 0.68,
            Quality::High => 0.45,
            Quality::Balanced => 0.225,
            Quality::Low => 0.045,
        }
    }
}

/// The quality of games, videos and full-screen windows: that of everything
/// else, or a level of their own.
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq, clap::ValueEnum)]
#[serde(rename_all = "lowercase")]
pub enum GamesQuality {
    /// The same as --quality.
    #[default]
    Same,
    /// Adjusts to the connection, up to best.
    Auto,
    /// Up to 150 Mbit/s.
    Best,
    /// Up to 100 Mbit/s.
    High,
    /// Up to 50 Mbit/s.
    Balanced,
    /// Up to 10 Mbit/s.
    Low,
}

/// What a browser sets for games, videos and full-screen windows alone;
/// None: as for everything else. (Their quality is in `Stream`: the server
/// has a default for it, these are only ever a browser's own.)
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Games {
    pub max_fps: Option<u32>,
    /// The share of the pixels `Stream::resolution` leaves that a
    /// full-screen window is sent with. What its app draws stays as it is.
    pub resolution: Option<f64>,
    pub codec: Option<VideoCodec>,
    pub max_kbps: Option<u32>,
}

impl Stream {
    /// The quality of a window; `game`: it's full screen, or says it shows
    /// a game or a video.
    pub fn quality_of(&self, game: bool) -> Quality {
        match self.games_quality {
            _ if !game => self.quality,
            GamesQuality::Same => self.quality,
            GamesQuality::Auto => Quality::Auto,
            GamesQuality::Best => Quality::Best,
            GamesQuality::High => Quality::High,
            GamesQuality::Balanced => Quality::Balanced,
            GamesQuality::Low => Quality::Low,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq, clap::ValueEnum)]
#[serde(rename_all = "lowercase")]
pub enum VideoEncoder {
    /// The GPU if it can (VAAPI, or else Vulkan), otherwise the CPU.
    #[default]
    Auto,
    /// The GPU, using VAAPI.
    Vaapi,
    /// The GPU, using Vulkan Video.
    Vulkan,
    /// The CPU, using x264.
    X264,
    /// Never send video, only pictures.
    Off,
}

/// Which codec video is sent in. HEVC needs about a third less data for a
/// film or a game, and far less at low bit rates, but some GPUs' HEVC
/// encoders lose track of fast scrolling (measured: 6× the data at 10 px a
/// frame), and only some browsers decode it. It's only encoded on the GPU:
/// in software it's too slow to keep up.
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq, clap::ValueEnum)]
#[serde(rename_all = "lowercase")]
pub enum VideoCodec {
    /// HEVC for games, videos and full-screen windows, H.264 for the rest.
    #[default]
    Auto,
    /// H.264 for every window.
    H264,
    /// HEVC for every window.
    Hevc,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            listen: "127.0.0.1:8080".into(),
            networks: Vec::new(),
            tls: true,
            tls_cert: None,
            tls_key: None,
            tailscale: true,
            network_manager: true,
            tailnet_users: Vec::new(),
            apps: Vec::new(),
            session: Session::default(),
            keyboard: Keyboard::default(),
            stream: Stream::default(),
            browser: Browser::default(),
            kiosk: Kiosk::default(),
            log_level: "info".into(),
            device_links: true,
            ticket_hours: 12,
            password_file: None,
            password_hash: String::new(),
            lock_after_days: 14,
            kiosk_lock_minutes: 10,
            assistants: Assistants::default(),
            shell_dir: None,
        }
    }
}

/// Program names of single-instance apps: the default for
/// `session.single_instance_apps`.
const DEFAULT_SINGLE_INSTANCE_APPS: &[&str] = &[
    "chromium", "chromium-browser", "chrome", "google-chrome", "google-chrome-stable", "brave", "brave-browser",
    "vivaldi", "vivaldi-bin", "msedge", "microsoft-edge", "opera", "helium", "thorium", "code", "code-insiders",
    "codium", "vscodium", "cursor", "windsurf", "electron", "discord", "vesktop", "slack", "spotify", "obsidian",
    "signal-desktop", "element-desktop", "telegram-desktop", "steam", "firefox", "librewolf", "floorp", "zen",
    "thunderbird", "teams-for-linux",
];

/// One of the user's folders (Pictures), which can have another name (in
/// their language): xdg-user-dirs keeps it in `user-dirs.dirs`.
fn user_folder(home: &Path, name: &str, usual: &str) -> PathBuf {
    let conf = std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from).unwrap_or_else(|| home.join(".config"));
    std::fs::read_to_string(conf.join("user-dirs.dirs")).ok().and_then(|text| user_dir(&text, name, home)).unwrap_or_else(|| home.join(usual))
}

/// A folder in `user-dirs.dirs`: `NAME="$HOME/Folder"` or `NAME="/folder"`.
/// None if it isn't there, or is the home folder itself (which means it's
/// off).
fn user_dir(text: &str, name: &str, home: &Path) -> Option<PathBuf> {
    let value = text.lines().find_map(|l| l.trim().strip_prefix(name)?.strip_prefix('='))?.trim().trim_matches('"');
    let dir = match value.strip_prefix("$HOME") {
        Some(rest) => home.join(rest.trim_start_matches('/')),
        None => PathBuf::from(value),
    };
    (dir.is_absolute() && dir != home).then_some(dir)
}

impl Default for Session {
    fn default() -> Self {
        let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| "/tmp".into());
        Session {
            gpu: true,
            render_node: None,
            xwayland: true,
            sharp_x11: true,
            audio: true,
            camera: true,
            dbus: true,
            dbus_forward: ["org.freedesktop.secrets", "org.freedesktop.impl.portal.Secret", "org.kde.kwalletd5", "org.kde.kwalletd6"]
                .map(String::from)
                .to_vec(),
            drop_dir: home.join("Downloads/WebDE"),
            screenshot_dir: user_folder(&home, "XDG_PICTURES_DIR", "Pictures").join("Screenshots"),
            single_instance_apps: DEFAULT_SINGLE_INSTANCE_APPS.iter().map(|s| s.to_string()).collect(),
            check_damage: false,
            restore: Restore::Ask,
        }
    }
}

impl Default for Stream {
    fn default() -> Self {
        Stream { quality: Quality::Auto, games_quality: GamesQuality::Same, video: VideoEncoder::Auto, codec: VideoCodec::Auto, max_fps: 60, max_kbps: 0, prefer: Prefer::Balanced, resize: Resize::Auto, resolution: 1.0, sharp_upscaling: true, sound: Sound::High }
    }
}

/// Bools from flags or env: `--x`, `--x=false`, `WEBDE_X=0`.
fn bool_arg(s: &str) -> Result<bool, String> {
    match s.to_ascii_lowercase().as_str() {
        "1" | "true" | "yes" | "on" | "" => Ok(true),
        "0" | "false" | "no" | "off" => Ok(false),
        _ => Err(format!("expected true/false, got {s:?}")),
    }
}

/// The options' headings, in `--help` and in the manual page.
mod heading {
    pub const COMMANDS: &str = "Commands (each does one thing, then exits)";
    pub const SETTINGS: &str = "Settings files";
    pub const SERVER: &str = "Server and network";
    pub const LOGIN: &str = "Logging in";
    pub const SESSIONS: &str = "Sessions and apps";
    pub const KEYBOARD: &str = "Keyboard";
    pub const STREAMING: &str = "Streaming";
    pub const LOGS: &str = "Logs";
}

// The first paragraph is what `-h` shows; the rest is for `--help` and the
// manual page (config/man.rs). `[default: …]` ends the first paragraph.
#[derive(Parser, Debug, Default)]
#[command(
    name = "webde",
    version = env!("WEBDE_BUILD_TEXT"),
    about = "A Linux desktop that you use from a web browser",
    override_usage = "webde [OPTIONS] [APP]...\n       webde COMMAND",
    after_help = "Use --help for details, or see the manual page: man webde",
    after_long_help = man::AFTER_HELP,
    disable_help_flag = true,
    disable_version_flag = true
)]
pub struct Cli {
    /// Apps to start in each new session, each one a shell command
    #[arg(value_name = "APP")]
    pub apps: Vec<String>,

    /// Print a one-time link for logging in on the server
    ///
    /// Open the link in a browser on the server itself. With --device, the link is for another device.
    #[arg(long, help_heading = heading::COMMANDS)]
    pub login_link: bool,
    /// With --login-link: make the link for another device, with this name
    ///
    /// Also prints a pairing code, which can be entered on the device’s login page instead.
    #[arg(long, value_name = "NAME", requires = "login_link", help_heading = heading::COMMANDS)]
    pub device: Option<String>,
    /// Set the WebDE password
    ///
    /// Asks for the new password. Paired devices stay paired, but need the new password to unlock.
    #[arg(long, help_heading = heading::COMMANDS)]
    pub set_password: bool,
    /// Set WebDE up in a menu, in this terminal
    ///
    /// Covers the password, the network, Tailscale, how WebDE starts and the other settings. Nothing changes until you save.
    #[arg(long, help_heading = heading::COMMANDS)]
    pub menuconfig: bool,
    /// Print a hash of a password, for --password-hash
    ///
    /// Asks for the password and prints an Argon2id hash. The WebDE password doesn’t change.
    #[arg(long, help_heading = heading::COMMANDS)]
    pub hash_password: bool,
    /// Print a code for pairing a login service (WebDE-auth)
    #[arg(long, help_heading = heading::COMMANDS)]
    pub pair: bool,
    /// Print the settings in effect, in the format of config.toml
    #[arg(long, help_heading = heading::COMMANDS)]
    pub print_config: bool,
    /// Print a bug report
    ///
    /// The report contains system details, settings, sessions, recent logs and crash reports. Check it before you share it.
    #[arg(long, help_heading = heading::COMMANDS)]
    pub report: bool,
    /// Print the licences of the libraries included in WebDE
    #[arg(long, alias = "licenses", help_heading = heading::COMMANDS)]
    pub licences: bool,
    /// Print the manual page, in roff format
    ///
    /// To read it without installing it, run: webde --man | man -l -
    #[arg(long, help_heading = heading::COMMANDS)]
    pub man: bool,
    /// Print help (-h prints a summary)
    #[arg(long, short, action = ArgAction::Help, help_heading = heading::COMMANDS)]
    pub help: Option<bool>,
    /// Print the version
    #[arg(long, short = 'V', action = ArgAction::Version, help_heading = heading::COMMANDS)]
    pub version: Option<bool>,

    /// File with your own settings [default: $XDG_CONFIG_HOME/webde/config.toml]
    ///
    /// Holds only what you changed. Settings in WebDE writes to this file.
    #[arg(long, env = "WEBDE_CONFIG", value_name = "FILE", help_heading = heading::SETTINGS)]
    pub config: Option<PathBuf>,
    /// File with the system’s defaults, in the format of config.toml [default: none]
    ///
    /// Your own settings take precedence over this file. On NixOS, the module writes it.
    #[arg(long, env = "WEBDE_DEFAULTS", value_name = "FILE", help_heading = heading::SETTINGS)]
    pub defaults: Option<PathBuf>,
    /// Change any setting for this run, such as stream.max_fps=30
    ///
    /// The value is written as in config.toml. Can be used more than once. --print-config lists the names.
    #[arg(long = "set", value_name = "NAME=VALUE", help_heading = heading::SETTINGS)]
    pub set: Vec<String>,

    /// Address and port to listen on [default: 127.0.0.1:8080]
    ///
    /// With the default, only the server itself can connect. Use 0.0.0.0:8080 for every network, or --networks to choose networks by name.
    #[arg(long, short, env = "WEBDE_LISTEN", value_name = "ADDR:PORT", help_heading = heading::SERVER)]
    pub listen: Option<String>,
    /// Network interfaces to serve WebDE on as well, at the same port [default: none]
    ///
    /// A comma-separated list, such as tailscale0,wg0. Use * for every network and none for no networks.
    #[arg(long, env = "WEBDE_NETWORKS", value_name = "NAMES", help_heading = heading::SERVER)]
    pub networks: Option<String>,
    /// Serve HTTPS, on the same port as HTTP [default: true]
    ///
    /// Browsers on other devices only allow video, sound, the microphone and the clipboard over HTTPS.
    #[arg(long, env = "WEBDE_TLS", value_name = "BOOL", num_args = 0..=1, default_missing_value = "true", value_parser = bool_arg, help_heading = heading::SERVER)]
    pub tls: Option<bool>,
    /// Certificate for HTTPS, as a PEM file [default: a self-signed certificate]
    #[arg(long, env = "WEBDE_TLS_CERT", value_name = "FILE", help_heading = heading::SERVER)]
    pub tls_cert: Option<PathBuf>,
    /// Private key of the certificate, as a PEM file
    #[arg(long, env = "WEBDE_TLS_KEY", value_name = "FILE", help_heading = heading::SERVER)]
    pub tls_key: Option<PathBuf>,
    /// Use Tailscale if it’s installed [default: true]
    ///
    /// Provides a trusted certificate for the server’s Tailscale name and shows which device each browser runs on.
    #[arg(long, env = "WEBDE_TAILSCALE", value_name = "BOOL", num_args = 0..=1, default_missing_value = "true", value_parser = bool_arg, help_heading = heading::SERVER)]
    pub tailscale: Option<bool>,
    /// Tailscale users who can open WebDE over Tailscale [default: everyone in the tailnet]
    ///
    /// A comma-separated list, such as name@github. They still need to log in. Use none to allow everyone.
    #[arg(long, env = "WEBDE_TAILNET_USERS", value_name = "USERS", help_heading = heading::SERVER)]
    pub tailnet_users: Option<String>,
    /// Manage the server’s VPN connections in Settings, using NetworkManager [default: true]
    #[arg(long, env = "WEBDE_NETWORK_MANAGER", value_name = "BOOL", num_args = 0..=1, default_missing_value = "true", value_parser = bool_arg, help_heading = heading::SERVER)]
    pub network_manager: Option<bool>,
    /// Folder with another shell to serve [default: the built-in shell]
    ///
    /// The folder holds the shell’s build output: the web page that WebDE shows.
    #[arg(long, env = "WEBDE_SHELL_DIR", value_name = "DIR", help_heading = heading::SERVER)]
    pub shell_dir: Option<PathBuf>,
    /// Folder for the sockets of running sessions [default: $XDG_RUNTIME_DIR/webde]
    ///
    /// Each WebDE that runs at the same time needs a folder of its own.
    #[arg(long, env = "WEBDE_RUNTIME_DIR", value_name = "DIR", help_heading = heading::SERVER)]
    pub runtime_dir: Option<PathBuf>,

    /// File that contains the WebDE password
    ///
    /// Replaces a password set in WebDE. The password can also be given in the environment variable WEBDE_PASSWORD.
    #[arg(long, env = "WEBDE_PASSWORD_FILE", value_name = "FILE", help_heading = heading::LOGIN)]
    pub password_file: Option<PathBuf>,
    /// WebDE password as an Argon2id hash
    ///
    /// Create the hash with --hash-password.
    #[arg(long, env = "WEBDE_PASSWORD_HASH", value_name = "HASH", help_heading = heading::LOGIN)]
    pub password_hash: Option<String>,
    /// Allow login links for other devices [default: true]
    ///
    /// If this is off, other devices can only log in through a login service.
    #[arg(long, env = "WEBDE_DEVICE_LINKS", value_name = "BOOL", num_args = 0..=1, default_missing_value = "true", value_parser = bool_arg, help_heading = heading::LOGIN)]
    pub device_links: Option<bool>,

    /// Folder for files that are dropped onto WebDE [default: ~/Downloads/WebDE]
    #[arg(long, env = "WEBDE_DROP_DIR", value_name = "DIR", help_heading = heading::SESSIONS)]
    pub drop_dir: Option<PathBuf>,
    /// Apps that can only run once [default: common browsers, Electron apps and Steam]
    ///
    /// A comma-separated list of program names. If one is already open on the server’s desktop, WebDE offers to close it there first. Use none for no apps.
    #[arg(long, env = "WEBDE_SINGLE_INSTANCE_APPS", value_name = "NAMES", help_heading = heading::SESSIONS)]
    pub single_instance_apps: Option<String>,
    /// Run X11 apps, using Xwayland [default: true]
    #[arg(long, env = "WEBDE_XWAYLAND", value_name = "BOOL", num_args = 0..=1, default_missing_value = "true", value_parser = bool_arg, help_heading = heading::SESSIONS)]
    pub xwayland: Option<bool>,
    /// Play the sound of apps in the browser, and offer them its microphone [default: true]
    #[arg(long, env = "WEBDE_AUDIO", value_name = "BOOL", num_args = 0..=1, default_missing_value = "true", value_parser = bool_arg, help_heading = heading::SESSIONS)]
    pub audio: Option<bool>,
    /// Offer apps the browser’s camera [default: true]
    ///
    /// Works in apps that support PipeWire cameras.
    #[arg(long, env = "WEBDE_CAMERA", value_name = "BOOL", num_args = 0..=1, default_missing_value = "true", value_parser = bool_arg, help_heading = heading::SESSIONS)]
    pub camera: Option<bool>,
    /// Give each session its own D-Bus session bus [default: true]
    ///
    /// Without it, links, file managers and notifications can open on the server’s desktop.
    #[arg(long, env = "WEBDE_DBUS", value_name = "BOOL", num_args = 0..=1, default_missing_value = "true", value_parser = bool_arg, help_heading = heading::SESSIONS)]
    pub dbus: Option<bool>,
    /// Let apps draw with the GPU [default: true]
    ///
    /// Apps share the result with WebDE directly (dmabuf).
    #[arg(long, env = "WEBDE_GPU", value_name = "BOOL", num_args = 0..=1, default_missing_value = "true", value_parser = bool_arg, help_heading = heading::SESSIONS)]
    pub gpu: Option<bool>,
    /// GPU to use [default: the first /dev/dri/renderD*]
    #[arg(long, env = "WEBDE_RENDER_NODE", value_name = "PATH", help_heading = heading::SESSIONS)]
    pub render_node: Option<PathBuf>,
    /// Compare each window update with a full copy, and log differences
    ///
    /// Helps to find drawing problems, but is slow.
    #[arg(long, env = "WEBDE_CHECK_DAMAGE", action = ArgAction::SetTrue, help_heading = heading::SESSIONS)]
    pub check_damage: bool,

    /// Keyboard layout for apps, such as us or us,de [default: XKB_DEFAULT_LAYOUT, or us]
    #[arg(long, env = "WEBDE_XKB_LAYOUT", value_name = "LAYOUT", help_heading = heading::KEYBOARD)]
    pub xkb_layout: Option<String>,
    /// Variant of the keyboard layout, such as dvorak
    #[arg(long, env = "WEBDE_XKB_VARIANT", value_name = "VARIANT", help_heading = heading::KEYBOARD)]
    pub xkb_variant: Option<String>,
    /// Keyboard layout options, such as ctrl:nocaps,compose:ralt
    #[arg(long, env = "WEBDE_XKB_OPTIONS", value_name = "OPTIONS", help_heading = heading::KEYBOARD)]
    pub xkb_options: Option<String>,

    /// Picture quality [default: auto]
    #[arg(long, env = "WEBDE_QUALITY", value_name = "LEVEL", value_enum, help_heading = heading::STREAMING)]
    pub quality: Option<Quality>,
    /// Picture quality of games, videos and full-screen windows [default: same]
    #[arg(long, env = "WEBDE_GAMES_QUALITY", value_name = "LEVEL", value_enum, help_heading = heading::STREAMING)]
    pub games_quality: Option<GamesQuality>,
    /// What encodes video [default: auto]
    #[arg(long, env = "WEBDE_VIDEO", value_name = "ENCODER", value_enum, help_heading = heading::STREAMING)]
    pub video: Option<VideoEncoder>,
    /// Video codec [default: auto]
    ///
    /// HEVC is only used if the server’s GPU can encode it and the browser can decode it. Otherwise, video is sent as H.264.
    #[arg(long, env = "WEBDE_CODEC", value_name = "CODEC", value_enum, help_heading = heading::STREAMING)]
    pub codec: Option<VideoCodec>,
    /// Maximum frame rate of each window [default: 60]
    #[arg(long, env = "WEBDE_MAX_FPS", value_name = "FPS", help_heading = heading::STREAMING)]
    pub max_fps: Option<u32>,
    /// Bandwidth limit in kbit/s, or 0 for no limit [default: 0]
    #[arg(long, env = "WEBDE_MAX_KBPS", value_name = "KBPS", help_heading = heading::STREAMING)]
    pub max_kbps: Option<u32>,
    /// When apps redraw while you resize their windows [default: auto]
    #[arg(long, env = "WEBDE_RESIZE", value_name = "WHEN", value_enum, help_heading = heading::STREAMING)]
    pub resize: Option<Resize>,
    /// Sound quality [default: high]
    #[arg(long, env = "WEBDE_SOUND", value_name = "LEVEL", value_enum, help_heading = heading::STREAMING)]
    pub sound: Option<Sound>,

    /// How much detail to log [default: info]
    #[arg(long, env = "WEBDE_LOG", value_name = "LEVEL", value_parser = ["error", "warn", "info", "debug", "trace"], help_heading = heading::LOGS)]
    pub log_level: Option<String>,

    /// Print a one-time login token for the kiosk and exit (used by the login session)
    #[arg(long, hide = true)]
    pub kiosk_token: bool,
    /// Internal: run as the compositor of this session (started by the server)
    #[arg(long, hide = true, value_name = "ID")]
    pub session_id: Option<String>,
    /// Options given on the command line (not through their environment
    /// variable): they win over everything, for this run.
    #[arg(skip)]
    pub from_command_line: Vec<String>,
}

pub fn default_path() -> PathBuf {
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))
        .unwrap_or_else(|| "/tmp".into());
    base.join("webde/config.toml")
}

/// `~/x` → `$HOME/x`.
pub fn expand(p: PathBuf) -> PathBuf {
    match (p.strip_prefix("~"), std::env::var_os("HOME")) {
        (Ok(rest), Some(home)) => PathBuf::from(home).join(rest),
        _ => p,
    }
}

/// A comma-separated list of names; "none" is the empty list.
fn parse_names(v: &str) -> Vec<String> {
    if v.trim().eq_ignore_ascii_case("none") {
        return Vec::new();
    }
    v.split(',').map(|n| n.trim().to_string()).filter(|n| !n.is_empty()).collect()
}

impl Cli {
    /// The manual page (`--man`), in roff.
    pub fn manual() -> String {
        man::page(&Cli::command())
    }

    /// The command line, noting which options were given on it.
    pub fn parse_with_sources() -> Cli {
        let matches = man::for_terminal(Cli::command()).get_matches();
        let mut cli = Cli::from_arg_matches(&matches).unwrap_or_else(|e| e.exit());
        cli.from_command_line = matches
            .ids()
            .filter(|id| matches.value_source(id.as_str()) == Some(clap::parser::ValueSource::CommandLine))
            .map(|id| id.to_string())
            .collect();
        cli
    }

    /// Config file path in use.
    pub fn config_path(&self) -> PathBuf {
        self.config.clone().map(expand).unwrap_or_else(default_path)
    }

    /// Settings given through the named options (a flag, or its
    /// environment variable): (option, setting, value).
    pub fn named(&self) -> Vec<(&'static str, &'static str, Value)> {
        let mut out = Vec::new();
        let mut add = |id: &'static str, path: &'static str, v: Option<Value>| {
            if let Some(v) = v {
                out.push((id, path, v));
            }
        };
        fn val<T: Serialize>(v: &Option<T>) -> Option<Value> {
            v.as_ref().map(|v| serde_json::to_value(v).expect("settings are plain values"))
        }
        add("listen", "listen", val(&self.listen));
        add("networks", "networks", self.networks.as_deref().map(|v| json!(parse_names(v))));
        add("tls", "tls", val(&self.tls));
        add("tls_cert", "tls_cert", val(&self.tls_cert));
        add("tls_key", "tls_key", val(&self.tls_key));
        add("tailscale", "tailscale", val(&self.tailscale));
        add("network_manager", "network_manager", val(&self.network_manager));
        add("tailnet_users", "tailnet_users", self.tailnet_users.as_deref().map(|v| json!(parse_names(v))));
        add("apps", "apps", (!self.apps.is_empty()).then(|| json!(self.apps)));
        add("gpu", "session.gpu", val(&self.gpu));
        add("render_node", "session.render_node", val(&self.render_node));
        add("xwayland", "session.xwayland", val(&self.xwayland));
        add("audio", "session.audio", val(&self.audio));
        add("camera", "session.camera", val(&self.camera));
        add("dbus", "session.dbus", val(&self.dbus));
        add("drop_dir", "session.drop_dir", val(&self.drop_dir));
        add("single_instance_apps", "session.single_instance_apps", self.single_instance_apps.as_deref().map(|v| json!(parse_names(v))));
        add("check_damage", "session.check_damage", self.check_damage.then_some(json!(true)));
        add("xkb_layout", "keyboard.layout", val(&self.xkb_layout));
        add("xkb_variant", "keyboard.variant", val(&self.xkb_variant));
        add("xkb_options", "keyboard.options", val(&self.xkb_options));
        add("quality", "stream.quality", val(&self.quality));
        add("games_quality", "stream.games_quality", val(&self.games_quality));
        add("video", "stream.video", val(&self.video));
        add("codec", "stream.codec", val(&self.codec));
        add("max_fps", "stream.max_fps", val(&self.max_fps));
        add("max_kbps", "stream.max_kbps", val(&self.max_kbps));
        add("resize", "stream.resize", val(&self.resize));
        add("sound", "stream.sound", val(&self.sound));
        add("log_level", "log_level", val(&self.log_level));
        add("device_links", "device_links", val(&self.device_links));
        add("password_file", "password_file", val(&self.password_file));
        add("password_hash", "password_hash", val(&self.password_hash));
        add("shell_dir", "shell_dir", val(&self.shell_dir));
        out
    }
}

impl Keyboard {
    pub fn xkb(&self) -> smithay::input::keyboard::XkbConfig<'_> {
        smithay::input::keyboard::XkbConfig {
            rules: "",
            model: &self.model,
            layout: &self.layout,
            variant: &self.variant,
            options: (!self.options.is_empty()).then(|| self.options.clone()),
        }
    }
}

#[cfg(test)]
#[path = "config/tests.rs"]
mod tests;
