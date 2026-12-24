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
    /// Live on this machine, in the kiosk and on a fast link; when the
    /// pointer pauses otherwise.
    #[default]
    Auto,
    /// Continuously while dragging (each size is a redraw and a full
    /// frame over the network).
    Live,
    /// When the pointer pauses, and on release.
    Pause,
    /// Only on release.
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
    /// 48 kHz stereo PCM, ~1.5 Mbit/s while something plays.
    Uncompressed,
    /// Opus at 160 kbit/s: hard to tell from uncompressed.
    #[default]
    High,
    /// Opus at 96 kbit/s.
    Standard,
    /// Opus at 48 kbit/s, for slow connections.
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
    /// As good as the connection allows, up to `Best`.
    #[default]
    Auto,
    /// Stills are always exact, video gets all it can use. ("lossless"
    /// was a level of its own, without video; it reads as this one.)
    #[serde(alias = "lossless")]
    #[value(alias = "lossless")]
    Best,
    High,
    Balanced,
    /// Minimal bandwidth: strong compression everywhere.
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
    #[default]
    Same,
    Auto,
    Best,
    High,
    Balanced,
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
    /// Hardware (VAAPI, else Vulkan) if available, otherwise software (x264).
    #[default]
    Auto,
    Vaapi,
    /// Hardware, through Vulkan Video.
    Vulkan,
    X264,
    /// Never use video.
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
    /// HEVC for games, videos and full-screen windows where it can be, else
    /// H.264.
    #[default]
    Auto,
    H264,
    /// HEVC for every window, where it can be.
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

