//! Who is looking at the session: the tab with the desktop, and windows
//! that are in a browser tab of their own.
//!
//! Each tab is a viewer with a connection, a bandwidth estimate, streaming
//! settings and a scale of its own. A window belongs to exactly one viewer,
//! with everything that hangs off it (its menus and dialogs): that one gets
//! its frames, and only that one decides about its size and state. The
//! desktop's page still knows a window that's elsewhere (its task bar shows
//! it). Anything that isn't about a window is the desktop's.

use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde_json::{Value as Json, json};
use smithay::reexports::calloop::timer::{TimeoutAction, Timer};
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::output::{Mode, Output, Scale};
use smithay::reexports::wayland_server::backend::GlobalId;
use smithay::utils::{Logical, Point, Rectangle, Transform};
use tungstenite::Message;

use crate::picture::net::Net;
use crate::session::browser::set_focus;
use crate::session::state::{State, Win, WinKind};

/// How long a window keeps its tab after the tab's connection closed: a
/// reload needs a second or so, and the window shouldn't jump to the desktop
/// and back for it. Longer, and closing the tab seems not to work.
const RELOAD_GRACE: Duration = Duration::from_secs(3);

/// How long a tab waits for its app's next window once its own has closed.
/// Games replace theirs when they go full screen, and a launcher's window
/// gives way to the game's.
const NEXT_WINDOW_GRACE: Duration = Duration::from_secs(5);

/// How long a screen that's gone can still be asked for: an app hears of it
/// with its next event, well within this.
const SCREEN_GOES_AFTER: Duration = Duration::from_secs(10);

/// More parents than any real dialog or menu has. (X11 apps can name each
/// other as parents, in a circle.)
pub const MAX_DEPTH: usize = 16;

/// One tab's view of the session.
pub struct Viewer {
    /// Its connection; none while nobody looks.
    pub web: Option<(u64, mpsc::Sender<Message>)>,
    /// Bandwidth estimate and streaming settings.
    pub net: Net,
    /// The tab is in front (it says so).
    pub visible: bool,
    /// Device pixels per logical pixel the page draws at: its
    /// devicePixelRatio times its resolution (Settings → Streaming), 0.25
    /// to 4. Apps are told `output_scale()`.
    pub scale: f64,
    /// The window that has the keyboard while this tab is used.
    pub focused: Option<u32>,
}

impl Viewer {
    pub fn new(net: Net) -> Viewer {
        Viewer { web: None, net, visible: true, scale: 1.0, focused: None }
    }

    /// A new connection. The newest wins: the old one is told, so it doesn't
    /// reconnect and throw this one out in turn; dropping its sender then
    /// closes it.
    fn connect(&mut self, conn: u64, tx: mpsc::Sender<Message>, net: Net) {
        self.send(json!({"t": "replaced"}));
        self.web = Some((conn, tx));
        self.visible = true;
        // A fresh estimate; the page sends its caps and settings.
        self.net = net;
    }

    pub fn is(&self, conn: u64) -> bool {
        self.web.as_ref().is_some_and(|(c, _)| *c == conn)
    }

    /// Where its frames go, if anyone sees them.
    pub fn out(&self) -> Option<mpsc::Sender<Message>> {
        self.web.as_ref().filter(|_| self.visible).map(|(_, tx)| tx.clone())
    }

    pub fn send(&self, v: Json) {
        if let Some((_, tx)) = &self.web {
            let _ = tx.send(crate::web::text(v.to_string()));
        }
    }

    pub fn send_binary(&self, b: Vec<u8>) {
        if let Some((_, tx)) = &self.web {
            let _ = tx.send(Message::Binary(b.into()));
        }
    }

