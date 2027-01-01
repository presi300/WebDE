//! Bringing a session's helpers back after they die (Xwayland, the D-Bus
//! bus, the sound devices), without restarting one that keeps dying.

use std::collections::VecDeque;
use std::time::{Duration, Instant};

use serde_json::json;
use smithay::reexports::calloop::LoopHandle;
use smithay::reexports::calloop::timer::{TimeoutAction, Timer};

use crate::session::state::State;

/// A helper is restarted at most MAX_RESTARTS times within RESTART_WINDOW;
/// after that it's left stopped (something is wrong that a restart won't
/// fix) until the session restarts.
const MAX_RESTARTS: usize = 3;
const RESTART_WINDOW: Duration = Duration::from_secs(60);
/// How long to wait before restarting (lets what killed it settle, e.g. a
/// sound server coming back up).
pub const RESTART_DELAY: Duration = Duration::from_secs(1);
/// How often helpers without an exit notification of their own are checked
/// (the bus).
const WATCH_EVERY: Duration = Duration::from_secs(2);

/// The recent restarts of one helper.
#[derive(Default)]
pub struct Restarts {
    times: VecDeque<Instant>,
}

impl Restarts {
    /// Whether it may be restarted now (counted as a restart if so).
    pub fn allow(&mut self) -> bool {
        self.allow_at(Instant::now())
    }

    fn allow_at(&mut self, now: Instant) -> bool {
        while self.times.front().is_some_and(|t| now.duration_since(*t) > RESTART_WINDOW) {
            self.times.pop_front();
        }
        if self.times.len() >= MAX_RESTARTS {
            return false;
        }
        self.times.push_back(now);
        true
    }
}

/// Check on the helpers every WATCH_EVERY. (Xwayland reports its own end:
/// see xwayland.rs.)
pub fn watch(handle: &LoopHandle<'static, State>) -> Result<(), Box<dyn std::error::Error>> {
    handle.insert_source(Timer::from_duration(WATCH_EVERY), |_, _, state| {
        if state.bus.as_mut().is_some_and(|b| b.exited()) {
            bus_died(state);
        }
        TimeoutAction::ToDuration(WATCH_EVERY)
    })?;
    Ok(())
}

/// The session's bus is gone, and with it every app's tray icon and media
/// player, and the portal: start it all again.
fn bus_died(state: &mut State) {
    state.bus = None;
    state.portal = None;
    // (Those who asked it to keep the screen on are gone from it, too.)
    state.set_portal_inhibit(false);
    state.media = None;
    state.tray = None;
    state.send_json(json!({"t": "tray", "items": []}));
    state.send_json(json!({"t": "media", "players": []}));
    if !state.bus_restarts.allow() {
        tracing::error!("the session's D-Bus bus keeps stopping; not restarting it");
        state.error_to_page("This session’s message bus (D-Bus) keeps stopping. Tray icons, notifications and file dialogs don’t work until you start a new session.".into());
        return;
    }
    tracing::warn!("the session's D-Bus bus stopped; restarting it");
    state.error_to_page("This session’s message bus (D-Bus) stopped and was restarted. Restart an app if its tray icon or media controls are missing.".into());
    let _ = state.loop_handle.insert_source(Timer::from_duration(RESTART_DELAY), |_, _, state| {
        crate::session::start_bus(state);
        TimeoutAction::Drop
    });
}

/// The session's sound devices went away (the sound server restarted, or
/// they were removed): set them up again, trying for a while as the sound
/// server may still be starting.
pub fn audio_lost(state: &mut State) {
    let Some(mut audio) = state.audio.take() else { return };
    audio.forget_devices();
    drop(audio);
    state.mixer = None;
    if !state.audio_restarts.allow() {
        tracing::error!("the session's sound devices keep going away; not setting them up again");
        state.error_to_page("This session’s sound devices keep disconnecting. Sound doesn’t work until you start a new session.".into());
        return;
    }
    tracing::warn!("the session's sound devices are gone; setting them up again");
    state.error_to_page("This session’s sound devices were disconnected and are being set up again. Restart an app if its sound doesn’t return.".into());
    retry_audio(state, AUDIO_TRIES);
}

/// Setting the sound devices up again is tried this many times,
/// RESTART_DELAY apart.
const AUDIO_TRIES: u32 = 30;

fn retry_audio(state: &mut State, tries: u32) {
    let _ = state.loop_handle.insert_source(Timer::from_duration(RESTART_DELAY), move |_, _, state| {
        if crate::session::start_audio(state) {
            tracing::info!("the session's sound devices are back");
        } else if tries > 1 {
            retry_audio(state, tries - 1);
        } else {
            tracing::error!("couldn't set up the session's sound devices again");
            state.error_to_page("This session’s sound devices couldn’t be set up again. Sound doesn’t work until you start a new session.".into());
        }
        TimeoutAction::Drop
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limits_restarts_in_a_window() {
        let mut r = Restarts::default();
        let t = Instant::now();
        for _ in 0..MAX_RESTARTS {
            assert!(r.allow_at(t));
        }
        assert!(!r.allow_at(t + Duration::from_secs(1)));
        // Once the window has passed, it may be restarted again.
        assert!(r.allow_at(t + RESTART_WINDOW + Duration::from_secs(1)));
    }
}
