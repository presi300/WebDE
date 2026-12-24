//! A device shared with this session: the microphone, speakers and camera of
//! a laptop, say, for a meeting on the desktop. Its page connects like any
//! other, but has no desktop and no windows: it plays the session's sound,
//! sends its microphone's and its camera's pictures, or some of these. The
//! server says which device may (server/sharing.rs).
//!
//! If its connection is lost, the sound plays on the desktop's page again
//! and the microphone and camera are off, at once; the desktop's page says so. The
//! device is waited for for a while, and goes on if it returns.

use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::{Value as Json, json};
use smithay::reexports::calloop::timer::{TimeoutAction, Timer};
use tungstenite::Message;

use crate::server::sharing::RETURN_WITHIN;
use crate::session::{browser, camera};
use crate::session::state::State;

/// How often the device is asked whether it's there. (Its own timers can't
/// do it: browsers slow them down in a tab nobody looks at.)
const PING_EVERY: Duration = Duration::from_secs(1);
/// Nothing from it for this long: its connection is lost. Shorter would
/// take a hold-up on Wi-Fi for it; longer, and people talk into nothing.
const LOST_AFTER: Duration = Duration::from_secs(5);

pub struct Shared {
    /// Its login's id (server/sharing.rs).
    id: String,
    name: String,
    /// Its page; none while the connection is lost.
    page: Option<(u64, mpsc::Sender<Message>)>,
    microphone: bool,
    speakers: bool,
    camera: bool,
    opus: bool,
    quality: crate::config::Sound,
    heard: Instant,
    left: Option<Instant>,
    /// When it was first used: which one a timer is for.
    since: Instant,
}

/// What its page says.
#[derive(Deserialize)]
#[serde(tag = "t", rename_all = "snake_case")]
enum In {
    /// What is used of it, and how it wants the sound.
    Device {
        name: String,
        microphone: bool,
        speakers: bool,
        #[serde(default)]
        camera: bool,
        #[serde(default)]
        opus: bool,
        #[serde(default)]
        sound: crate::config::Sound,
    },
    Pong,
    /// It isn't used any more (stopped there, or on the desktop).
    Bye,
}

impl Shared {
    pub fn is(&self, conn: u64) -> bool {
        self.page.as_ref().is_some_and(|(c, _)| *c == conn)
    }

    pub fn send(&self, msg: Message) {
        if let Some((_, tx)) = &self.page {
            let _ = tx.send(msg);
        }
    }

    /// Its microphone is the session's now.
    pub fn speaks(&self) -> bool {
        self.microphone && self.page.is_some()
    }

    /// It plays the session's sound now.
    pub fn plays(&self) -> bool {
        self.speakers && self.page.is_some()
    }

    /// Its connection, if its camera is the session's now.
    pub fn films(&self) -> Option<u64> {
        self.page.as_ref().filter(|_| self.camera).map(|(c, _)| *c)
    }

    /// Opus's bitrate for it (kbit/s), or None for PCM.
    pub fn opus_kbps(&self) -> Option<u32> {
        if self.opus { self.quality.opus_kbps() } else { None }
    }

    pub fn play(&self, msg: Vec<u8>) {
        self.send(Message::Binary(msg.into()));
    }

    /// For the desktop's page.
    pub fn describe(&self, state: &str) -> Json {
        json!({"t": "shared", "state": state, "id": self.id, "name": self.name, "microphone": self.microphone, "speakers": self.speakers, "camera": self.camera})
    }

    pub fn state_now(&self) -> Json {
        self.describe(if self.page.is_some() { "on" } else { "lost" })
    }
}