    /// The scale apps are told (the output's, and the preferred
    /// fractional scale): the viewer's, but never below 1. Below 1 (Settings
    /// → Streaming → Resolution) apps draw at 1× and their frames are scaled
    /// down when composed (frame.rs, averaging): apps get scales below 1
    /// wrong (VSCode's Electron drew at 0.75 without saying so through its
    /// viewport, so its window came out small and its clicks were off).
    pub fn output_scale(&self) -> f64 {
        self.scale.max(1.0)
    }
}

/// Wayland apps are told a screen whose sides are multiples of this many
/// pixels: up to 15 less than there are. For Wine 11, which keeps the size a
/// game started with (or chose) and the one now as a fraction of 16 bits,
/// times the DPI. A page's sizes are any numbers, so that fraction often
/// doesn't reduce enough, and then Wine ends the game: Warframe started with
/// the page at 2924x1830, the browser went full screen (2940x1846), and
/// Alt+Tab, where the game puts the old size back, was its end. With
/// multiples of 16 it always fits: up to 10922 pixels at 96 DPI, 5461 at
/// 192. The sizes Proton offers games fit as well. (Not needed once Proton
/// has Wine's `make_ratio`.) Windows still get the page's exact size, and X11
/// the exact screen: X takes no input outside it.
pub const SCREEN_STEP: i32 = 16;

/// A window in a tab of its own.
pub struct OwnTab {
    pub window: u32,
    pub view: Viewer,
    /// Its screen, beside the desktop's: apps see a second monitor, and games
    /// take its size. None until the page says how big it is.
    pub screen: Option<(Output, GlobalId)>,
    /// The window's size before, which it gets back on the desktop.
    size: Option<(i64, i64)>,
    /// When its connection closed.
    left: Option<Instant>,
    /// The window closed: when, and the app whose next one it takes.
    waiting: Option<(Instant, Option<i32>)>,
}

/// A viewer: the desktop (None), or the tab at this place in `own_tabs`.
pub type Who = Option<usize>;

/// The viewer itself. (Not a method of `State`, so the windows can be
/// borrowed at the same time.)
pub fn viewer<'a>(desk: &'a Viewer, own_tabs: &'a [OwnTab], who: Who) -> &'a Viewer {
    who.and_then(|i| own_tabs.get(i)).map_or(desk, |t| &t.view)
}

/// Whether it's a window that can have a tab: not a menu or an app's bar.
fn has_tab(w: &Win) -> bool {
    match &w.kind {
        WinKind::Toplevel(_) => true,
        WinKind::X11(x) => !x.is_override_redirect(),
        _ => false,
    }
}

impl State {
    pub fn viewer(&self, who: Who) -> &Viewer {
        viewer(&self.desk, &self.own_tabs, who)
    }

    pub fn viewer_mut(&mut self, who: Who) -> &mut Viewer {
        match who.and_then(|i| self.own_tabs.get_mut(i)) {
            Some(t) => &mut t.view,
            None => &mut self.desk,
        }
    }

    /// The viewer with that connection.
    pub fn who(&self, conn: u64) -> Option<Who> {
        if self.desk.is(conn) {
            return Some(None);
        }
        self.own_tabs.iter().position(|t| t.view.is(conn)).map(Some)
    }

    /// What a window hangs off: the window a menu or dialog belongs to.
    pub fn belongs_to(&self, id: u32) -> Option<u32> {
        let w = self.win(id)?;
        match &w.kind {
            WinKind::Popup { parent, .. } => Some(*parent),
            WinKind::Toplevel(t) => t.parent().and_then(|p| self.win_for_surface(&p)),
            WinKind::Layer { .. } => None,
            WinKind::X11(x) => {
                let named = x.is_transient_for().and_then(|p| self.windows.iter().find(|w| w.x11().is_some_and(|y| y.window_id() == p)));
                if let Some(parent) = named {
                    return Some(parent.id);
                }
                // Many X11 menus don't say whose they are: their app's window
                // that's being used, then.
                let used = self.focused.and_then(|f| self.win(f)).filter(|_| x.is_override_redirect())?;
                (x.get_client_pid().ok()? == used.x11()?.get_client_pid().ok()?).then_some(used.id)
            }
        }
    }

