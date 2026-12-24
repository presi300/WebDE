//! An AI assistant working in this session: what the server asks for it
//! (server/mcp.rs), one JSON request at a time over `web::ASK_PATH`.
//!
//! It sees windows as pictures and uses them with the session's one pointer
//! and keyboard, through the same messages a page sends (messages.rs). What
//! it does waits in a queue: until the user has let go of the mouse and
//! keyboard, and before each picture until the window holds still.
//!
//! A session is the assistant's own, or the user's: then the user is asked
//! first. Either way they see what it does, and can hold it up. That's
//! decided here, so whatever the server asks, a stopped assistant stops.
//!
//! Without a page nobody decides about windows' sizes: then this does.

use std::collections::{HashMap, VecDeque};
use std::sync::mpsc::Sender;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Deserialize;
use serde_json::{Value as Json, json};
use smithay::reexports::calloop::timer::{TimeoutAction, Timer};
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::utils::{Logical, Point, Rectangle, Size};
use smithay::wayland::compositor::with_states;

use crate::input::keys;
use crate::picture::{encoder, still, surfaces};
use crate::session::browser::handle_msg;
use crate::session::messages::In;
use crate::session::state::{State, WinKind, toplevel_title, window_geometry};
use crate::session::viewers::MAX_DEPTH;
use crate::web::Answer;

/// How often the queue is looked at while there's something in it.
const TICK: Duration = Duration::from_millis(15);
/// A window that hasn't drawn for this long holds still. (Below half a
/// second, the pace of a blinking caret.)
const STILL: Duration = Duration::from_millis(250);
/// How long an app gets to begin drawing after something was done to it.
const BEGINS: Duration = Duration::from_millis(300);
/// Something that never holds still (a video) is looked at after this long.
const NEVER_STILL: Duration = Duration::from_secs(3);
/// How long a started app has for its first window.
const APPEARS: Duration = Duration::from_secs(20);
/// How long an action waits for the user to let go before the assistant is
/// told to try later: most programs give up on a call after a minute.
const USER_BUSY: Duration = Duration::from_secs(40);
/// How long the user has to answer whether it may use their session. (The
/// same minute.)
const TO_ANSWER: Duration = Duration::from_secs(50);
/// After "Don't allow" it isn't asked again for this long.
const NOT_NOW: Duration = Duration::from_secs(300);
/// It may use the user's session until it has done nothing for this long.
const MAY_FOR: Duration = Duration::from_secs(15 * 60);
/// How often that is checked.
const CHECK_MAY: Duration = Duration::from_secs(30);
/// Between the steps of one action: apps take a click right after the
/// pointer came for a slip.
const BETWEEN: u64 = 30;
/// After a window came to the front (and a page heard of it).
const TO_FRONT: u64 = 120;
/// A drag moves in this many steps: apps go by the movement, not the end.
const DRAG_STEPS: u32 = 12;
/// A picture's longest side at most. AI models make bigger ones smaller
/// themselves, and then what they point at is somewhere else.
const LONGEST: f64 = 1568.0;
/// A part is shown at most this many times its size.
const CLOSEST: f64 = 3.0;
/// A picture that would be bigger as a PNG is sent as a JPEG: AI models take
/// some MB at most, and it's slower to send.
const BIGGEST_PNG: usize = 1_500_000;
const JPEG_QUALITY: u8 = 88;
/// One click of a wheel (WHEEL_CLICK in pointer.ts).
const WHEEL_CLICK: f64 = 15.0;
/// The most clicks of a wheel, presses of a key and characters at once.
const MOST_SCROLL: i32 = 50;
const MOST_TIMES: u32 = 100;
const MOST_TEXT: usize = 20_000;
/// The longest it may ask to wait before a look, in seconds.
const MOST_WAIT: f64 = 30.0;
/// The most text it gets from the clipboard, in bytes.
const MOST_CLIPBOARD: usize = 100_000;
/// How long the app that has the clipboard gets to hand it over.
const CLIPBOARD_IN: Duration = Duration::from_secs(5);
/// How many of the things it did the page is told.
const LOG: usize = 50;
/// A text it typed is cut there in that list.
const LOG_TEXT: usize = 60;

/// Whether the assistant may go on.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Go {
    #[default]
    On,
    /// It may look, but do nothing.
    Paused,
    /// Nor look.
    Stopped,
}

#[derive(Clone, Debug, Deserialize)]
struct By {
    id: String,
    name: String,
}

/// What the server asks.
#[derive(Debug, Deserialize)]
struct Ask {
    by: By,
    /// It's the assistant's own session: the user isn't asked.
    #[serde(default)]
    own: bool,
    /// How long the user must have been still, in seconds.
    #[serde(default)]
    wait: u32,
    /// With a picture of the window once it's done.
    #[serde(default)]
    look: bool,
    #[serde(flatten)]
    what: What,
}