/// The device's page connected (again).
pub fn connected(state: &mut State, conn: u64, tx: mpsc::Sender<Message>, id: String) {
    match state.shared.as_mut().filter(|s| s.id == id) {
        Some(s) => {
            s.page = Some((conn, tx));
            s.heard = Instant::now();
            s.left = None;
        }
        // (Another's page hears from the server that it isn't used.)
        None => {
            let since = Instant::now();
            state.shared = Some(Shared {
                id,
                name: String::new(),
                page: Some((conn, tx)),
                microphone: false,
                speakers: false,
                camera: false,
                opus: false,
                quality: Default::default(),
                heard: Instant::now(),
                left: None,
                since,
            });
            let _ = state.loop_handle.insert_source(Timer::from_duration(PING_EVERY), move |_, _, state| tick(state, since));
        }
    }
    // Until it says what it's for (`device`), nothing is used of it.
    if let Some(s) = &mut state.shared {
        (s.microphone, s.speakers, s.camera) = (false, false, false);
    }
    apply(state);
}

/// Runs while that device is the one used.
fn tick(state: &mut State, since: Instant) -> TimeoutAction {
    let Some(s) = state.shared.as_ref().filter(|s| s.since == since) else { return TimeoutAction::Drop };
    if s.left.is_some_and(|t| t.elapsed() > RETURN_WITHIN) {
        gone(state);
        return TimeoutAction::Drop;
    }
    if s.page.is_some() && s.heard.elapsed() > LOST_AFTER {
        lost(state);
    } else {
        s.send(crate::web::text(json!({"t": "ping"}).to_string()));
    }
    TimeoutAction::ToDuration(PING_EVERY)
}

/// A message from the device's page. False if `conn` isn't it.
pub fn text(state: &mut State, conn: u64, text: &str) -> bool {
    let Some(s) = state.shared.as_mut().filter(|s| s.is(conn)) else { return false };
    s.heard = Instant::now();
    match serde_json::from_str::<In>(text) {
        Ok(In::Device { name, microphone, speakers, camera, opus, sound }) => {
            tracing::info!("shared device {name:?}: microphone {microphone}, speakers {speakers}, camera {camera}");
            (s.name, s.microphone, s.speakers, s.camera, s.opus, s.quality) = (name, microphone, speakers, camera, opus, sound);
            if microphone {
                s.send(crate::web::text(json!({"t": "microphone", "opus": crate::sound::opus::can_decode()}).to_string()));
            }
            let told = s.state_now();
            apply(state);
            state.send_json(told);
        }
        Ok(In::Pong) => {}
        Ok(In::Bye) => gone(state),
        Err(e) => tracing::warn!("bad message from a shared device {text:?}: {e}"),
    }
    true
}

/// Sound from the device's microphone, or a picture from its camera. False if `conn` isn't it.
pub fn binary(state: &mut State, conn: u64, data: &[u8]) -> bool {
    let Some(s) = state.shared.as_mut().filter(|s| s.is(conn)) else { return false };
    s.heard = Instant::now();
    if data.first() == Some(&5) {
        camera::picture(state, conn, data);
    } else if s.microphone && matches!(data.first(), Some(2 | 7))
        && let Some(a) = state.audio.as_mut() {
        a.mic_message(data);
    }
    true
}

/// A connection closed. False if it isn't the device's.
pub fn closed(state: &mut State, conn: u64) -> bool {
    if !state.shared.as_ref().is_some_and(|s| s.is(conn)) {
        return false;
    }
    lost(state);
    true
}

fn lost(state: &mut State) {
    let Some(s) = &mut state.shared else { return };
    // It closes with its sender.
    s.page = None;
    s.left = Some(Instant::now());
    // What it was used for stays in it, for the page to say.
    let told = s.state_now();
    tracing::info!("the connection to shared device {:?} is lost", s.name);
    stop_mic(state);
    apply(state);
    state.send_json(told);
}

fn gone(state: &mut State) {
    let Some(s) = state.shared.take() else { return };
    tracing::info!("shared device {:?} isn't used any more", s.name);
    if s.speaks() {
        stop_mic(state);
    }
    apply(state);
    state.send_json(s.describe("off"));
}

fn stop_mic(state: &mut State) {
    if let Some(a) = state.audio.as_mut() {
        a.mic_stop();
    }
}

/// Send the sound where it plays now, and take the camera that's used.
fn apply(state: &mut State) {
    browser::route_sound(state);
    camera::update(state);
}
