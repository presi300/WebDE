//! text-input-v3, fed by the browser's input method.
//!
//! Keys normally reach apps as raw keycodes, translated by the host's
//! keymap. That can't produce text from an input method (CJK, emoji
//! pickers, phone keyboards) running where the browser is. When the focused
//! app enables text-input, the page lets the browser's IME compose in its
//! hidden textarea (placed at the app's caret, so candidate windows show up
//! in the right spot) and sends the preedit and committed text, which go to
//! the app as text-input events.
//!
//! The textarea holds the text around the app's caret, if the app says it
//! (`set_surrounding_text`), so an input method can go by it and change words
//! that are there already: phone keyboards correct and complete them, others
//! convert them again. What goes away that way is deleted in the app
//! (`delete_surrounding_text`).
//!
//! smithay's own text-input only relays to an input-method client
//! (input-method-v2) and drops everything without one, so this is a
//! minimal implementation of the protocol on its own.

use serde_json::json;
use smithay::reexports::wayland_protocols::wp::text_input::zv3::server::{
    zwp_text_input_manager_v3::{self, ZwpTextInputManagerV3},
    zwp_text_input_v3::{self, ZwpTextInputV3},
};
use smithay::reexports::wayland_server::backend::ClientId;
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::reexports::wayland_server::{
    Client, DataInit, Dispatch, DisplayHandle, GlobalDispatch, New, Resource,
};

use crate::picture::surfaces;
use crate::session::state::State;

#[derive(Default)]
pub struct Ime {
    inputs: Vec<TextInput>,
    /// Surface with keyboard focus.
    focus: Option<WlSurface>,
    /// What the page was last told.
    sent: Option<Field>,
    /// The page's last edit that was handed to the app: what the app says
    /// from then on has it in it.
    edit: u32,
}

/// Where the user types, as the page is told.
#[derive(Clone, PartialEq)]
struct Field {
    window: u32,
    /// The caret, in the window.
    rect: (i32, i32, i32, i32),
    around: Option<Around>,
}

/// The text around the caret. The selection goes from `anchor` to `cursor`
/// (byte offsets), either way round.
#[derive(Clone, Debug, PartialEq)]
struct Around {
    text: String,
    cursor: usize,
    anchor: usize,
}

/// What the page gets of it, on either side of the caret, in characters: some
/// sentences. (Apps may send up to 4000 bytes, with every key.)
const AROUND: usize = 200;

impl Around {
    /// As an app sent it; None if its offsets are wrong.
    fn new(text: String, cursor: i32, anchor: i32) -> Option<Around> {
        let at = |i: i32| usize::try_from(i).ok().filter(|&i| text.is_char_boundary(i));
        let (cursor, anchor) = (at(cursor)?, at(anchor)?);
        Some(Around { text, cursor, anchor })
    }

    /// The part near the caret.
    fn near(&self) -> Around {
        let from = self.text[..self.cursor].char_indices().rev().nth(AROUND - 1).map_or(0, |(i, _)| i);
        let to = self.text[self.cursor..].char_indices().nth(AROUND).map_or(self.text.len(), |(i, _)| self.cursor + i);
        Around { text: self.text[from..to].into(), cursor: self.cursor - from, anchor: self.anchor.clamp(from, to) - from }
    }

    /// For the page, which counts in UTF-16 units.
    fn json(&self) -> serde_json::Value {
        let at = |i: usize| self.text[..i].encode_utf16().count();
        json!({"text": self.text, "cursor": at(self.cursor), "anchor": at(self.anchor)})
    }

    /// How much of what's to be deleted beside the selection is there. (The
    /// text may have changed since the page saw it.)
    fn within(&self, (before, after): (u32, u32)) -> (u32, u32) {
        let (start, end) = (self.cursor.min(self.anchor), self.cursor.max(self.anchor));
        let (b, a) = (before as usize, after as usize);
        let fits = b <= start && self.text.is_char_boundary(start - b) && self.text.is_char_boundary(end + a);
        if fits { (before, after) } else { (0, 0) }
    }
}

struct TextInput {
    obj: ZwpTextInputV3,
    /// Number of commit requests (the serial `done` must echo).
    serial: u32,
    /// Surface we sent `enter` for.
    entered: Option<WlSurface>,
    pending_enable: Option<bool>,
    pending_rect: Option<(i32, i32, i32, i32)>,
    pending_around: Option<Option<Around>>,
    /// A password or the like: its text stays in the app.
    pending_secret: Option<bool>,
    enabled: bool,
    rect: (i32, i32, i32, i32),
    around: Option<Around>,
    secret: bool,
}

