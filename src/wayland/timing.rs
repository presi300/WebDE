//! When frames are shown, for apps that pace themselves: presentation-time
//! (when a frame was shown), fifo and commit-timing (frames queued by the
//! app, each shown in turn or at its time), and content-type (what a
//! surface shows: a game, a video, a photo).
//!
//! WebDE has no screen with a vertical sync. Its moment of display is when
//! a window's frame is composed and handed to the encoder, at most `max_fps`
//! times a second (`pump::pump_frames`): that's the time reported, and
//! when a queued frame may follow. (Not the browser's acknowledgement: that
//! arrives with the network's jitter, which apps would then follow.)

use std::time::{Duration, Instant};

use smithay::reexports::calloop::timer::{TimeoutAction, Timer};
use smithay::reexports::wayland_protocols::wp::content_type::v1::server::wp_content_type_v1::Type;
use smithay::reexports::wayland_protocols::wp::presentation_time::server::wp_presentation_feedback::Kind;
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::reexports::wayland_server::{Client, DisplayHandle, Resource};
use smithay::utils::{Clock, Monotonic, Time};
use smithay::wayland::commit_timing::{CommitTimerBarrierStateUserData, CommitTimerStateUserData, CommitTimingManagerState};
use smithay::wayland::compositor::{CompositorHandler, add_pre_commit_hook, with_states};
use smithay::wayland::content_type::{ContentTypeState, ContentTypeSurfaceCachedState};
use smithay::wayland::fifo::{FifoBarrierCachedState, FifoManagerState};
use smithay::wayland::presentation::{PresentationFeedbackCachedState, PresentationState, Refresh};
use smithay::{delegate_commit_timing, delegate_content_type, delegate_fifo, delegate_presentation};

use crate::picture::surfaces;
use crate::session::state::State;
use crate::picture::stream::{Shown, refresh};

pub struct Timing {
    clock: Clock<Monotonic>,
    /// The same moment on both clocks: `Instant`s in the time apps are told.
    epoch: (Instant, Duration),
    /// Apps whose queued frames may go on (see `State::resume_queued`).
    unblocked: Vec<Client>,
    // Kept alive so their globals stay registered.
    _globals: (PresentationState, FifoManagerState, CommitTimingManagerState, ContentTypeState),
}

impl Timing {
    pub fn new(dh: &DisplayHandle) -> Timing {
        let clock = Clock::new();
        Timing {
            epoch: (Instant::now(), clock.now().into()),
            clock,
            unblocked: Vec::new(),
            _globals: (
                PresentationState::new::<State>(dh, libc::CLOCK_MONOTONIC as u32),
                FifoManagerState::new::<State>(dh),
                CommitTimingManagerState::new::<State>(dh),
                ContentTypeState::new::<State>(dh),
            ),
        }
    }
}

impl Timing {
    fn on_clock(&self, t: Instant) -> Duration {
        self.epoch.1 + t.saturating_duration_since(self.epoch.0)
    }

    /// Refreshes since the session started, for surfaces without frames of
    /// their own to count.
    pub fn refreshes(&self, now: Instant, max_fps: u32) -> u64 {
        (now.saturating_duration_since(self.epoch.0).as_nanos() / refresh(max_fps).as_nanos()) as u64
    }
}

/// What a window says it shows.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Content {
    #[default]
    Unknown,
    /// A game or a video: it keeps moving.
    Motion,
    Photo,
}

/// What the surfaces of a window say they show: motion if any of them does
/// (players put the video in a subsurface).
pub fn content_of(root: &WlSurface) -> Content {
    let mut found = Content::Unknown;
    for (s, _) in surfaces::surface_tree(root) {
        match with_states(&s, |st| *st.cached_state.get::<ContentTypeSurfaceCachedState>().current().content_type()) {
            Type::Game | Type::Video => return Content::Motion,
            Type::Photo => found = Content::Photo,
            _ => {}
        }
    }
    found
}

impl State {
    /// A window's content was shown (or, with `shown` None, taken without
    /// anybody seeing it): say so to its app, and let its next queued frame
    /// follow. `resume_queued` must run afterwards.
    pub fn content_taken(&mut self, root: &WlSurface, shown: Option<Shown>) {
        let who = self.who_shows(root);
        let game = self.windows.iter().any(|w| w.wl == *root && w.is_game());
        let refresh = refresh(self.viewer(who).net.max_fps(game));
        for (s, _) in surfaces::surface_tree(root) {
            let (feedback, barrier) = with_states(&s, |st| {
                (
                    std::mem::take(&mut st.cached_state.get::<PresentationFeedbackCachedState>().current().callbacks),
                    st.cached_state.get::<FifoBarrierCachedState>().current().barrier.take(),
                )
            });
            for f in feedback {
                match shown {
                    Some(s) => f.presented(self.screen(who), self.timing.on_clock(s.at), Refresh::fixed(refresh), s.seq, Kind::empty()),
                    None => f.discarded(),
                }
            }
            if let Some(b) = barrier {
                b.signal();
                self.timing.unblocked.extend(s.client());
            }
        }
    }

    /// Apply the frames `content_taken` let through. True if there were any.
    pub fn resume_queued(&mut self) -> bool {
        let clients = std::mem::take(&mut self.timing.unblocked);
        for c in &clients {
            self.queued_ready(c);
        }
        !clients.is_empty()
    }

    fn queued_ready(&mut self, client: &Client) {
        let dh = self.dh.clone();
        self.client_compositor_state(client).blocker_cleared(self, &dh);
    }

    /// commit-timing: smithay holds a commit with a timestamp back; wake up
    /// when its time comes. Called for each new surface, so this hook runs
    /// before smithay's takes the timestamp.
    pub fn watch_commit_times(surface: &WlSurface) {
        add_pre_commit_hook::<State, _>(surface, |state, _, surface| {
            let at = with_states(surface, |st| st.data_map.get::<CommitTimerStateUserData>().and_then(|t| t.borrow().timestamp));
            let Some(at) = at else { return };
            let at = Duration::from(Time::<Monotonic>::from(at));
            let wait = at.saturating_sub(state.timing.clock.now().into());
            let surface = surface.clone();
            let timer = Timer::from_duration(wait);
            let added = state.loop_handle.insert_source(timer, move |_, _, state| {
                let now = state.timing.clock.now();
                let left = at.saturating_sub(now.into());
                if !left.is_zero() {
                    return TimeoutAction::ToDuration(left);
                }
                let due = with_states(&surface, |st| {
                    st.data_map.get::<CommitTimerBarrierStateUserData>().is_some_and(|b| b.lock().unwrap().signal_until(now))
                });
                if due && let Some(c) = surface.client() {
                    state.queued_ready(&c);
                }
                TimeoutAction::Drop
            });
            if let Err(e) = added {
                tracing::warn!("commit-timing: no timer: {e}");
            }
        });
    }
}

delegate_presentation!(State);
delegate_fifo!(State);
delegate_commit_timing!(State);
delegate_content_type!(State);