    /// The tab a window should be in: its own, or that of what it hangs off.
    fn tab_for(&self, id: u32) -> Option<u32> {
        if self.own_tabs.is_empty() {
            return None;
        }
        let mut at = id;
        for _ in 0..MAX_DEPTH {
            if self.own_tabs.iter().any(|t| t.window == at) {
                return Some(at);
            }
            at = self.belongs_to(at)?;
        }
        None
    }

    /// Who sees a window.
    pub fn who_sees(&self, id: u32) -> Who {
        let tab = self.win(id)?.own_tab?;
        self.own_tabs.iter().position(|t| t.window == tab)
    }

    /// Who sees the window a surface is part of (the desktop for others).
    pub fn who_shows(&self, surface: &WlSurface) -> Who {
        if self.own_tabs.is_empty() {
            return None;
        }
        self.win_for_surface(surface).and_then(|id| self.who_sees(id))
    }

    pub fn viewer_of(&self, surface: &WlSurface) -> &Viewer {
        self.viewer(self.who_shows(surface))
    }

    /// A window is gone: it has the keyboard nowhere.
    pub fn forget_focus(&mut self, id: u32) {
        let views = self.own_tabs.iter_mut().map(|t| &mut t.view).chain(std::iter::once(&mut self.desk));
        for v in views.filter(|v| v.focused == Some(id)) {
            v.focused = None;
        }
    }

    /// Who has the pointer: where it's over a window.
    pub fn who_points(&self) -> Who {
        self.pointer.win.and_then(|id| self.who_sees(id))
    }

    /// Tell the desktop's page.
    pub fn send_json(&self, v: Json) {
        self.desk.send(v);
    }

    /// Tell whoever sees the window.
    pub fn send_to(&self, id: u32, v: Json) {
        self.viewer(self.who_sees(id)).send(v);
    }

    /// Tell every page that knows the window: its viewer, and the desktop,
    /// whose task bar shows a window that's in a tab.
    pub fn send_about(&self, id: u32, v: Json) {
        let who = self.who_sees(id);
        if let Some(i) = who {
            self.own_tabs[i].view.send(v.clone());
        }
        if who.is_none_or(|i| self.own_tabs[i].window == id) {
            self.desk.send(v);
        }
    }

    /// Tell one viewer `on` and the others `off`: for what only one can have
    /// at a time (the pointer, composing text).
    pub fn send_only(&self, who: Who, on: Json, off: Json) {
        for at in std::iter::once(None).chain((0..self.own_tabs.len()).map(Some)) {
            self.viewer(at).send(if at == who { on.clone() } else { off.clone() });
        }
    }

    /// Announce a window to whoever is to see it.
    pub fn send_new(&mut self, id: u32) {
        let tab = self.tab_for(id);
        let Some(w) = self.win_mut(id) else { return };
        w.own_tab = tab;
        self.send_about(id, self.announce(self.win(id).unwrap()));
    }

    /// The windows a viewer sees.
    pub fn seen_by(&self, who: Who) -> Vec<u32> {
        self.windows.iter().map(|w| w.id).filter(|id| self.who_sees(*id) == who).collect()
    }

    /// Bytes sent to a viewer that it hasn't answered for.
    pub fn on_the_way(&self, who: Who) -> usize {
        self.windows.iter().filter(|w| self.who_sees(w.id) == who).map(|w| w.stream.on_the_way()).sum()
    }

    /// Start a window over for a viewer that has nothing of it yet.
    fn start_over(&mut self, id: u32) {
        crate::session::browser::set_hidden(self, id, false);
        if let Some(w) = self.win_mut(id) {
            w.stream.reset();
            w.canvas = Default::default();
            w.sent_geo = None;
            w.dirty = true;
        }
    }