impl TextInput {
    /// Delete text beside the selection, as part of the next `done`.
    fn delete(&mut self, around: (u32, u32)) {
        let (before, after) = self.around.as_ref().map_or((0, 0), |a| a.within(around));
        if (before, after) == (0, 0) {
            return;
        }
        self.obj.delete_surrounding_text(before, after);
        // Until the app says it again: the page may go on before that. (The
        // same when text is committed.)
        if let Some(a) = &mut self.around {
            let (start, end) = (a.cursor.min(a.anchor), a.cursor.max(a.anchor));
            let (b, n) = (before as usize, after as usize);
            a.text.replace_range(end..end + n, "");
            a.text.replace_range(start - b..start, "");
            a.cursor -= b;
            a.anchor -= b;
        }
    }
}

pub fn init(dh: &DisplayHandle) {
    dh.create_global::<State, ZwpTextInputManagerV3, _>(1, ());
}

impl State {
    /// Keyboard focus moved: send leave/enter to text inputs.
    pub fn ime_focus(&mut self, surface: Option<WlSurface>) {
        self.ime.focus = surface.clone();
        for ti in &mut self.ime.inputs {
            let target = surface.clone().filter(|s| s.id().same_client_as(&ti.obj.id()));
            if ti.entered == target {
                continue;
            }
            if let Some(old) = ti.entered.take() {
                if old.is_alive() {
                    ti.obj.leave(&old);
                }
                ti.enabled = false;
            }
            if let Some(new) = target {
                ti.obj.enter(&new);
                ti.entered = Some(new);
            }
        }
        self.ime_update();
    }

    fn ime_active(&mut self) -> Option<&mut TextInput> {
        self.ime.inputs.iter_mut().find(|ti| ti.enabled && ti.entered.is_some())
    }

    /// Tell the page whether (and where) the browser's IME should compose.
    fn ime_update(&mut self) {
        let want = self.ime.inputs.iter().find(|ti| ti.enabled && ti.entered.is_some()).and_then(|ti| {
            let surface = ti.entered.as_ref()?;
            let id = self.win_for_surface(surface)?;
            // The caret rect is surface-local; the page wants it relative
            // to the window's root surface.
            let (_, loc) = surfaces::surface_tree(self.win(id)?.surface()).into_iter().find(|(s, _)| s == surface)?;
            let (x, y, w, h) = ti.rect;
            let around = ti.around.as_ref().filter(|_| !ti.secret).map(Around::near);
            Some(Field { window: id, rect: (x + loc.x, y + loc.y, w, h), around })
        });
        if want != self.ime.sent {
            self.ime.sent = want.clone();
            match want {
                Some(Field { window: id, rect: (x, y, w, h), around }) => {
                    let on = json!({"t": "ime", "on": true, "id": id, "x": x, "y": y, "w": w, "h": h,
                                    "around": around.map(|a| a.json()), "edit": self.ime.edit});
                    self.send_only(self.who_sees(id), on, json!({"t": "ime", "on": false}));
                }
                None => self.send_only(None, json!({"t": "ime", "on": false}), json!({"t": "ime", "on": false})),
            }
        }
    }

    /// The page's edits are numbered (see `Ime::edit`).
    pub fn ime_edit(&mut self, n: Option<u32>) {
        self.ime.edit = n.unwrap_or(self.ime.edit);
    }

    /// Composition in progress. `cursor` is a char range in `text`;
    /// `replaces`: how many bytes before and after the caret it stands for.
    pub fn ime_preedit(&mut self, text: String, cursor: Option<(usize, usize)>, replaces: (u32, u32)) {
        let Some(ti) = self.ime_active() else { return };
        ti.delete(replaces);
        // The protocol counts bytes; -1, -1 hides the cursor.
        let byte = |c: usize| text.char_indices().nth(c).map_or(text.len(), |(b, _)| b) as i32;
        let (b, e) = cursor.map_or((-1, -1), |(b, e)| (byte(b), byte(e)));
        ti.obj.preedit_string((!text.is_empty()).then_some(text.clone()), b, e);
        ti.obj.done(ti.serial);
    }