/// Points are in the picture last given of the window.
#[derive(Debug, Deserialize)]
#[serde(tag = "t", rename_all = "snake_case")]
enum What {
    Windows,
    /// `area`: only that part of it (x, y, w, h), bigger. `after`: in so many
    /// seconds.
    Look { id: u32, #[serde(default)] area: Option<[f64; 4]>, #[serde(default)] after: f64 },
    Move { id: u32, x: f64, y: f64 },
    /// `keys`: held meanwhile ("ctrl").
    Click { id: u32, x: f64, y: f64, #[serde(default)] button: Button, #[serde(default = "one")] times: u32, #[serde(default)] keys: String },
    /// `onto`: to a point in another window.
    Drag { id: u32, from: [f64; 2], to: [f64; 2], #[serde(default)] onto: Option<u32>, #[serde(default)] button: Button },
    /// In clicks of a wheel, down and right.
    Scroll { id: u32, x: f64, y: f64, #[serde(default)] down: i32, #[serde(default)] right: i32 },
    Type { id: u32, text: String },
    /// "ctrl+s", or several one after the other: "ctrl+k ctrl+s".
    Keys { id: u32, keys: String, #[serde(default = "one")] times: u32 },
    Focus { id: u32 },
    Resize { id: u32, w: i32, h: i32 },
    Show { id: u32, how: How },
    Close { id: u32 },
    Launch { cmd: String },
    Clipboard,
    SetClipboard { text: String },
}

#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Button {
    #[default]
    Left,
    Middle,
    Right,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
enum How {
    Normal,
    Maximized,
    Fullscreen,
}

fn one() -> u32 {
    1
}

impl Button {
    /// Its evdev code.
    fn code(self) -> u32 {
        match self {
            Button::Left => 0x110,
            Button::Right => 0x111,
            Button::Middle => 0x112,
        }
    }
}

impl What {
    /// Whether it only looks: that doesn't get in the user's way.
    fn only_looks(&self) -> bool {
        matches!(self, What::Windows | What::Look { .. })
    }

    /// The window it's about.
    fn window(&self) -> Option<u32> {
        match self {
            What::Windows | What::Launch { .. } | What::Clipboard | What::SetClipboard { .. } => None,
            What::Look { id, .. } | What::Move { id, .. } | What::Click { id, .. } | What::Drag { id, .. } | What::Scroll { id, .. } => Some(*id),
            What::Type { id, .. } | What::Keys { id, .. } | What::Focus { id } | What::Resize { id, .. } | What::Show { id, .. } | What::Close { id } => Some(*id),
        }
    }
}

/// Where a picture was taken: the window's point at its corner, and its
/// scale.
#[derive(Clone, Copy)]
struct Seen {
    corner: Point<i32, Logical>,
    scale: f64,
}

impl Seen {
    /// A point in the picture as one in the window.
    fn point(self, (x, y): (f64, f64)) -> (f64, f64) {
        (x / self.scale + self.corner.x as f64, y / self.scale + self.corner.y as f64)
    }
}

enum Step {
    /// The pointer over a window's point.
    To(u32, (f64, f64)),
    Button(u32, bool),
    Key(u32, bool),
    Wheel(f64, f64),
    Text(String),
    /// Close the menus that are open, unless the point is in one.
    Dismiss(u32, (f64, f64)),
    Msg(In),
    Rest(u64),
}

enum Stage {
    /// Until the user has let go.
    Waits,
    Does(VecDeque<Step>),
    /// Until the app it started has a window.
    Appears,
    /// Until what's to be looked at holds still.
    Settles(Instant),
}

/// Something asked for, on its way.
struct Job {
    ask: Ask,
    reply: Sender<Answer>,
    stage: Stage,
    /// When this stage began, and when its next step may be.
    since: Instant,
    next: Instant,
    /// The windows there were before.
    before: Vec<u32>,
    left_out: String,
}

/// A question to the user, and what waits for the answer.
struct Question {
    n: u32,
    by: By,
    then: Vec<(Ask, Sender<Answer>)>,
}

#[derive(Default)]
pub struct Assistant {
    /// Who works here, and whether the session is its own.
    by: Option<By>,
    own: bool,
    go: Go,
    /// What it did, for the page: when (ms) and what.
    log: VecDeque<Json>,
    /// Where it pointed last.
    pointed: Option<Json>,
    /// When it last asked for something.
    last: Option<Instant>,
    wait: Duration,
    jobs: VecDeque<Job>,
    question: Option<Question>,
    asked: u32,
    /// Who was told "Don't allow", and when.
    not_now: Option<(String, Instant)>,
    /// When the user last did something in a window.
    user: Option<Instant>,
    seen: HashMap<u32, Seen>,
    /// Windows' sizes before they were maximized (without a page).
    sizes: HashMap<u32, Size<i32, Logical>>,
}

impl Assistant {
    /// A message from a page: the user at work, if it's input. Moving the
    /// pointer isn't by itself, but goes on with it.
    pub fn user_did(&mut self, msg: &In) {
        let busy = self.user.is_some_and(|t| t.elapsed() < self.wait);
        match msg {
            In::Button { .. } | In::Key { .. } | In::Axis { .. } | In::Text { .. } | In::ImePreedit { .. } | In::ImeCommit { .. } | In::Touch { .. } | In::Pen(_) | In::Pinch { .. } | In::DropBegin { .. } => {}
            In::Motion { .. } | In::Rel { .. } if busy => {}
            _ => return,
        }
        self.user = Some(Instant::now());
    }
}

fn error(reply: &Sender<Answer>, text: impl Into<String>) {
    let _ = reply.send(Answer { json: json!({"error": text.into()}), picture: None });
}

/// The server asks something for an assistant.
pub fn ask(state: &mut State, text: &str, reply: Sender<Answer>) {
    let ask: Ask = match serde_json::from_str(text) {
        Ok(a) => a,
        Err(e) => return error(&reply, format!("not understood: {e}")),
    };
    let a = &mut state.assistant;
    a.wait = Duration::from_secs(ask.wait.into());
    let known = a.by.as_ref().is_some_and(|b| b.id == ask.by.id);
    if ask.own || known {
        if !known {
            works_here(state, ask.by.clone(), true);
        }
        return queue(state, ask, reply);
    }
    if let Some(other) = &a.by {
        let text = format!("Another assistant ({}) is using this session.", other.name);
        return error(&reply, text);
    }
    if a.not_now.as_ref().is_some_and(|(id, at)| *id == ask.by.id && at.elapsed() < NOT_NOW) {
        return error(&reply, "The user didn’t allow you to use this session. Use a session of your own, or ask them in the conversation.");
    }
    if let Some(q) = &mut a.question {
        if q.by.id == ask.by.id {
            q.then.push((ask, reply));
        } else {
            error(&reply, "The user is being asked about another assistant. Try again in a minute.");
        }
        return;
    }
    if state.desk.web.is_none() {
        return error(&reply, "The user has to allow this in WebDE, but doesn't have this session open. Ask them to open it, or use a session of your own.");
    }
    a.asked += 1;
    let (n, by) = (a.asked, ask.by.clone());
    a.question = Some(Question { n, by, then: vec![(ask, reply)] });
    tell_page(state);
    let _ = state.loop_handle.insert_source(Timer::from_duration(TO_ANSWER), move |_, _, state| {
        if let Some(q) = state.assistant.question.take_if(|q| q.n == n) {
            q.then.iter().for_each(|(_, reply)| error(reply, "The user hasn't answered whether you may use their session. Try again later."));
            tell_page(state);
        }
        TimeoutAction::Drop
    });
}

/// The user answered.
pub fn answered(state: &mut State, n: u32, allow: bool) {
    let Some(q) = state.assistant.question.take_if(|q| q.n == n) else { return };
    tracing::info!("assistant {:?} may {}use this session", q.by.name, if allow { "" } else { "not " });
    if !allow {
        state.assistant.not_now = Some((q.by.id, Instant::now()));
        q.then.iter().for_each(|(_, reply)| error(reply, "The user didn’t allow you to use this session."));
        return tell_page(state);
    }
    works_here(state, q.by, false);
    for (ask, reply) in q.then {
        queue(state, ask, reply);
    }
}

fn works_here(state: &mut State, by: By, own: bool) {
    let a = &mut state.assistant;
    a.by = Some(by);
    a.own = own;
    a.go = Go::On;
    a.log.clear();
    a.pointed = None;
    a.last = Some(Instant::now());
    tell_page(state);
    if own {
        return;
    }
    let _ = state.loop_handle.insert_source(Timer::from_duration(CHECK_MAY), |_, _, state| {
        let a = &mut state.assistant;
        if a.by.is_none() || a.own {
            return TimeoutAction::Drop;
        }
        if a.last.is_some_and(|t| t.elapsed() < MAY_FOR) {
            return TimeoutAction::ToDuration(CHECK_MAY);
        }
        tracing::info!("the assistant has done nothing for a while: it has to ask again");
        a.by = None;
        tell_page(state);
        TimeoutAction::Drop
    });
}

/// The user holds it up, or lets it go on.
pub fn go(state: &mut State, go: Go) {
    if state.assistant.by.is_none() {
        return;
    }
    state.assistant.go = go;
    if go != Go::On {
        // What it's in the middle of ends there, with nothing held down.
        let (held, kept): (VecDeque<Job>, _) = std::mem::take(&mut state.assistant.jobs).into_iter().partition(|j| go == Go::Stopped || !j.ask.what.only_looks());
        state.assistant.jobs = kept;
        for job in held {
            error(&job.reply, refusal(go));
            let_go(state, job.stage);
        }
    }
    tell_page(state);
}

fn refusal(go: Go) -> &'static str {
    match go {
        Go::Stopped => "The user stopped you in this session: you can't see or do anything in it until they let you go on. Don't try again by yourself; tell them where you were.",
        _ => "The user paused you: you can look at windows, but not do anything until they let you go on.",
    }
}

/// Let go of what a job still holds down.
fn let_go(state: &mut State, stage: Stage) {
    let Stage::Does(steps) = stage else { return };
    for s in steps {
        if let Step::Button(_, false) | Step::Key(_, false) = s {
            step(state, s, &mut String::new());
        }
    }
}

/// What the page shows of it.
pub fn tell_page(state: &State) {
    let a = &state.assistant;
    let mut m = json!({"t": "assistant", "on": a.by.is_some()});
    if let Some(by) = &a.by {
        m["name"] = by.name.as_str().into();
        m["own"] = a.own.into();
        m["go"] = json!(a.go);
        m["wait"] = a.wait.as_secs().into();
        m["log"] = json!(a.log);
        m["at"] = json!(a.pointed);
    }
    if let Some(q) = &a.question {
        m["asks"] = json!({"n": q.n, "name": q.by.name});
    }
    state.send_json(m);
}

fn say(state: &mut State, what: String) {
    let at = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64;
    let a = &mut state.assistant;
    a.log.push_back(json!({"at": at, "text": what}));
    if a.log.len() > LOG {
        a.log.pop_front();
    }
    tell_page(state);
}

// ---------------------------------------------------------------- windows

/// A window of its own: not a menu or tooltip that belongs to one.
fn is_window(state: &State, id: u32) -> bool {
    state.win(id).is_some_and(|w| w.mapped && !(floats(&w.kind) && state.belongs_to(id).is_some()))
}

fn floats(kind: &WinKind) -> bool {
    match kind {
        WinKind::Popup { .. } => true,
        WinKind::X11(x) => x.is_override_redirect(),
        _ => false,
    }
}

fn windows(state: &State) -> Vec<u32> {
    state.windows.iter().map(|w| w.id).filter(|id| is_window(state, *id)).collect()
}

fn title(state: &State, id: u32) -> (String, String) {
    match state.win(id).map(|w| &w.kind) {
        Some(WinKind::Toplevel(t)) => toplevel_title(t),
        Some(WinKind::X11(x)) => (x.title(), x.class()),
        Some(WinKind::Layer { namespace, .. }) => (String::new(), namespace.clone()),
        _ => Default::default(),
    }
}

/// A window's name in the list of what was done.
fn called(state: &State, id: u32) -> String {
    let (title, app) = title(state, id);
    format!("“{}”", if title.is_empty() { app } else { title })
}

fn describe(state: &State, id: u32) -> Json {
    let (title, app) = title(state, id);
    let mut m = json!({"id": id, "title": title, "app": app, "active": state.focused == Some(id)});
    if let Some(g) = geometry(state, id) {
        m["size"] = json!([g.size.w, g.size.h]);
    }
    if let Some(p) = state.belongs_to(id) {
        m["dialog_of"] = p.into();
    }
    if state.win(id).is_some_and(|w| w.is_fullscreen()) {
        m["fullscreen"] = true.into();
    }
    m
}

/// What of a window's surface is the window (without its shadow).
fn geometry(state: &State, id: u32) -> Option<Rectangle<i32, Logical>> {
    let wl = &state.win(id)?.wl;
    Some(window_geometry(wl, with_states(wl, surfaces::logical_size)?))
}

/// A window and the menus and tooltips open over it, bottom to top: which,
/// and where each is, from the window's corner.
fn parts(state: &State, id: u32) -> Vec<(u32, Rectangle<i32, Logical>)> {
    let Some(g) = geometry(state, id) else { return Vec::new() };
    let origin = state.abs_origin(id);
    let over = state.windows.iter().filter(|w| w.mapped && w.id != id && floats(&w.kind)).filter(|w| {
        let mut at = w.id;
        for _ in 0..MAX_DEPTH {
            let Some(next) = state.belongs_to(at).filter(|_| state.win(at).is_some_and(|w| floats(&w.kind))) else { break };
            at = next;
        }
        at == id
    });
    let place = |w: &crate::session::state::Win| {
        let at = match &w.kind {
            WinKind::X11(x) => x.geometry().loc,
            _ => state.abs_origin(w.id),
        };
        Some((w.id, Rectangle::new(at - origin, geometry(state, w.id)?.size)))
    };
    std::iter::once((id, Rectangle::from_size(g.size))).chain(over.filter_map(place)).collect()
}

/// The window or menu at a point of a window.
fn hit(state: &State, id: u32, (x, y): (f64, f64)) -> Option<(u32, Rectangle<i32, Logical>)> {
    parts(state, id).into_iter().rev().find(|(_, r)| r.to_f64().contains((x, y)))
}

/// Take the picture: what it shows, and the PNG (made on another thread, as
/// the answer is sent from there).
fn picture(state: &mut State, id: u32, area: Option<[f64; 4]>) -> Result<(Json, crate::picture::pixels::Image), String> {
    let parts = parts(state, id);
    let whole = parts.iter().map(|p| p.1).reduce(|a, b| a.merge(b)).ok_or("The window shows nothing (yet).")?;
    let seen = state.assistant.seen.get(&id).copied();
    let (rect, scale) = match area {
        None => (whole, (LONGEST / whole.size.w.max(whole.size.h).max(1) as f64).min(1.0)),
        Some([x, y, w, h]) => {
            let seen = seen.unwrap_or(Seen { corner: whole.loc, scale: 1.0 });
            let (x0, y0) = seen.point((x, y));
            let (x1, y1) = seen.point((x + w, y + h));
            let r = Rectangle::<f64, Logical>::new((x0, y0).into(), ((x1 - x0).max(1.0), (y1 - y0).max(1.0)).into()).to_i32_round();
            let r = r.intersection(whole).filter(|r| r.size.w > 0 && r.size.h > 0).ok_or("That area is outside the window.")?;
            (r, (LONGEST / r.size.w.max(r.size.h) as f64).min(CLOSEST))
        }
    };
    let placed: Vec<(WlSurface, Point<i32, Logical>)> = parts
        .iter()
        .filter_map(|(p, r)| Some((state.win(*p)?.wl.clone(), r.loc - rect.loc - geometry(state, *p)?.loc)))
        .collect();
    let img = still::still(&placed, rect.size, scale, state.gpu.as_mut()).ok_or("The window shows nothing (yet).")?;
    let mut m = json!({"window": id, "w": img.w, "h": img.h});
    if area.is_none() {
        state.assistant.seen.insert(id, Seen { corner: rect.loc, scale });
    } else {
        m["area"] = true.into();
    }
    Ok((m, img))
}

// --------------------------------------------------------------- the queue

fn queue(state: &mut State, ask: Ask, reply: Sender<Answer>) {
    let now = Instant::now();
    let a = &mut state.assistant;
    a.last = Some(now);
    if a.go == Go::Stopped || (a.go == Go::Paused && !ask.what.only_looks()) {
        return error(&reply, refusal(a.go));
    }
    let next = match &ask.what {
        What::Look { after, .. } if *after > 0.0 => now + Duration::from_secs_f64(after.min(MOST_WAIT)),
        _ => now,
    };
    let idle = a.jobs.is_empty();
    a.jobs.push_back(Job { ask, reply, stage: Stage::Waits, since: now, next, before: Vec::new(), left_out: String::new() });
    if idle {
        let _ = state.loop_handle.insert_source(Timer::immediate(), |_, _, state| {
            work(state);
            if state.assistant.jobs.is_empty() { TimeoutAction::Drop } else { TimeoutAction::ToDuration(TICK) }
        });
    }
}

fn work(state: &mut State) {
    while let Some(mut job) = state.assistant.jobs.pop_front() {
        match advance(state, &mut job) {
            Ok(false) => return state.assistant.jobs.push_front(job),
            Ok(true) => finish(state, job),
            Err(text) => error(&job.reply, text),
        }
    }
}

/// Do what can be done of a job now. True: it's done.
fn advance(state: &mut State, job: &mut Job) -> Result<bool, String> {
    let now = Instant::now();
    if now < job.next {
        return Ok(false);
    }
    match &mut job.stage {
        Stage::Waits => {
            let a = &state.assistant;
            let busy = a.user.is_some_and(|t| t.elapsed() < a.wait) || (a.user.is_some() && !state.pointer.buttons.is_empty());
            if busy && !job.ask.what.only_looks() {
                if now - job.since < USER_BUSY {
                    return Ok(false);
                }
                return Err("The user is working in this session themselves. Nothing was done; try again in a while.".into());
            }
            if let Some(id) = job.ask.what.window().filter(|id| !is_window(state, *id)) {
                return Err(format!("There's no window {id} (any more). List the windows to see what there is."));
            }
            job.before = windows(state);
            let steps = plan(state, &job.ask.what)?;
            job.since = now;
            job.stage = Stage::Does(steps);
            Ok(false)
        }
        Stage::Does(steps) => {
            while let Some(s) = steps.pop_front() {
                if let Step::Rest(ms) = s {
                    job.next = now + Duration::from_millis(ms);
                    return Ok(false);
                }
                step(state, s, &mut job.left_out);
            }
            job.since = now;
            job.stage = match job.ask.what {
                What::Launch { .. } => Stage::Appears,
                _ => Stage::Settles(now),
            };
            // (Listing the windows, or the clipboard, waits for nothing.)
            Ok(matches!(job.ask.what, What::Windows | What::Clipboard | What::SetClipboard { .. }))
        }
        Stage::Appears => {
            if opened(state, job).is_empty() {
                if now - job.since < APPEARS {
                    return Ok(false);
                }
                return Ok(true);
            }
            job.since = now;
            job.stage = Stage::Settles(now);
            Ok(false)
        }
        Stage::Settles(since) => {
            let took = now - *since;
            let ids = job.ask.what.window().into_iter().chain(opened(state, job));
            let all: Vec<u32> = ids.flat_map(|id| parts(state, id)).map(|p| p.0).collect();
            let drew = all.iter().filter_map(|id| state.win(*id)?.drew_at).max();
            let begun = job.ask.what.only_looks() || took >= BEGINS;
            Ok(took >= NEVER_STILL || (begun && drew.is_none_or(|t| now - t >= STILL)))
        }
    }
}

/// The windows that opened since it began.
fn opened(state: &State, job: &Job) -> Vec<u32> {
    windows(state).into_iter().filter(|id| !job.before.contains(id)).collect()
}

/// Bring a window to the front, for the keyboard.
fn to_front(state: &State, id: u32) -> VecDeque<Step> {
    if state.focused == Some(id) && !state.win(id).is_some_and(|w| w.hidden) {
        return VecDeque::new();
    }
    VecDeque::from([Step::Msg(In::Focus { id: Some(id) }), Step::Rest(TO_FRONT)])
}

/// The steps something takes.
fn plan(state: &mut State, what: &What) -> Result<VecDeque<Step>, String> {
    let point = |state: &State, id: u32, at: (f64, f64)| -> Result<(f64, f64), String> {
        let corner = Point::from((0, 0));
        let p = state.assistant.seen.get(&id).copied().unwrap_or(Seen { corner, scale: 1.0 }).point(at);
        hit(state, id, p).map(|_| p).ok_or_else(|| format!("The point {}, {} is outside window {id}. Points are pixels of its last whole picture.", at.0, at.1))
    };
    let mut steps = VecDeque::new();
    let done = match what {
        What::Windows | What::Clipboard => return Ok(steps),
        What::Look { .. } => return Ok(steps),
        What::Move { id, x, y } => {
            let p = point(state, *id, (*x, *y))?;
            steps.push_back(Step::To(*id, p));
            format!("Moved the pointer in {}", called(state, *id))
        }
        What::Click { id, x, y, button, times, keys } => {
            let p = point(state, *id, (*x, *y))?;
            let held = keys::parse(state, keys)?.into_iter().flatten().collect::<Vec<_>>();
            steps.extend(to_front(state, *id));
            steps.extend([Step::Dismiss(*id, p), Step::To(*id, p), Step::Rest(BETWEEN)]);
            steps.extend(held.iter().map(|k| Step::Key(*k, true)));
            for _ in 0..(*times).clamp(1, 3) {
                steps.extend([Step::Button(button.code(), true), Step::Rest(BETWEEN), Step::Button(button.code(), false), Step::Rest(BETWEEN)]);
            }
            steps.extend(held.iter().rev().map(|k| Step::Key(*k, false)));
            let how = match (times, button) {
                (2.., _) => "Double-clicked",
                (_, Button::Right) => "Right-clicked",
                (_, Button::Middle) => "Middle-clicked",
                _ => "Clicked",
            };
            format!("{how} in {}", called(state, *id))
        }
        What::Drag { id, from, to, onto, button } => {
            let a = point(state, *id, (*from).into())?;
            let target = onto.unwrap_or(*id);
            if !is_window(state, target) {
                return Err(format!("There's no window {target} (any more)."));
            }
            let b = point(state, target, (*to).into())?;
            steps.extend(to_front(state, *id));
            steps.extend([Step::To(*id, a), Step::Rest(BETWEEN), Step::Button(button.code(), true), Step::Rest(2 * BETWEEN)]);
            if target == *id {
                for i in 1..=DRAG_STEPS {
                    let f = i as f64 / DRAG_STEPS as f64;
                    steps.extend([Step::To(*id, (a.0 + (b.0 - a.0) * f, a.1 + (b.1 - a.1) * f)), Step::Rest(TICK.as_millis() as u64)]);
                }
            } else {
                // (A little way first, so that it becomes a drag.)
                for i in 1..=DRAG_STEPS {
                    steps.extend([Step::To(*id, (a.0 + 2.0 * i as f64, a.1)), Step::Rest(TICK.as_millis() as u64)]);
                }
                for back in [2.0, 1.0, 0.0] {
                    steps.extend([Step::To(target, ((b.0 - back).max(0.0), b.1)), Step::Rest(2 * BETWEEN)]);
                }
            }
            steps.extend([Step::Rest(2 * BETWEEN), Step::Button(button.code(), false)]);
            format!("Dragged in {}", called(state, *id))
        }
        What::Scroll { id, x, y, down, right } => {
            let p = point(state, *id, (*x, *y))?;
            steps.extend([Step::To(*id, p), Step::Rest(BETWEEN)]);
            for (n, dx, dy) in [(*down, 0.0, WHEEL_CLICK), (*right, WHEEL_CLICK, 0.0)] {
                let sign = n.signum() as f64;
                for _ in 0..n.abs().min(MOST_SCROLL) {
                    steps.extend([Step::Wheel(dx * sign, dy * sign), Step::Rest(TICK.as_millis() as u64)]);
                }
            }
            format!("Scrolled in {}", called(state, *id))
        }
        What::Type { id, text } => {
            if text.len() > MOST_TEXT {
                return Err(format!("That's too much text to type at once (at most {MOST_TEXT} bytes). Put it on the clipboard and paste it."));
            }
            steps.extend(to_front(state, *id));
            // Enter and Tab as keys: in an app's text field they do more
            // than put a character there.
            for part in text.replace("\r\n", "\n").split_inclusive(['\n', '\t']) {
                let plain = part.trim_end_matches(['\n', '\t']);
                if !plain.is_empty() {
                    steps.extend([Step::Text(plain.into()), Step::Rest(BETWEEN)]);
                }
                if plain.len() < part.len() {
                    let key = if part.ends_with('\n') { keys::ENTER } else { keys::TAB };
                    steps.extend([Step::Key(key, true), Step::Key(key, false), Step::Rest(BETWEEN)]);
                }
            }
            let short: String = text.chars().take(LOG_TEXT).collect();
            let more = if short.len() < text.len() { "…" } else { "" };
            format!("Typed “{short}{more}” in {}", called(state, *id))
        }
        What::Keys { id, keys, times } => {
            let presses = keys::parse(state, keys)?;
            if presses.is_empty() {
                return Err("No keys were given.".into());
            }
            steps.extend(to_front(state, *id));
            for _ in 0..(*times).clamp(1, MOST_TIMES) {
                for press in &presses {
                    steps.extend(press.iter().map(|k| Step::Key(*k, true)));
                    steps.extend(press.iter().rev().map(|k| Step::Key(*k, false)));
                    steps.push_back(Step::Rest(BETWEEN));
                }
            }
            format!("Pressed {keys} in {}", called(state, *id))
        }
        What::Focus { id } => {
            steps.extend(to_front(state, *id));
            format!("Brought {} to the front", called(state, *id))
        }
        What::Resize { id, w, h } => {
            steps.push_back(Step::Msg(configure(state, *id, (*w, *h).into(), How::Normal)));
            format!("Resized {}", called(state, *id))
        }
        What::Show { id, how } => {
            show(state, *id, *how);
            let how = match how {
                How::Normal => "back to its size",
                How::Maximized => "maximized",
                How::Fullscreen => "full screen",
            };
            format!("Made {} {how}", called(state, *id))
        }
        What::Close { id } => {
            steps.push_back(Step::Msg(In::Close { id: *id }));
            format!("Closed {}", called(state, *id))
        }
        What::Launch { cmd } => {
            steps.push_back(Step::Msg(In::Spawn { cmd: cmd.clone() }));
            format!("Started {cmd}")
        }
        What::SetClipboard { text } => {
            steps.push_back(Step::Msg(In::SetClipboard { text: text.clone(), html: None }));
            "Put text on the clipboard".into()
        }
    };
    say(state, done);
    Ok(steps)
}

fn step(state: &mut State, s: Step, left_out: &mut String) {
    // As the page that sees the window, which is the one heeded.
    let who = |state: &State, id: u32| state.who_sees(id);
    let at = state.pointer.win.map(|id| who(state, id)).unwrap_or_default();
    match s {
        Step::Rest(_) => {}
        Step::To(id, p) => {
            let held = state.assistant_holds();
            // (While a button is down, the pointer stays the window's it went
            // down in, wherever it goes.)
            let found = if held { hit(state, id, p).or_else(|| parts(state, id).first().copied()) } else { hit(state, id, p) };
            let Some((over, r)) = found else { return };
            let Some(g) = geometry(state, over) else { return };
            let (x, y) = (p.0 - (r.loc.x - g.loc.x) as f64, p.1 - (r.loc.y - g.loc.y) as f64);
            state.assistant.pointed = Some(json!({"id": over, "x": x, "y": y}));
            tell_page(state);
            handle_msg(state, who(state, over), In::Motion { id: over, x, y, dx: 0.0, dy: 0.0 });
        }
        Step::Button(button, pressed) => handle_msg(state, at, In::Button { button, pressed }),
        Step::Wheel(dx, dy) => handle_msg(state, at, In::Axis { dx, dy, discrete: true }),
        Step::Key(code, pressed) => handle_msg(state, state.who_uses(), In::Key { code, pressed }),
        Step::Text(text) => left_out.push_str(&state.type_text(text)),
        Step::Dismiss(id, p) => {
            if hit(state, id, p).is_some_and(|(over, _)| state.win(over).is_some_and(|w| !floats(&w.kind))) {
                handle_msg(state, who(state, id), In::DismissPopups);
            }
        }
        Step::Msg(In::Focus { id: Some(id) }) => {
            let who = who(state, id);
            state.use_viewer(who);
            handle_msg(state, who, In::Focus { id: Some(id) });
            state.send_about(id, json!({"t": "activate", "id": id}));
        }
        Step::Msg(msg) => {
            let who = match &msg {
                In::Configure { id, .. } | In::Close { id } => who(state, *id),
                _ => state.who_uses(),
            };
            handle_msg(state, who, msg);
        }
    }
}

impl State {
    /// Whether a button is down.
    fn assistant_holds(&self) -> bool {
        !self.pointer.buttons.is_empty()
    }
}

/// Answer a job that's done.
fn finish(state: &mut State, job: Job) {
    let Job { ask, reply, before, left_out, stage, .. } = job;
    let now = windows(state);
    state.assistant.seen.retain(|id, _| now.contains(id));
    state.assistant.sizes.retain(|id, _| now.contains(id));
    let new: Vec<u32> = now.iter().copied().filter(|id| !before.contains(id)).collect();
    match ask.what {
        What::Windows => say(state, "Looked at which windows are open".into()),
        What::Look { id, .. } => {
            let what = format!("Looked at {}", called(state, id));
            say(state, what);
        }
        _ => {}
    }
    let mut m = json!({"ok": true});
    // What the user sees it did, for its conversation too (server/chat/).
    if let Some(last) = state.assistant.log.back() {
        m["did"] = last["text"].clone();
    }
    if let Some(id) = new.last().copied().or(ask.what.window()) {
        m["app"] = describe(state, id)["app"].clone();
    }
    match &ask.what {
        What::Windows => m["windows"] = now.iter().map(|id| describe(state, *id)).collect(),
        What::Clipboard => return clipboard(state, reply),
        _ => {
            m["opened"] = new.iter().map(|id| describe(state, *id)).collect();
            m["closed"] = before.iter().filter(|id| !now.contains(id)).copied().collect();
        }
    }
    if matches!(stage, Stage::Appears) {
        m["nothing_opened"] = true.into();
    }
    if !left_out.is_empty() {
        m["left_out"] = left_out.into();
    }
    // What opened is what matters now; else the window it was about.
    let area = match &ask.what {
        What::Look { area, .. } => *area,
        _ => None,
    };
    let looks = ask.look || matches!(ask.what, What::Look { .. });
    let about = ask.what.window().filter(|id| is_window(state, *id));
    let Some(id) = new.last().copied().filter(|_| !matches!(ask.what, What::Look { .. })).or(about).filter(|_| looks) else {
        let _ = reply.send(Answer { json: m, picture: None });
        return;
    };
    match picture(state, id, area) {
        Err(text) if matches!(ask.what, What::Look { .. }) => error(&reply, text),
        // (What was asked for is done all the same.)
        Err(text) => {
            m["no_picture"] = text.into();
            let _ = reply.send(Answer { json: m, picture: None });
        }
        Ok((shows, img)) => {
            m["picture"] = shows;
            // Off the main loop: a big one takes a while.
            std::thread::spawn(move || {
                // (A photo or a video: exact pixels don't matter there.)
                let encoded = encoder::png(&img).and_then(|png| if png.len() > BIGGEST_PNG { encoder::jpeg(&img, JPEG_QUALITY) } else { Ok(png) });
                let answer = match encoded {
                    Ok(png) => Answer { json: m, picture: Some(png) },
                    Err(e) => Answer { json: json!({"error": e}), picture: None },
                };
                let _ = reply.send(answer);
            });
        }
    }
}

fn clipboard(state: &mut State, reply: Sender<Answer>) {
    const DID: &str = "Read the clipboard";
    say(state, DID.into());
    let Some(pipe) = state.clipboard_text() else {
        let _ = reply.send(Answer { json: json!({"ok": true, "did": DID, "text": null}), picture: None });
        return;
    };
    // (Its app may never write it: then this thread waits for it, not us.)
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || tx.send(crate::wayland::clipboard::read_all(pipe)));
    std::thread::spawn(move || {
        let Ok(data) = rx.recv_timeout(CLIPBOARD_IN) else {
            return error(&reply, "The app that has the clipboard didn't hand it over.");
        };
        let data = data.unwrap_or_default();
        let text = String::from_utf8_lossy(&data[..data.len().min(MOST_CLIPBOARD)]);
        let _ = reply.send(Answer { json: json!({"ok": true, "did": DID, "text": text, "cut": data.len() > MOST_CLIPBOARD}), picture: None });
    });
}

// ------------------------------------------------------- without a page

/// Whether windows are this module's to look after: an assistant works here
/// and no page is open.
fn looks_after(state: &State) -> bool {
    state.assistant.by.is_some() && state.desk.web.is_none()
}

fn configure(state: &State, id: u32, size: Size<i32, Logical>, how: How) -> In {
    let screen = state.desktop_bounds();
    let full = state.output.current_mode().map_or(screen, |m| m.size.to_f64().to_logical(state.desk.output_scale()).to_i32_round());
    let size = match how {
        How::Normal => (size.w.clamp(1, full.w), size.h.clamp(1, full.h)).into(),
        How::Maximized => screen,
        How::Fullscreen => full,
    };
    In::Configure { id, w: size.w, h: size.h, maximized: how == How::Maximized, fullscreen: how == How::Fullscreen, tiled: 0 }
}

/// Maximize a window, make it full screen, or put it back.
fn show(state: &mut State, id: u32, how: How) {
    if !looks_after(state) {
        // The page's to do, as if the app asked.
        let (full, max) = (how == How::Fullscreen, how == How::Maximized);
        let is_full = state.win(id).is_some_and(|w| w.is_fullscreen());
        if full || is_full {
            state.send_to(id, json!({"t": "fullscreen_request", "id": id, "on": full}));
        }
        if !full {
            state.send_to(id, json!({"t": "maximize_request", "id": id, "on": max}));
        }
        return;
    }
    let now = geometry(state, id).map(|g| g.size);
    let size = match how {
        How::Normal => state.assistant.sizes.remove(&id).or(now),
        _ => {
            if let Some(now) = now {
                state.assistant.sizes.entry(id).or_insert(now);
            }
            now
        }
    };
    // (For the page that comes later.)
    if let Some(w) = state.win_mut(id) {
        w.want_fullscreen = how == How::Fullscreen;
        w.want_maximized = how == How::Maximized;
    }
    let msg = configure(state, id, size.unwrap_or_default(), how);
    let who = state.who_sees(id);
    handle_msg(state, who, msg);
}

/// A window opened: without a page it gets its size, and the keyboard.
pub fn window_opened(state: &mut State, id: u32) {
    if !looks_after(state) || !is_window(state, id) || state.win(id).is_none_or(|w| matches!(w.kind, WinKind::Layer { .. })) {
        return;
    }
    let (full, max) = state.win(id).map_or((false, false), |w| (w.want_fullscreen, w.want_maximized));
    let room = state.desktop_bounds();
    if full {
        show(state, id, How::Fullscreen);
    } else if max {
        show(state, id, How::Maximized);
    } else if let Some(size) = geometry(state, id).map(|g| g.size).filter(|s| s.w > room.w || s.h > room.h) {
        let msg = configure(state, id, (size.w.min(room.w), size.h.min(room.h)).into(), How::Normal);
        let who = state.who_sees(id);
        handle_msg(state, who, msg);
    }
    crate::session::browser::set_focus(state, Some(id));
    state.desk.focused = Some(id);
}

/// An app asks for a state of its window (`maximize_request`, …), which the
/// page decides about, if there is one.
pub fn window_asks(state: &mut State, id: u32, what: &str, on: bool) {
    if !looks_after(state) {
        return;
    }
    let how = match (what, on) {
        ("fullscreen_request", true) => How::Fullscreen,
        ("maximize_request", true) => How::Maximized,
        ("fullscreen_request" | "maximize_request", false) => How::Normal,
        _ => return,
    };
    show(state, id, how);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requests_as_the_server_sends_them() {
        let ask = |v: Json| serde_json::from_value::<Ask>(v);
        let click = ask(json!({"by": {"id": "a", "name": "A"}, "t": "click", "id": 3, "x": 1, "y": 2.5, "look": true})).unwrap();
        assert!(click.look && !click.own && !click.what.only_looks());
        assert_eq!(click.what.window(), Some(3));
        assert!(ask(json!({"by": {"id": "a", "name": "A"}, "t": "windows", "own": true, "wait": 5})).unwrap().what.only_looks());
        assert!(ask(json!({"by": {"id": "a", "name": "A"}, "t": "fly"})).is_err());
        assert!(ask(json!({"t": "windows"})).is_err(), "for nobody");
    }

    #[test]
    fn points_go_back_to_the_window() {
        // A menu reaches out to the left, and it's shown at half the size.
        let seen = Seen { corner: (-20, 0).into(), scale: 0.5 };
        assert_eq!(seen.point((10.0, 50.0)), (0.0, 100.0));
    }
}