    /// Announce everything a viewer sees to its new page.
    pub fn show_all(&mut self, who: Who) {
        let seen = self.seen_by(who);
        for id in &seen {
            self.start_over(*id);
        }
        // The desktop also hears of the windows that have a tab.
        let told = |w: &&Win| w.mapped && (seen.contains(&w.id) || (who.is_none() && w.own_tab == Some(w.id)));
        let ids: Vec<u32> = self.windows.iter().filter(told).map(|w| {
            self.viewer(who).send(self.announce(w));
            w.id
        }).collect();
        for id in ids {
            self.send_icon(id);
        }
    }

    /// Send a window's icon again, to a page that doesn't have it.
    fn send_icon(&mut self, id: u32) {
        if let Some(w) = self.win_mut(id) {
            w.icon_key = None;
        }
        self.refresh_icon(id);
    }

    // ---- the desktop's tab

    /// The page with the desktop connected.
    pub fn desk_connected(&mut self, conn: u64, tx: mpsc::Sender<Message>) {
        let net = Net::new(self.config.stream.clone());
        self.desk.connect(conn, tx, net);
        self.tell_tabs_of_desktop();
    }

    /// Windows' own tabs play the sound while no page has the desktop.
    pub fn tell_tabs_of_desktop(&self) {
        for t in &self.own_tabs {
            t.view.send(json!({"t": "desktop", "on": self.desk.web.is_some()}));
        }
    }

    /// Something for the page that isn't about a window: the desktop's, but
    /// for what belongs where the user is.
    pub fn send_shell(&self, mut m: Json) {
        match m["t"].as_str() {
            // The controller is in that browser.
            Some("rumble") => self.viewer(self.who_uses()).send(m),
            // Over the window that asked, wherever that is shown. If the app
            // didn't say which: it's likely the one that's used.
            Some("file_chooser") => {
                let window = m["parent"].as_str().and_then(|p| self.portal_parent(p));
                if let Some(o) = m.as_object_mut() {
                    o.remove("parent");
                }
                m["window"] = window.into();
                self.viewer(window.map_or_else(|| self.who_uses(), |id| self.who_sees(id))).send(m);
            }
            Some("file_chooser_close") => self.send_only(None, m.clone(), m),
            _ => self.desk.send(m),
        }
    }

    // ---- windows in a tab of their own

    /// A tab for one window connected. False: there's no such window (any
    /// more), and the tab was told.
    pub fn own_tab_connected(&mut self, id: u32, conn: u64, tx: mpsc::Sender<Message>) -> bool {
        // (While it waits for its app's next window, it has none.)
        let known = self.own_tabs.iter().position(|t| t.window == id);
        if known.is_none() && !self.win(id).is_some_and(|w| w.mapped && has_tab(w)) {
            tracing::info!("a tab asked for window {id}, which isn't there");
            let _ = tx.send(crate::web::text(json!({"t": "own_tab", "id": id, "on": false}).to_string()));
            return false;
        }
        let net = Net::new(self.config.stream.clone());
        let i = match known {
            Some(i) => i,
            None => {
                tracing::info!("window {id} moves to a tab of its own");
                let size = self.win(id).and_then(|w| w.sent_geo.as_ref()).and_then(|g| Some((g["w"].as_i64()?, g["h"].as_i64()?)));
                self.own_tabs.push(OwnTab { window: id, view: Viewer::new(Net::new(self.config.stream.clone())), screen: None, size, left: None, waiting: None });
                // What hangs off it goes along.
                let along: Vec<u32> = self.seen_by(None).into_iter().filter(|w| self.tab_for(*w) == Some(id)).collect();
                for w in along {
                    if w != id && self.win(w).is_some_and(|w| w.mapped) {
                        self.desk.send(json!({"t": "destroy", "id": w}));
                    }
                    self.win_mut(w).unwrap().own_tab = Some(id);
                    if self.desk.focused == Some(w) {
                        self.desk.focused = None;
                    }
                }
                self.desk.send(json!({"t": "own_tab", "id": id, "on": true}));
                self.own_tabs.len() - 1
            }
        };
        let tab = &mut self.own_tabs[i];
        tab.left = None;
        tab.view.connect(conn, tx, net);
        tab.view.focused.get_or_insert(id);
        true
    }

