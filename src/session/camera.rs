//! The session's camera: what apps see as one, whichever browser's it is.
//! The desktop's page or a shared device (shared.rs) sends the pictures, and
//! only while an app uses it; with neither, apps see black.
//!
//! It's always there for apps, like the session's microphone: a meeting
//! finds it without starting again, and goes on when another is chosen.

use std::time::Duration;

use serde_json::json;
use smithay::reexports::calloop::channel;
use smithay::reexports::calloop::timer::{TimeoutAction, Timer};

use crate::feed::{Event, Feed};
use crate::session::state::State;

/// What apps get. Meetings send no more than this, and cameras that have
/// more scale down well.
const SIZE: (u32, u32) = (1280, 720);
const FPS: u32 = 30;
/// PipeWire isn't there (it's restarting, or not running): tried again this
/// often.
const RETRY: Duration = Duration::from_secs(5);

#[derive(Default)]
pub struct Camera {
    /// None without PipeWire.
    feed: Option<Feed>,
    /// Apps can find it.
    ready: bool,
    /// Whether an app uses it.
    used: bool,
    /// The desktop's page offers its camera, by its connection.
    here: Option<u64>,
    /// The connection whose camera it is now.
    from: Option<u64>,
}

/// Set it up, and again whenever PipeWire comes back.
pub fn start(state: &mut State) {
    let (tx, rx) = channel::channel::<Event>();
    let tx = std::sync::Mutex::new(tx);
    let name = format!("webde_{}_camera", state.socket_name.replace(|c: char| !c.is_ascii_alphanumeric(), "_"));
    let events = move |e| {
        let _ = tx.lock().unwrap().send(e);
    };
    match Feed::camera(&name, "WebDE camera", SIZE, FPS, events) {
        Ok(feed) => {
            let listening = state.loop_handle.insert_source(rx, |ev, _, state| {
                if let channel::Event::Msg(e) = ev {
                    heard(state, e);
                }
            });
            if let Err(e) = listening {
                tracing::warn!("camera: can't hear from its feed: {e}");
                return;
            }
            state.camera.feed = Some(feed);
        }
        Err(e) => {
            tracing::debug!("no camera for apps (is PipeWire running?): {e}");
            let _ = state.loop_handle.insert_source(Timer::from_duration(RETRY), |_, _, state| {
                start(state);
                TimeoutAction::Drop
            });
        }
    }
}

fn heard(state: &mut State, e: Event) {
    match e {
        Event::Ready(_) => {
            state.camera.ready = true;
            tell_page(state);
        }
        Event::Used(on) => {
            tracing::info!("an app {} the camera", if on { "uses" } else { "stopped using" });
            state.camera.used = on;
            // Black until pictures come, if any do: not nothing, which an app
            // would wait for, nor the last app's final picture.
            if let Some(f) = &state.camera.feed {
                f.clear();
            }
            ask(state, state.camera.from, on);
            tell_page(state);
        }
        // (Asking again gets a key picture.)
        Event::Lost => ask(state, state.camera.from, true),
        Event::Gone => {
            tracing::warn!("PipeWire ended, and the camera with it");
            ask(state, state.camera.from, false);
            state.camera.feed = None;
            (state.camera.ready, state.camera.used) = (false, false);
            tell_page(state);
            start(state);
        }
    }
}

/// Tell a page to send pictures, beginning with a key picture, or to stop.
fn ask(state: &State, conn: Option<u64>, on: bool) {
    let msg = json!({"t": "camera", "on": on});
    match conn {
        Some(c) if state.desk.web.as_ref().is_some_and(|(d, _)| *d == c) => state.send_json(msg),
        Some(c) => {
            if let Some(s) = state.shared.as_ref().filter(|s| s.is(c)) {
                s.send(crate::web::text(msg.to_string()));
            }
        }
        None => {}
    }
}

/// For the desktop's page: whether there's a camera for apps, and an app
/// uses it.
pub fn tell_page(state: &State) {
    state.send_json(json!({"t": "camera_state", "available": state.camera.ready, "used": state.camera.used}));
}

/// The desktop's page offers its camera, or stops.
pub fn offer(state: &mut State, conn: Option<u64>) {
    state.camera.here = conn;
    update(state);
}

/// Whose camera it is may have changed: a shared device's, if one is used,
/// or the page's.
pub fn update(state: &mut State) {
    let from = state.shared.as_ref().and_then(|s| s.films()).or(state.camera.here);
    let before = std::mem::replace(&mut state.camera.from, from);
    if before == from {
        return;
    }
    ask(state, before, false);
    if let Some(f) = &state.camera.feed {
        f.clear();
    }
    if state.camera.used {
        ask(state, from, true);
    }
}

/// A picture from a page: `u8 kind=5 | u8 flags | u8 codec | data`.
pub fn picture(state: &State, conn: u64, data: &[u8]) {
    if state.camera.used && state.camera.from == Some(conn)
        && let Some(f) = &state.camera.feed {
        f.picture(&data[1..]);
    }
}
