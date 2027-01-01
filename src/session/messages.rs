//! The messages the page sends a session, as they arrive. browser.rs acts on
//! them; docs/reference/wire-protocol.md describes them.

use serde::Deserialize;
use serde_json::Value as Json;

use crate::wayland::upload::UploadFile;

#[derive(Deserialize)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum In {
    /// Browser desktop area size in CSS px, and devicePixelRatio. `full`:
    /// what a full-screen window fills, if that's more (the shell's bars
    /// hide for it); apps are told the screen is that big.
    Output { w: i32, h: i32, #[serde(default = "one")] scale: f64, #[serde(default)] full: Option<(i32, i32)> },
    /// Where the browser put a toplevel (its geometry origin, desktop coords).
    Position { id: u32, x: i32, y: i32 },
    /// Pointer over a window; x/y relative to the window's buffer origin.
    /// Pointer motion; dx/dy are the raw movement since the last event.
    Motion {
        id: u32,
        x: f64,
        y: f64,
        #[serde(default)]
        dx: f64,
        #[serde(default)]
        dy: f64,
    },
    /// Raw movement while the browser holds pointer lock.
    Rel { dx: f64, dy: f64 },
    PointerLockLost,
    Leave,
    /// Release every button the host thinks is held.
    ReleaseButtons,
    /// The session's running apps, windowed or not.
    ListApps,
    /// End an app (all its processes): SIGTERM, or SIGKILL with `kill`.
    AppSignal { pid: i32, #[serde(default)] kill: bool },
    /// Tray item clicked: kind "primary", "secondary" or "context".
    TrayActivate { id: String, kind: String, #[serde(default)] x: i32, #[serde(default)] y: i32 },
    TrayScroll { id: String, delta: i32, #[serde(default)] horizontal: bool },
    TrayMenu { id: String },
    TrayMenuEvent { id: String, item: i32 },
    /// A notification was closed in the page: reason 1 expired, 2 by the user.
    NotificationClosed { id: u32, reason: u32 },
    NotificationAction { id: u32, action: String },
    /// A game controller appeared in the browser (its Gamepad API index).
    PadAdd { i: u32 },
    PadRemove { i: u32 },
    /// A controller's state: buttons 0..1, axes -1..1 (standard mapping).
    Pad { i: u32, b: Vec<f64>, a: Vec<f64> },
    /// The user went to this tab: the keyboard is its window's.
    Active,
    /// The answer to an assistant's question to use this session.
    AssistantMay { n: u32, allow: bool },
    /// Let the assistant working here go on, or hold it up.
    AssistantGo { go: crate::session::assistant::Go },
    /// Bring a window back from its own tab.
    OwnTabEnd { id: u32 },
    /// Whether anyone can see a window (minimized or covered: not).
    Hidden { id: u32, on: bool },
    /// How the page shows a window, to give the next page (see `Win::wm`).
    Wm { id: u32, s: Json },
    /// The session's virtual desktops as the page shows them (how many,
    /// which one): kept for the next page, like `Wm`.
    Desks { s: Json },
    /// The shell's appearance (for apps, through the Settings portal).
    Appearance(Json),
    /// A file dialog's answer: `uris` (none: cancelled), `choices`, `filter`.
    FileChooserDone { id: u32, #[serde(default)] paths: Option<Vec<String>>, #[serde(default)] choices: Json, #[serde(default)] filter: Option<u32> },
    /// The keys the user gave an app that asked for shortcuts (the
    /// GlobalShortcuts portal): `[{id, keys, label}]`; `null`: not now.
    AppShortcutsDone { id: u32, #[serde(default)] shortcuts: Json },
    /// The answer to a question whether an app may do something (the Access
    /// portal); without `allow`: none.
    AccessDone { id: u32, #[serde(default)] allow: Option<bool>, #[serde(default)] choices: Json },
    /// Which apps may use the camera; `forget` one's answer first.
    CameraApps { #[serde(default)] forget: Option<String> },
    /// An app's shortcut pressed or let go.
    AppShortcut { app: String, id: String, pressed: bool },
    /// New keys for an app's shortcut ("": none).
    AppShortcutSet { app: String, id: String, keys: String, #[serde(default)] label: String },
    /// Forget an app's shortcuts (it asks again next time).
    AppShortcutsForget { app: String },
    /// File dialog: list a directory; the places to start from.
    /// (`names`: of these only, whether or not they're hidden.)
    FsList { req: u32, path: String, #[serde(default)] hidden: bool, #[serde(default)] names: Option<Vec<String>> },
    FsPlaces { req: u32 },
    FsMkdir { req: u32, path: String },
    FsFind { req: u32, path: String, query: String, #[serde(default)] hidden: bool },
    /// Media control: play_pause, play, pause, next, previous, stop, seek.
    Media { player: String, action: String, #[serde(default)] position: Option<f64> },
    Button { button: u32, pressed: bool },
    Axis { dx: f64, dy: f64, discrete: bool },
    /// A touchpad scroll ended (on these axes): apps then snap back
    /// content scrolled past its end, start kinetic scrolling, and let go
    /// of the widget the scroll was on.
    AxisStop { #[serde(default)] h: bool, #[serde(default)] v: bool },
    /// Two fingers pinch on a touchpad: how far apart they are compared to
    /// when it began (1), and how far they turned since the last message
    /// (degrees clockwise). `end` ends it; the first message begins it.
    Pinch { #[serde(default = "one")] scale: f64, #[serde(default)] rotation: f64, #[serde(default)] end: bool },
    /// A pen over a window, or touching it (see pen.rs).
    Pen(crate::input::pen::Sample),
    /// It left the window, or the screen.
    PenAway,
    /// evdev keycode.
    Key { code: u32, pressed: bool },
    /// Keys for a window that may not be in front (a shell shortcut sends
    /// keys to an app): evdev codes pressed in order, then let go
    /// backwards. The window has the keyboard for that moment only.
    SendKeys { id: u32, codes: Vec<u32> },
    Focus { id: Option<u32> },
    /// The browser decided a toplevel's size/state.
    /// `tiled`: the edges it's against (top 1, bottom 2, left 4, right 8),
    /// for a window snapped to half or a quarter of the screen.
    Configure { id: u32, w: i32, h: i32, maximized: bool, #[serde(default)] fullscreen: bool, #[serde(default)] tiled: u8 },
    Close { id: u32 },
    DismissPopups,
    /// The answer to a "ping" (`Net::probe`).
    Pong { n: u32 },
    /// Frame `seq` of window `id` is on screen.
    /// `held`: ms the browser kept it before acknowledging (decoding).
    Ack { id: u32, #[serde(default)] seq: u32, #[serde(default)] held: f64 },
    /// Once a second while video plays: which of its frames were seen.
    Shown(crate::session::slow::Shown),
    /// How a window that moved again after a rest was shown at first.
    Start(crate::session::slow::Start),
    /// The browser's video decoder for a window needs a keyframe.
    Keyframe { id: u32 },
    /// The page shows this session (or not: another session is in front,
    /// or the tab is hidden). Hidden sessions keep running but aren't
    /// streamed.
    Visible { on: bool },
    /// What the browser can decode.
    Caps(crate::picture::net::Caps),
    /// Streaming preferences of this browser. `games`: what differs for
    /// games, videos and full-screen windows.
    Stream {
        #[serde(default)]
        games: crate::config::Games,
        #[serde(flatten)]
        prefs: crate::config::Stream,
    },
    Spawn { cmd: String },
    /// Text on the browser's clipboard (sent before a paste reaches the app).
    SetClipboard {
        text: String,
        /// The same, formatted.
        #[serde(default)]
        html: Option<String>,
    },
    /// Files are pasted (sent before the paste reaches the app): their
    /// contents follow.
    PasteBegin { files: Vec<UploadFile> },
    PasteEnd,
    /// The page can (or can no longer) play audio, and whether it decodes
    /// Opus.
    Audio {
        on: bool,
        #[serde(default)]
        opus: bool,
    },
    /// The microphone was switched off.
    MicOff,
    /// The page's camera is the session's, or isn't any more.
    Camera { on: bool },
    /// The answer to an app that wants the screen: what the browser captures
    /// now, in this size (none: the user doesn't want to). `screen`: a whole
    /// screen, not a window or tab.
    ScreenShare { id: u32, #[serde(default)] w: Option<u32>, #[serde(default)] h: Option<u32>, #[serde(default)] screen: bool },
    /// The user stopped sharing, or the page doesn't have it any more.
    ScreenStop { id: u32 },
    /// Mixer: volume or mute of the session's sound devices or app streams.
    Volume(crate::sound::mixer::Set),
    /// A touch point (slot) went down on, moved over or left a window;
    /// x/y like Motion. `cancel` cancels all touch points.
    /// Input method: text being composed (cursor = char range), or done.
    /// `replaces`: bytes before and after the caret it stands for. `n`: the
    /// page's number for this edit.
    ImePreedit { text: String, #[serde(default)] cursor: Option<(usize, usize)>, #[serde(default)] replaces: (u32, u32), #[serde(default)] n: Option<u32> },
    ImeCommit { text: String, #[serde(default)] replaces: (u32, u32), #[serde(default)] n: Option<u32> },
    /// Text from a phone keyboard: committed, or typed as keys.
    Text { text: String, #[serde(default)] n: Option<u32> },
    /// The browser drags files, text or a link over a window.
    DragStart { #[serde(default)] files: bool, #[serde(default)] text: bool, #[serde(default)] uri: bool },
    DragCancel,
    /// Dropped on a window; file contents follow as binary kind 3.
    DropBegin { files: Vec<UploadFile>, #[serde(default)] text: Option<String>, #[serde(default)] uris: Option<String> },
    DropEnd,
    Touch { kind: TouchKind, #[serde(default)] id: u32, #[serde(default)] slot: u32, #[serde(default)] x: f64, #[serde(default)] y: f64 },
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TouchKind {
    Down,
    Motion,
    Up,
    Cancel,
}

fn one() -> f64 {
    1.0
}
