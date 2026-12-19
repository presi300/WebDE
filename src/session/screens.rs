//! Screens the page shares with the session's apps (the ScreenCast portal,
//! src/services/portal_screen.rs): what the browser captures, each a feed of
//! its own, which ends when the app or the user stops it.
//!
//! The page has the capture and the session the app, and either may lose its
//! connection. So the page is told the whole list on every change and when it
//! attaches: it ends what isn't in there, and gives back what it doesn't have
//! (it was reloaded, or is another browser).

use std::collections::BTreeMap;
use std::time::{Duration, Instant};

use serde_json::{Value as Json, json};
use smithay::reexports::calloop::channel;
use smithay::reexports::calloop::timer::{TimeoutAction, Timer};

use crate::feed::{Event, Feed};
use crate::services::portal;
use crate::session::state::State;

/// The biggest side and area taken: 1920×1080, also upright. Meetings send
/// no more, and the page scales to it.
const MAX_SIDE: u32 = 1920;
const MAX_AREA: u32 = 1920 * 1080;
const MIN_SIDE: u32 = 16;
const FPS: u32 = 30;
/// An app that closes it this soon was only choosing, and may come back for
/// this long.
const SOON: Duration = Duration::from_secs(10);
const KEEP: Duration = Duration::from_secs(15);

pub struct Screen {
    feed: Feed,
    size: (u32, u32),
    /// A whole screen, not a window or tab.
    screen: bool,
    /// The app has it: pictures are wanted.
    used: bool,
    /// PipeWire's id for it, and when the app got it.
    given: Option<(u32, Instant)>,
    kept: Kept,
}

/// Electron asks for a screen twice: to let the user choose, and (after
/// closing that one) to capture what they chose. So one that's closed soon
/// waits a little for its app, without sending pictures.
#[derive(Clone, Copy, PartialEq)]
enum Kept {
    No,
    Since(Instant),
    /// The app came back, and that's once enough.
    Was,
}

pub type Screens = BTreeMap<u32, Screen>;

impl Screen {
    /// What the portal tells the app.
    fn reply(&self) -> Json {
        self.given.map_or(Json::Null, |(node, _)| json!({"node": node, "w": self.size.0, "h": self.size.1, "screen": self.screen}))
    }
}

fn size_ok((w, h): (u32, u32)) -> bool {
    w % 2 == 0 && h % 2 == 0 && w.min(h) >= MIN_SIDE && w.max(h) <= MAX_SIDE && w * h <= MAX_AREA
}

fn answer(state: &State, id: u32, reply: Json) {
    if let Some(p) = &state.portal {
        p.send(portal::Cmd::ScreenDone { id, reply });
    }
}

/// The page's answer to an app that wants the screen: what it captures now,
/// in this size; none: the user doesn't want to.
pub fn shared(state: &mut State, id: u32, size: Option<(u32, u32)>, screen: bool) {
    let Some(size) = size.filter(|s| size_ok(*s) && !state.screens.contains_key(&id)) else {
        answer(state, id, Json::Null);
        return;
    };
    let (tx, rx) = channel::channel::<Event>();
    let tx = std::sync::Mutex::new(tx);
    let name = format!("webde_{}_screen_{id}", state.socket_name.replace(|c: char| !c.is_ascii_alphanumeric(), "_"));
    let events = move |e| {
        let _ = tx.lock().unwrap().send(e);
    };
    let failed = match Feed::screen(&name, "WebDE screen", size, FPS, events) {
        Ok(feed) => {
            state.screens.insert(id, Screen { feed, size, screen, used: false, given: None, kept: Kept::No });
            let listening = state.loop_handle.insert_source(rx, move |ev, _, state| {
                if let channel::Event::Msg(e) = ev {
                    heard(state, id, e);
                }
            });
            listening.err().map(|e| e.to_string())
        }
        Err(e) => Some(e),
    };
    if let Some(e) = failed {
        tracing::warn!("sharing the screen: {e}");
        state.send_json(json!({"t": "error", "msg": "The screen can’t be shared: PipeWire isn’t running on the server."}));
        state.screens.remove(&id);
        answer(state, id, Json::Null);
    }
    tell_page(state);
}

fn heard(state: &mut State, id: u32, e: Event) {
    let Some(s) = state.screens.get_mut(&id) else { return };
    match e {
        Event::Ready(node) => {
            s.given = Some((node, Instant::now()));
            let reply = s.reply();
            answer(state, id, reply);
        }
        Event::Used(on) => {
            s.used = on;
            tell_page(state);
        }
        Event::Lost => state.send_json(json!({"t": "screen_key", "id": id})),
        Event::Gone => stop(state, id),
    }
}

/// For the desktop's page: what's shared, and whose pictures are wanted.
pub fn tell_page(state: &State) {
    let list: Vec<Json> = state.screens.iter().map(|(id, s)| json!({"id": id, "on": s.used})).collect();
    state.send_json(json!({"t": "screens", "list": list}));
}

/// The user stopped it, or the page doesn't have it any more.
pub fn stop(state: &mut State, id: u32) {
    if state.screens.remove(&id).is_some() {
        if let Some(p) = &state.portal {
            p.send(portal::Cmd::ScreenStopped { id });
        }
        tell_page(state);
    }
}

/// The app stopped it.
pub fn ended(state: &mut State, id: u32) {
    if state.screens.remove(&id).is_some() {
        tell_page(state);
    }
}

/// The app closed it, but may come back.
pub fn left(state: &mut State, id: u32) {
    let Some(s) = state.screens.get_mut(&id) else { return };
    if s.kept != Kept::No || !s.given.is_some_and(|(_, at)| at.elapsed() < SOON) {
        return ended(state, id);
    }
    let kept = Kept::Since(Instant::now());
    s.kept = kept;
    let timer = state.loop_handle.insert_source(Timer::from_duration(KEEP), move |_, _, state| {
        if state.screens.get(&id).is_some_and(|s| s.kept == kept) {
            ended(state, id);
        }
        TimeoutAction::Drop
    });
    if timer.is_err() {
        ended(state, id);
    }
}

/// It's back: what it gets, if that's still there.
pub fn again(state: &mut State, id: u32) -> Json {
    match state.screens.get_mut(&id) {
        Some(s) if matches!(s.kept, Kept::Since(_)) => {
            s.kept = Kept::Was;
            s.reply()
        }
        _ => Json::Null,
    }
}

/// A picture: `u8 kind=6 | u32 id | u8 flags | u8 codec | data`.
pub fn picture(state: &State, data: &[u8]) {
    let Some((id, rest)) = data[1..].split_first_chunk::<4>() else { return };
    if let Some(s) = state.screens.get(&u32::from_le_bytes(*id)).filter(|s| s.used) {
        s.feed.picture(rest);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sizes() {
        assert!(size_ok((1920, 1080)) && size_ok((1080, 1920)) && size_ok((640, 400)));
        assert!(!size_ok((1921, 1080)) && !size_ok((1920, 1200)) && !size_ok((0, 0)) && !size_ok((641, 400)));
    }
}
