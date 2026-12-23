//! Pointer constraints and relative pointer motion, mapped onto the
//! browser's Pointer Lock API.
//!
//! A client (typically a game, or Xwayland on behalf of an X11 game) asks to
//! lock the pointer to its surface. When the pointer is inside the lock's
//! region, the lock is activated and the page asks the browser for pointer
//! lock; from then on the browser sends raw mouse deltas, which become
//! relative-pointer events. If the browser refuses (no recent click) or the
//! user leaves pointer lock (Esc), the constraint is deactivated and stays
//! off until the next click or key press in that window.
//!
//! Confinement is accepted but not enforced: the browser can't confine the
//! real cursor to a region.

use std::time::{Duration, Instant};

use serde_json::json;
use smithay::input::pointer::{PointerHandle, RelativeMotionEvent};
use smithay::reexports::wayland_server::Resource;
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::utils::{Logical, Point};
use smithay::wayland::pointer_constraints::{PointerConstraint, PointerConstraintsHandler, with_pointer_constraint};
use smithay::{delegate_pointer_constraints, delegate_relative_pointer};

use crate::session::state::{State, WinKind};

/// Pointer state the constraint logic needs.
#[derive(Default)]
pub struct PointerExtra {
    /// Surface under the pointer and its offset in the window.
    pub focus: Option<(WlSurface, Point<f64, Logical>)>,
    /// Pointer position, window-local.
    pub loc: Point<f64, Logical>,
    /// Surface whose lock the browser is (asked to be) holding.
    pub locked: Option<WlSurface>,
    /// Don't re-activate this surface's constraint until the next click or
    /// key press.
    pub suppressed: Option<WlSurface>,
    /// Buttons the browser has pressed and not yet released. The browser
    /// can lose a release (pointer lock ending mid-click, focus moving to
    /// another browser window), so presses and releases are checked
    /// against this and stray ones dropped.
    pub buttons: std::collections::HashSet<u32>,
    /// The X11 window last raised in the X server because the pointer
    /// went over it.
    pub x_top: Option<u32>,
    /// The window the pointer was last over.
    pub win: Option<u32>,
    /// A touchpad pinch is under way.
    pub pinching: bool,
    pub log: MotionLog,
}

/// How pointer movement arrives, logged once a second while it's busy (at
/// `debug`): gaps between messages are what a game shows as skipping.
#[derive(Default)]
pub struct MotionLog {
    since: Option<Instant>,
    last: Option<Instant>,
    n: u32,
    longest_gap: Duration,
}

/// Fewer movements a second than this aren't worth a line.
const LOG_MIN_MOTIONS: u32 = 30;

impl MotionLog {
    pub fn motion(&mut self, locked: bool) {
        let now = Instant::now();
        if let Some(t) = self.last.replace(now) {
            self.longest_gap = self.longest_gap.max(now - t);
        }
        self.n += 1;
        let since = *self.since.get_or_insert(now);
        if now - since < Duration::from_secs(1) {
            return;
        }
        if self.n >= LOG_MIN_MOTIONS {
            tracing::debug!(
                "pointer{}: {} movements in {:.1} s, at most {:.0} ms apart",
                if locked { " (locked)" } else { "" },
                self.n,
                (now - since).as_secs_f64(),
                self.longest_gap.as_secs_f64() * 1000.0,
            );
        }
        *self = MotionLog { since: Some(now), last: Some(now), ..Default::default() };
    }
}

