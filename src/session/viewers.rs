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

/// More parents than any real dialog or menu has. (X11 apps can name each
/// other as parents, in a circle.)
const MAX_DEPTH: usize = 16;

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

/// A window in a tab of its own.
pub struct OwnTab {
    pub window: u32,
    pub view: Viewer,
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
    fn belongs_to(&self, id: u32) -> Option<u32> {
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

    /// The viewer of the window a surface is part of (the desktop for others).
    pub fn viewer_of(&self, surface: &WlSurface) -> &Viewer {
        if self.own_tabs.is_empty() {
            return &self.desk;
        }
        self.viewer(self.win_for_surface(surface).and_then(|id| self.who_sees(id)))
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
        for w in self.windows.iter().filter(|w| w.mapped) {
            // The desktop also hears of the windows that have a tab.
            if seen.contains(&w.id) || (who.is_none() && w.own_tab == Some(w.id)) {
                self.viewer(who).send(self.announce(w));
            }
        }
    }

    // ---- the desktop's tab

    /// The page with the desktop connected.
    pub fn desk_connected(&mut self, conn: u64, tx: mpsc::Sender<Message>) {
        let net = Net::new(self.config.stream.clone());
        self.desk.connect(conn, tx, net);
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
                self.own_tabs.push(OwnTab { window: id, view: Viewer::new(Net::new(self.config.stream.clone())), left: None, waiting: None });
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
        for w in back.iter().copied() {
            self.win_mut(w).unwrap().own_tab = None;
            self.start_over(w);
        }
        self.desk.send(json!({"t": "own_tab", "id": id, "on": false}));
        for w in back.into_iter().filter(|w| *w != id) {
            if self.win(w).is_some_and(|w| w.mapped) {
                self.send_new(w);
            }
        }
        let scaled = tab.view.output_scale() != self.desk.output_scale();
        if scaled {
            self.tell_scale(None);
        }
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
        tab.view.focused = Some(id);
        // So a reload asks for the right one.
        tab.view.send(json!({"t": "own_tab", "id": id, "on": true}));
        for w in self.windows.iter_mut().filter(|w| w.own_tab == Some(old)) {
            w.own_tab = Some(id);
        }
        if self.using == Some(old) {
            self.using = Some(id);
        }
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

    /// Tell the surfaces a viewer sees its scale; apps draw again at it.
    pub fn tell_scale(&mut self, who: Who) {
        for id in self.seen_by(who) {
            let Some(w) = self.win_mut(id) else { continue };
            w.dirty = true;
            let root = w.wl.clone();
            for (s, _) in crate::picture::surfaces::surface_tree(&root) {
                self.update_surface_scale(&s);
            }
        }
    }
}
