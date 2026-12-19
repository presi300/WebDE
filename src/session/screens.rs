//! Screens the page shares with the session's apps (the ScreenCast portal,
//! src/services/portal_screen.rs): what the browser captures, each a feed of
//! its own, which ends when the app or the user stops it.
//!
//! The page has the capture and the session the app, and either may lose its
//! connection. So the page is told the whole list on every change and when it
//! attaches: it ends what isn't in there, and gives back what it doesn't have
//! (it was reloaded, or is another browser).

use std::collections::BTreeMap;

use serde_json::{Value as Json, json};
use smithay::reexports::calloop::channel;

use crate::feed::{Event, Feed};
use crate::services::portal;
use crate::session::state::State;

/// The biggest side and area taken: 1920×1080, also upright. Meetings send
/// no more, and the page scales to it.
const MAX_SIDE: u32 = 1920;
const MAX_AREA: u32 = 1920 * 1080;
const MIN_SIDE: u32 = 16;
const FPS: u32 = 30;

pub struct Screen {
    feed: Feed,
    size: (u32, u32),
    /// A whole screen, not a window or tab.
    screen: bool,
    /// The app has it: pictures are wanted.
    used: bool,
}

pub type Screens = BTreeMap<u32, Screen>;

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
            state.screens.insert(id, Screen { feed, size, screen, used: false });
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
            let reply = json!({"node": node, "w": s.size.0, "h": s.size.1, "screen": s.screen});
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