    /// A tab's connection closed.
    pub fn own_tab_closed(&mut self, i: usize) {
        let tab = &mut self.own_tabs[i];
        tab.view.web = None;
        tab.left = Some(Instant::now());
        if self.using == Some(tab.window) {
            self.use_viewer(None);
        }
        // Its file dialogs open on the desktop.
        if let Some(p) = &self.portal {
            p.send(crate::services::portal::Cmd::Refresh);
        }
        self.check_own_tabs_in(RELOAD_GRACE);
    }

    /// Give a window back to the desktop, and close its tab.
    pub fn own_tab_end(&mut self, id: u32) {
        let Some(i) = self.own_tabs.iter().position(|t| t.window == id) else { return };
        tracing::info!("window {id} goes back to the desktop");
        let back = self.seen_by(Some(i));
        let was_used = self.using == Some(id);
        // (Dropping its sender closes the connection.)
        let tab = self.own_tabs.remove(i);
        tab.view.send(json!({"t": "own_tab", "id": id, "on": false}));
        if let Some((output, global)) = tab.screen {
            for w in back.iter().filter_map(|w| self.win(*w)) {
                for (s, _) in crate::picture::surfaces::surface_tree(w.surface()) {
                    output.leave(&s);
                }
            }
            self.remove_screen(global);
        }
        for w in back.iter().copied() {
            self.win_mut(w).unwrap().own_tab = None;
            self.start_over(w);
        }
        let mut msg = json!({"t": "own_tab", "id": id, "on": false, "fullscreen": self.win(id).is_some_and(|w| w.is_fullscreen())});
        if let Some((w, h)) = tab.size {
            (msg["w"], msg["h"]) = (w.into(), h.into());
        }
        self.desk.send(msg);
        for w in back.iter().copied().filter(|w| *w != id) {
            if self.win(w).is_some_and(|w| w.mapped) {
                self.send_new(w);
                self.send_icon(w);
            }
        }
        for w in &back {
            self.tell_window_scale(*w);
        }
        self.place_screens();
        self.tell_x11_first_screen();
        if was_used {
            self.using = None;
            self.desk.focused = self.win(id).filter(|w| w.mapped).map(|w| w.id).or(self.desk.focused);
            set_focus(self, self.desk.focused);
        }
        self.queue_pump();
    }

    /// The window of a tab is about to go; `pid`: its app.
    pub fn own_tab_window_closed(&mut self, id: u32, pid: Option<i32>) {
        let Some(tab) = self.own_tabs.iter_mut().find(|t| t.window == id) else { return };
        // Without a process to know the next one by, there's no waiting.
        tab.waiting = Some((Instant::now(), pid));
        self.check_own_tabs_in(if pid.is_some() { NEXT_WINDOW_GRACE } else { Duration::ZERO });
    }

    /// A window is about to be announced: it takes the tab its app's last one
    /// left, if it's a window of its own.
    pub fn own_tab_take(&mut self, id: u32) {
        if !self.own_tabs.iter().any(|t| t.waiting.is_some()) {
            return;
        }
        let Some(w) = self.win(id).filter(|w| has_tab(w)) else { return };
        let pid = self.pid_of(w);
        if pid.is_none() || self.belongs_to(id).is_some() {
            return;
        }
        let Some(tab) = self.own_tabs.iter_mut().find(|t| t.waiting.is_some_and(|(_, p)| p == pid)) else { return };
        let old = std::mem::replace(&mut tab.window, id);
        tracing::info!("window {id} takes the tab of window {old}");
        tab.waiting = None;
        tab.size = None;
        tab.view.focused = Some(id);
        // So a reload asks for the right one.
        tab.view.send(json!({"t": "own_tab", "id": id, "on": true}));
        for w in self.windows.iter_mut().filter(|w| w.own_tab == Some(old)) {
            w.own_tab = Some(id);
        }
        if self.using == Some(old) {
            self.using = Some(id);
        }
        // X11 apps put a new window on the first screen.
        let who = self.own_tabs.iter().position(|t| t.window == id);
        self.move_window(id, self.origin(who));
        self.tell_x11_first_screen();
    }