    /// Finished text, in place of `replaces` (as for `ime_preedit`).
    pub fn ime_commit(&mut self, text: String, replaces: (u32, u32)) {
        let Some(ti) = self.ime_active() else { return };
        ti.delete(replaces);
        ti.obj.preedit_string(None, 0, 0);
        ti.obj.commit_string(Some(text.clone()));
        ti.obj.done(ti.serial);
        if let Some(a) = &mut ti.around {
            let (start, end) = (a.cursor.min(a.anchor), a.cursor.max(a.anchor));
            a.text.replace_range(start..end, &text);
            a.cursor = start + text.len();
            a.anchor = a.cursor;
        }
    }
}

impl GlobalDispatch<ZwpTextInputManagerV3, ()> for State {
    fn bind(_: &mut Self, _: &DisplayHandle, _: &Client, res: New<ZwpTextInputManagerV3>, _: &(), init: &mut DataInit<'_, Self>) {
        init.init(res, ());
    }
}

impl Dispatch<ZwpTextInputManagerV3, ()> for State {
    fn request(
        state: &mut Self,
        _: &Client,
        _: &ZwpTextInputManagerV3,
        request: zwp_text_input_manager_v3::Request,
        _: &(),
        _: &DisplayHandle,
        init: &mut DataInit<'_, Self>,
    ) {
        if let zwp_text_input_manager_v3::Request::GetTextInput { id, .. } = request {
            // There's only one seat.
            let obj = init.init(id, ());
            let mut ti = TextInput {
                obj,
                serial: 0,
                entered: None,
                pending_enable: None,
                pending_rect: None,
                pending_around: None,
                pending_secret: None,
                enabled: false,
                rect: (0, 0, 0, 0),
                around: None,
                secret: false,
            };
            if let Some(f) = state.ime.focus.clone().filter(|s| s.id().same_client_as(&ti.obj.id())) {
                ti.obj.enter(&f);
                ti.entered = Some(f);
            }
            state.ime.inputs.push(ti);
        }
    }
}

impl Dispatch<ZwpTextInputV3, ()> for State {
    fn request(
        state: &mut Self,
        _: &Client,
        obj: &ZwpTextInputV3,
        request: zwp_text_input_v3::Request,
        _: &(),
        _: &DisplayHandle,
        _: &mut DataInit<'_, Self>,
    ) {
        let Some(ti) = state.ime.inputs.iter_mut().find(|t| t.obj == *obj) else { return };
        use zwp_text_input_v3::Request as R;
        match request {
            R::Enable => ti.pending_enable = Some(true),
            R::Disable => ti.pending_enable = Some(false),
            R::SetCursorRectangle { x, y, width, height } => ti.pending_rect = Some((x, y, width, height)),
            R::SetSurroundingText { text, cursor, anchor } => ti.pending_around = Some(Around::new(text, cursor, anchor)),
            R::SetContentType { hint, purpose } => {
                use zwp_text_input_v3::{ContentHint as Hint, ContentPurpose as Purpose};
                let hidden = hint.into_result().is_ok_and(|h| h.intersects(Hint::HiddenText | Hint::SensitiveData));
                ti.pending_secret = Some(hidden || matches!(purpose.into_result(), Ok(Purpose::Password | Purpose::Pin)));
            }
            R::Commit => {
                ti.serial = ti.serial.wrapping_add(1);
                if let Some(on) = ti.pending_enable.take() {
                    ti.enabled = on && ti.entered.is_some();
                    // A field starts anew.
                    ti.around = None;
                    ti.secret = false;
                }
                if let Some(around) = ti.pending_around.take() {
                    ti.around = around;
                }
                if let Some(secret) = ti.pending_secret.take() {
                    ti.secret = secret;
                }
                if let Some(r) = ti.pending_rect.take() {
                    ti.rect = r;
                }
                state.ime_update();
            }
            // (Why the text changed doesn't matter: the page sees whether
            // it's what its own edits made of it.)
            _ => {}
        }
    }

    fn destroyed(state: &mut Self, _: ClientId, obj: &ZwpTextInputV3, _: &()) {
        state.ime.inputs.retain(|t| t.obj != *obj);
        state.ime_update();
    }
}

// ------------------------------------------------------------ typing text as keys
//
// Phone keyboards give the page text, not keys. Apps without text-input
// (most X11 apps, terminals, older toolkits) get it typed: each character
// becomes the key (and Shift / AltGr) that makes it in the host's keymap.