#[derive(Parser, Debug, Default)]
#[command(name = "webde", version = env!("WEBDE_BUILD_TEXT"), about = "A Wayland desktop whose window manager runs in the browser")]
pub struct Cli {
    /// Address to serve the web client on [default: 127.0.0.1:8080]
    #[arg(long, short, env = "WEBDE_LISTEN", value_name = "ADDR:PORT")]
    pub listen: Option<String>,
    /// Network interfaces to serve on too, at the same port, comma-separated: e.g. tailscale0, or * for every network, none for none [default: none]
    #[arg(long, env = "WEBDE_NETWORKS", value_name = "NAMES")]
    pub networks: Option<String>,
    /// Serve HTTPS too (on the same port) [default: true]
    #[arg(long, env = "WEBDE_TLS", value_name = "BOOL", num_args = 0..=1, default_missing_value = "true", value_parser = bool_arg)]
    pub tls: Option<bool>,
    /// TLS certificate (PEM) [default: a self-signed one in $XDG_CONFIG_HOME/webde/tls]
    #[arg(long, env = "WEBDE_TLS_CERT", value_name = "FILE")]
    pub tls_cert: Option<PathBuf>,
    /// TLS private key (PEM)
    #[arg(long, env = "WEBDE_TLS_KEY", value_name = "FILE")]
    pub tls_key: Option<PathBuf>,
    /// Use Tailscale where it's installed: a real certificate for its name, who's connecting [default: true]
    #[arg(long, env = "WEBDE_TAILSCALE", value_name = "BOOL", num_args = 0..=1, default_missing_value = "true", value_parser = bool_arg)]
    pub tailscale: Option<bool>,
    /// Manage VPN connections through NetworkManager in Settings [default: true]
    #[arg(long, env = "WEBDE_NETWORK_MANAGER", value_name = "BOOL", num_args = 0..=1, default_missing_value = "true", value_parser = bool_arg)]
    pub network_manager: Option<bool>,
    /// Only these tailnet users may reach WebDE over Tailscale, comma-separated (name@github), none for anyone [default: anyone]
    #[arg(long, env = "WEBDE_TAILNET_USERS", value_name = "LOGINS")]
    pub tailnet_users: Option<String>,
    /// Config file: your choices, as Settings saves them [default: $XDG_CONFIG_HOME/webde/config.toml]
    #[arg(long, env = "WEBDE_CONFIG", value_name = "FILE")]
    pub config: Option<PathBuf>,
    /// System defaults (TOML, any settings), under your choices; the Nix module writes it
    #[arg(long, env = "WEBDE_DEFAULTS", value_name = "FILE")]
    pub defaults: Option<PathBuf>,
    /// Set any setting for this run, e.g. --set stream.max_fps=30 (repeatable; the value is TOML)
    #[arg(long = "set", value_name = "KEY=VALUE")]
    pub set: Vec<String>,
    /// Import GPU buffers (dmabuf) [default: true]
    #[arg(long, env = "WEBDE_GPU", value_name = "BOOL", num_args = 0..=1, default_missing_value = "true", value_parser = bool_arg)]
    pub gpu: Option<bool>,
    /// GPU render node [default: first /dev/dri/renderD*]
    #[arg(long, env = "WEBDE_RENDER_NODE", value_name = "PATH")]
    pub render_node: Option<PathBuf>,
    /// Run X11 apps through Xwayland [default: true]
    #[arg(long, env = "WEBDE_XWAYLAND", value_name = "BOOL", num_args = 0..=1, default_missing_value = "true", value_parser = bool_arg)]
    pub xwayland: Option<bool>,
    /// Virtual audio devices streamed to the browser [default: true]
    #[arg(long, env = "WEBDE_AUDIO", value_name = "BOOL", num_args = 0..=1, default_missing_value = "true", value_parser = bool_arg)]
    pub audio: Option<bool>,
    /// A camera for apps, showing a browser's [default: true]
    #[arg(long, env = "WEBDE_CAMERA", value_name = "BOOL", num_args = 0..=1, default_missing_value = "true", value_parser = bool_arg)]
    pub camera: Option<bool>,
    /// Give each session its own D-Bus session bus [default: true]
    #[arg(long, env = "WEBDE_DBUS", value_name = "BOOL", num_args = 0..=1, default_missing_value = "true", value_parser = bool_arg)]
    pub dbus: Option<bool>,
    /// Where files dropped from the browser are saved [default: ~/Downloads/WebDE]
    #[arg(long, env = "WEBDE_DROP_DIR", value_name = "DIR")]
    pub drop_dir: Option<PathBuf>,
    /// Apps that run once per user, which the page offers to close on the host first (comma-separated program names; "none" for none)
    #[arg(long, env = "WEBDE_SINGLE_INSTANCE_APPS", value_name = "NAMES")]
    pub single_instance_apps: Option<String>,
    /// Keyboard layout, e.g. "us", "de" or "us,ru" [default: XKB_DEFAULT_LAYOUT or us]
    #[arg(long, env = "WEBDE_XKB_LAYOUT", value_name = "LAYOUT")]
    pub xkb_layout: Option<String>,
    /// Keyboard layout variant, e.g. "dvorak"
    #[arg(long, env = "WEBDE_XKB_VARIANT", value_name = "VARIANT")]
    pub xkb_variant: Option<String>,
    /// xkb options, e.g. "ctrl:nocaps,compose:ralt"
    #[arg(long, env = "WEBDE_XKB_OPTIONS", value_name = "OPTIONS")]
    pub xkb_options: Option<String>,
    /// Streaming quality [default: auto]
    #[arg(long, env = "WEBDE_QUALITY", value_enum)]
    pub quality: Option<Quality>,
    /// Streaming quality of games, videos and full-screen windows [default: same]
    #[arg(long, env = "WEBDE_GAMES_QUALITY", value_enum)]
    pub games_quality: Option<GamesQuality>,
    /// Video encoder for busy windows [default: auto]
    #[arg(long, env = "WEBDE_VIDEO", value_enum)]
    pub video: Option<VideoEncoder>,
    /// Video codec: HEVC where the GPU and the browser can, else H.264 [default: auto]
    #[arg(long, env = "WEBDE_CODEC", value_enum)]
    pub codec: Option<VideoCodec>,
    /// Frame rate cap per window [default: 60]
    #[arg(long, env = "WEBDE_MAX_FPS", value_name = "FPS")]
    pub max_fps: Option<u32>,
    /// Bandwidth cap in kbit/s, 0 = none [default: 0]
    #[arg(long, env = "WEBDE_MAX_KBPS", value_name = "KBPS")]
    pub max_kbps: Option<u32>,
    /// When a window being resized is told its new size [default: auto]
    #[arg(long, env = "WEBDE_RESIZE", value_enum)]
    pub resize: Option<Resize>,
    /// How sound is sent: Opus at high/standard/low quality, or uncompressed [default: high]
    #[arg(long, env = "WEBDE_SOUND", value_enum)]
    pub sound: Option<Sound>,
    /// Debug: check partial frame updates against full copies
    #[arg(long, env = "WEBDE_CHECK_DAMAGE", action = ArgAction::SetTrue)]
    pub check_damage: bool,
    /// Print the effective settings (as config.toml) and exit
    #[arg(long)]
    pub print_config: bool,
    /// How much to log: error, warn, info, debug or trace [default: info]
    #[arg(long, env = "WEBDE_LOG", value_name = "LEVEL", value_parser = ["error", "warn", "info", "debug", "trace"])]
    pub log_level: Option<String>,
    /// Print a bug report (system, settings, sessions, recent logs and crashes) and exit
    #[arg(long)]
    pub report: bool,
    /// Allow one-time login links for other devices [default: true]
    #[arg(long, env = "WEBDE_DEVICE_LINKS", value_name = "BOOL", num_args = 0..=1, default_missing_value = "true", value_parser = bool_arg)]
    pub device_links: Option<bool>,
    /// Print a code to pair a login service (WebDE-auth) with and exit
    #[arg(long)]
    pub pair: bool,
    /// Serve the shell from this folder (a shell's build output) instead of the built-in one
    #[arg(long, env = "WEBDE_SHELL_DIR", value_name = "DIR")]
    pub shell_dir: Option<PathBuf>,
    /// A file holding the WebDE password (WEBDE_PASSWORD also works, and is removed from the environment)
    #[arg(long, env = "WEBDE_PASSWORD_FILE", value_name = "FILE")]
    pub password_file: Option<PathBuf>,
    /// The WebDE password as an Argon2id hash (see --hash-password)
    #[arg(long, env = "WEBDE_PASSWORD_HASH", value_name = "HASH", hide_env_values = true)]
    pub password_hash: Option<String>,
    /// Set the WebDE password (asks for it) and exit; every other device has to unlock again
    #[arg(long)]
    pub set_password: bool,
    /// Print an Argon2id hash of a password (asks for it), for password_hash, and exit
    #[arg(long)]
    pub hash_password: bool,
    /// Print the licences of the libraries built into WebDE and exit
    #[arg(long, alias = "licenses")]
    pub licences: bool,
    /// Print a one-time link to log in with on the server (with --device: for another device) and exit
    #[arg(long)]
    pub login_link: bool,
    /// With --login-link: a link for another device, with this name
    #[arg(long, value_name = "NAME", requires = "login_link")]
    pub device: Option<String>,
    /// Print a one-time login token for the kiosk and exit (used by the login session)
    #[arg(long, hide = true)]
    pub kiosk_token: bool,
    /// Where sessions keep their sockets and logs [default: $XDG_RUNTIME_DIR/webde]
    #[arg(long, env = "WEBDE_RUNTIME_DIR", value_name = "DIR")]
    pub runtime_dir: Option<PathBuf>,
    /// Internal: run as the compositor of this session (started by the server)
    #[arg(long, hide = true, value_name = "ID")]
    pub session_id: Option<String>,
    /// Apps to launch in each new session (each one a shell command)
    #[arg(value_name = "APP")]
    pub apps: Vec<String>,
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
    /// The command line, noting which options were given on it.
    pub fn parse_with_sources() -> Cli {
        let matches = Cli::command().get_matches();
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
mod tests {
    use super::*;

    #[test]
    fn user_dirs() {
        let home = Path::new("/home/ana");
        let text = "# made by xdg-user-dirs\nXDG_MUSIC_DIR=\"$HOME/\"\nXDG_PICTURES_DIR=\"$HOME/Снимки\"\nXDG_VIDEOS_DIR=\"/data/video\"\n";
        assert_eq!(user_dir(text, "XDG_PICTURES_DIR", home), Some(home.join("Снимки")));
        assert_eq!(user_dir(text, "XDG_VIDEOS_DIR", home), Some("/data/video".into()));
        assert_eq!(user_dir(text, "XDG_MUSIC_DIR", home), None, "off: the home folder itself");
        assert_eq!(user_dir(text, "XDG_DESKTOP_DIR", home), None);
    }
}