    /// Look, that much later, for tabs that are over.
    fn check_own_tabs_in(&self, after: Duration) {
        let _ = self.loop_handle.insert_source(Timer::from_duration(after), |_, _, state| {
            let over = |t: &OwnTab| {
                t.left.is_some_and(|at| at.elapsed() >= RELOAD_GRACE)
                    || t.waiting.is_some_and(|(at, pid)| pid.is_none() || at.elapsed() >= NEXT_WINDOW_GRACE)
            };
            while let Some(id) = state.own_tabs.iter().find(|t| over(t)).map(|t| t.window) {
                state.own_tab_end(id);
            }
            TimeoutAction::Drop
        });
    }

    // ---- which one is used

    /// The user went to this viewer: the keyboard goes to its window.
    pub fn use_viewer(&mut self, who: Who) {
        let window = who.map(|i| self.own_tabs[i].window);
        if self.using == window {
            return;
        }
        tracing::debug!("the user is at {}", window.map_or("the desktop".into(), |id| format!("window {id}'s tab")));
        self.using = window;
        set_focus(self, self.viewer(who).focused);
    }

    /// Who the user is at.
    pub fn who_uses(&self) -> Who {
        self.using.and_then(|id| self.own_tabs.iter().position(|t| t.window == id))
    }

    // ---- screens

    /// What apps see a viewer as: a monitor.
    pub fn screen(&self, who: Who) -> &Output {
        who.and_then(|i| self.own_tabs.get(i)).and_then(|t| t.screen.as_ref()).map_or(&self.output, |(o, _)| o)
    }

    /// Where a viewer's top left corner is among the screens. Pages count from
    /// their own; apps (X11's) know where they are among all of them.
    pub fn origin(&self, who: Who) -> Point<i32, Logical> {
        self.screen(who).current_location()
    }

    /// The same for who sees that window.
    pub fn origin_of(&self, id: u32) -> Point<i32, Logical> {
        self.origin(self.who_sees(id))
    }

    /// A tab said how big it is, and its scale.
    pub fn own_tab_output(&mut self, i: usize, size: (i32, i32), scaled: bool) {
        let who = Some(i);
        let out = self.viewer(who).output_scale();
        let mode = Mode { size: ((size.0.max(1) as f64 * out).round() as i32, (size.1.max(1) as f64 * out).round() as i32).into(), refresh: 60_000 };
        let new = self.own_tabs[i].screen.is_none();
        if new {
            // (The lowest number that's free: apps remember places by name.)
            let name = (2..).map(|n| format!("WEB-{n}")).find(|n| self.own_tabs.iter().all(|t| t.screen.as_ref().is_none_or(|(o, _)| o.name() != *n))).unwrap();
            let output = Output::new(name, self.output.physical_properties());
            output.change_current_state(Some(mode), Some(Transform::Normal), Some(Scale::Fractional(out)), Some(self.next_origin(i)));
            output.set_mode_step(SCREEN_STEP);
            let global = output.create_global::<State>(&self.dh);
            self.own_tabs[i].screen = Some((output, global));
        }
        let output = self.screen(who);
        output.change_current_state(Some(mode), None, Some(Scale::Fractional(out)), None);
        output.set_preferred(mode);
        self.place_screens();
        for id in self.seen_by(who) {
            if new || scaled {
                self.tell_window_scale(id);
            }
            if let Some(WinKind::Toplevel(t)) = self.win(id).map(|w| &w.kind) {
                t.with_pending_state(|s| s.bounds = Some(size.into()));
            }
        }
        if new {
            // Where its page puts it, until the page says so itself.
            let window = self.own_tabs[i].window;
            let at = self.origin(who);
            self.move_window(window, at);
            self.tell_x11_first_screen();
        }
    }