impl State {
    /// Activate a constraint on the surface under the pointer if the pointer
    /// is inside its region, and keep the browser's pointer lock in step.
    pub fn update_pointer_constraint(&mut self) {
        let ptr = self.seat.get_pointer().unwrap();
        let mut lock = None;
        if let Some((surface, offset)) = self.pointer.focus.clone()
            && self.pointer.suppressed.as_ref() != Some(&surface)
            && self.may_lock(&surface) {
            let local = self.pointer.loc - offset;
            with_pointer_constraint(&surface, &ptr, |c| {
                let Some(c) = c else { return };
                let inside = c.region().is_none_or(|r| r.contains(local.to_i32_round()));
                if !c.is_active() && inside {
                    c.activate();
                }
                if c.is_active() && matches!(&*c, PointerConstraint::Locked(_)) {
                    lock = Some(surface.clone());
                }
            });
        }
        // A lock we hold may have been destroyed by the client meanwhile.
        if lock.is_none()
            && let Some(s) = self.pointer.locked.clone() {
            let still = s.is_alive()
                && with_pointer_constraint(&s, &ptr, |c| c.is_some_and(|c| c.is_active() && matches!(&*c, PointerConstraint::Locked(_))));
            if still {
                lock = Some(s);
            }
        }
        if lock != self.pointer.locked {
            let id = lock.as_ref().and_then(|s| self.win_for_surface(s));
            tracing::debug!("pointer lock: {}", id.map_or("let go".into(), |id| format!("window {id}")));
            self.pointer.locked = lock;
            let off = json!({"t": "pointer_lock", "id": null, "on": false});
            match id {
                Some(id) => self.send_only(self.who_sees(id), json!({"t": "pointer_lock", "id": id, "on": true}), off),
                None => self.send_only(None, off.clone(), off),
            }
        }
    }

    /// The browser lost (or refused) pointer lock.
    pub fn pointer_lock_lost(&mut self) {
        let ptr = self.seat.get_pointer().unwrap();
        if let Some(s) = self.pointer.locked.take() {
            tracing::debug!("pointer lock: lost in the browser");
            with_pointer_constraint(&s, &ptr, |c| {
                if let Some(c) = c {
                    c.deactivate();
                }
            });
            self.pointer.suppressed = Some(s);
        }
    }

    /// A window has to be in front to hold the pointer: a game behind
    /// another window mustn't take it when the pointer passes over it.
    fn may_lock(&self, surface: &WlSurface) -> bool {
        let Some(w) = self.win_for_surface(surface).and_then(|id| self.win(id)) else { return true };
        let ordinary = match &w.kind {
            WinKind::Toplevel(_) => true,
            WinKind::X11(x) => !x.is_override_redirect(),
            _ => false,
        };
        !ordinary || self.focused == Some(w.id)
    }

    /// A click (or a key): the user may want the pointer captured again.
    pub fn pointer_clicked(&mut self) {
        if self.pointer.suppressed.take().is_some() {
            self.update_pointer_constraint();
        }
    }

    /// A key pressed in a window that lost the pointer: whoever plays on wants
    /// it back. (Not Esc, which browsers let go of it with, nor a modifier,
    /// which may be the start of a shortcut.)
    pub fn key_pressed(&mut self, code: u32) {
        const NOT_PLAYING: &[u32] = &[1, 29, 97, 42, 54, 56, 100, 125, 126, 58];
        if NOT_PLAYING.contains(&code) {
            return;
        }
        let Some(s) = &self.pointer.suppressed else { return };
        if self.focused.is_some() && self.win_for_surface(s) == self.focused {
            self.pointer_clicked();
        }
    }

    /// Raw mouse movement (CSS px), locked or not.
    pub fn relative_motion(&mut self, dx: f64, dy: f64) {
        let ptr = self.seat.get_pointer().unwrap();
        let delta = Point::from((dx, dy));
        let utime = self.time() as u64 * 1000;
        let focus = self.pointer.focus.clone();
        ptr.relative_motion(self, focus, &RelativeMotionEvent { delta, delta_unaccel: delta, utime });
    }
}

impl PointerConstraintsHandler for State {
    fn new_constraint(&mut self, _surface: &WlSurface, _pointer: &PointerHandle<Self>) {
        self.update_pointer_constraint();
    }

    fn cursor_position_hint(&mut self, _surface: &WlSurface, _pointer: &PointerHandle<Self>, _location: Point<f64, Logical>) {
        // The browser can't move the real cursor.
    }
}

delegate_pointer_constraints!(State);
delegate_relative_pointer!(State);