/// evdev codes.
const SHIFT: u32 = 42;
const ALTGR: u32 = 100;
const ENTER: u32 = 28;
const TAB: u32 = 15;

impl State {
    /// The key that makes a character in the current layout: its evdev code
    /// and level (0-3: plain, Shift, AltGr, Shift+AltGr).
    pub fn key_for(&mut self, c: char) -> Option<(u32, u32)> {
        match c {
            '\n' | '\r' => return Some((ENTER, 0)),
            '\t' => return Some((TAB, 0)),
            _ => {}
        }
        let kb = self.seat.get_keyboard().unwrap();
        kb.with_xkb_state(self, |ctx| {
            let xkb = ctx.xkb().lock().unwrap();
            // SAFETY: only read, while the lock is held.
            let (keymap, st) = unsafe { (xkb.keymap(), xkb.state()) };
            let layout = st.serialize_layout(smithay::input::keyboard::xkb::STATE_LAYOUT_EFFECTIVE);
            let want = smithay::input::keyboard::xkb::utf32_to_keysym(c as u32);
            let (min, max) = (keymap.min_keycode().raw(), keymap.max_keycode().raw());
            for level in 0..4 {
                for code in min.max(9)..=max {
                    let key = smithay::input::keyboard::Keycode::new(code);
                    if level < keymap.num_levels_for_key(key, layout) && keymap.key_get_syms_by_level(key, layout, level).contains(&want) {
                        return Some((code - 8, level));
                    }
                }
            }
            None
        })
    }

    /// Text from the browser: committed to a text-input app, typed
    /// otherwise. Returns the characters the keymap can't make, which are
    /// left out.
    pub fn type_text(&mut self, text: String) -> String {
        if self.ime_active().is_some() {
            self.ime_commit(text, (0, 0));
            return String::new();
        }
        let mut left_out = String::new();
        let mut keys: Vec<(u32, u32)> = Vec::new();
        // (Looked up once each: a long text has few different ones.)
        let mut known: std::collections::HashMap<char, Option<(u32, u32)>> = Default::default();
        for c in text.chars() {
            match *known.entry(c).or_insert_with(|| self.key_for(c)) {
                Some(key) => keys.push(key),
                None => left_out.push(c),
            }
        }
        let kb = self.seat.get_keyboard().unwrap();
        let press = |state: &mut State, code: u32, pressed: bool| {
            let serial = smithay::utils::SERIAL_COUNTER.next_serial();
            let time = state.time();
            let st = if pressed { smithay::backend::input::KeyState::Pressed } else { smithay::backend::input::KeyState::Released };
            kb.input::<(), _>(state, smithay::input::keyboard::Keycode::new(code + 8), st, serial, time, |_, _, _| {
                smithay::input::keyboard::FilterResult::Forward
            });
        };
        for (code, level) in keys {
            let mods: &[u32] = match level { 0 => &[], 1 => &[SHIFT], 2 => &[ALTGR], _ => &[SHIFT, ALTGR] };
            for &m in mods { press(self, m, true); }
            press(self, code, true);
            press(self, code, false);
            for &m in mods.iter().rev() { press(self, m, false); }
        }
        left_out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_page_gets_the_text_near_the_caret() {
        // "é" is 2 bytes and one UTF-16 unit, the emoji 4 and two.
        let a = Around::new("é😀 word".into(), 7, 11).unwrap();
        assert_eq!(a.near(), a);
        assert_eq!(a.json(), json!({"text": "é😀 word", "cursor": 4, "anchor": 8}));
        assert_eq!(Around::new("é".into(), 1, 0), None, "inside a character");
        assert_eq!(Around::new("a".into(), 2, 0), None);

        let long = Around::new("é".repeat(1000), 1000, 0).unwrap().near();
        assert_eq!((long.text.chars().count(), long.cursor, long.anchor), (2 * AROUND, 2 * AROUND, 0));
    }

    #[test]
    fn only_what_is_there_is_deleted() {
        let a = Around::new("aé|é".into(), 3, 4).unwrap();
        assert_eq!(a.within((2, 2)), (2, 2));
        assert_eq!(a.within((1, 0)), (0, 0), "half a character");
        assert_eq!(a.within((4, 0)), (0, 0), "more than there is");
        assert_eq!(a.within((0, 3)), (0, 0));
    }
}