    /// Right of the screens before.
    fn next_origin(&self, i: usize) -> Point<i32, Logical> {
        let before = std::iter::once(None).chain((0..i).map(Some)).filter(|w| w.is_none_or(|i| self.own_tabs[i].screen.is_some()));
        let wide = |o: &Output| o.current_mode().map_or(0.0, |m| m.size.w as f64 / o.current_scale().fractional_scale()).round() as i32;
        (before.map(|w| wide(self.screen(w))).sum(), 0).into()
    }

    /// Put the tabs' screens in a row right of the desktop's again, as one of
    /// them got another size or is gone, with their windows on them.
    pub fn place_screens(&mut self) {
        for i in 0..self.own_tabs.len() {
            if self.own_tabs[i].screen.is_none() {
                continue;
            }
            let (from, to) = (self.origin(Some(i)), self.next_origin(i));
            if from == to {
                continue;
            }
            self.screen(Some(i)).change_current_state(None, None, None, Some(to));
            for id in self.seen_by(Some(i)) {
                if let Some(w) = self.win(id).filter(|w| has_tab(w)) {
                    let at = w.pos + (to - from);
                    self.move_window(id, at);
                }
            }
        }
    }

    /// A window is now there, among all screens.
    pub fn move_window(&mut self, id: u32, to: Point<i32, Logical>) {
        let Some(w) = self.win_mut(id) else { return };
        w.pos = to;
        // X11 apps must know where they are (they place their own menus in
        // absolute coordinates).
        if let WinKind::X11(x) = &w.kind
            && !x.is_override_redirect() {
            let _ = x.configure(Rectangle::new(to, x.geometry().size));
        }
    }

    /// X11's primary monitor is that of the last X11 window that got a tab,
    /// or the desktop's: many games only offer the primary one's size.
    fn tell_x11_first_screen(&self) {
        let of_x11 = |t: &&OwnTab| t.screen.is_some() && self.win(t.window).is_some_and(|w| w.x11().is_some());
        let first = self.own_tabs.iter().rfind(of_x11).and_then(|t| t.screen.as_ref()).map_or(&self.output, |(o, _)| o);
        if let Some(display) = self.xdisplay.filter(|_| self.xwm.is_some()) {
            crate::wayland::xwayland::set_primary(display, first.name());
        }
    }

    /// Take a tab's monitor away.
    fn remove_screen(&self, global: GlobalId) {
        // An app may be asking for it right now, which would be an error
        // once it's gone: first it's only not offered any more.
        self.dh.disable_global::<State>(global.clone());
        let _ = self.loop_handle.insert_source(Timer::from_duration(SCREEN_GOES_AFTER), move |_, _, state| {
            state.dh.remove_global::<State>(global.clone());
            TimeoutAction::Drop
        });
    }

    /// Tell the surfaces a viewer sees its scale; apps draw again at it.
    pub fn tell_scale(&mut self, who: Who) {
        for id in self.seen_by(who) {
            self.tell_window_scale(id);
        }
    }

    /// The same for one window, which may be on another screen than before.
    fn tell_window_scale(&mut self, id: u32) {
        let Some(w) = self.win_mut(id) else { return };
        w.dirty = true;
        let root = w.wl.clone();
        let screens: Vec<Output> = std::iter::once(None).chain((0..self.own_tabs.len()).map(Some)).map(|w| self.screen(w).clone()).collect();
        let on = self.screen(self.who_sees(id)).clone();
        for (s, _) in crate::picture::surfaces::surface_tree(&root) {
            screens.iter().filter(|o| **o != on).for_each(|o| o.leave(&s));
            self.update_surface_scale(&s);
        }
    }
}
