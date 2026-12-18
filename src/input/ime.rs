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
    /// What the page was last told: (window, caret rect in the window).
    sent: Option<(u32, (i32, i32, i32, i32))>,
}

struct TextInput {
    obj: ZwpTextInputV3,
    /// Number of commit requests (the serial `done` must echo).
    serial: u32,
    /// Surface we sent `enter` for.
    entered: Option<WlSurface>,
    pending_enable: Option<bool>,
    pending_rect: Option<(i32, i32, i32, i32)>,
    enabled: bool,
    rect: (i32, i32, i32, i32),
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
            Some((id, (x + loc.x, y + loc.y, w, h)))
        });
        if want != self.ime.sent {
            self.ime.sent = want;
            match want {
                Some((id, (x, y, w, h))) => {
                    let on = json!({"t": "ime", "on": true, "id": id, "x": x, "y": y, "w": w, "h": h});
                    self.send_only(self.who_sees(id), on, json!({"t": "ime", "on": false}));
                }
                None => self.send_only(None, json!({"t": "ime", "on": false}), json!({"t": "ime", "on": false})),
            }
        }
    }

    /// Composition in progress. `cursor` is a char range in `text`.
    pub fn ime_preedit(&mut self, text: String, cursor: Option<(usize, usize)>) {
        let Some(ti) = self.ime_active() else { return };
        // The protocol counts bytes; -1, -1 hides the cursor.
        let byte = |c: usize| text.char_indices().nth(c).map_or(text.len(), |(b, _)| b) as i32;
        let (b, e) = cursor.map_or((-1, -1), |(b, e)| (byte(b), byte(e)));
        ti.obj.preedit_string((!text.is_empty()).then_some(text.clone()), b, e);
        ti.obj.done(ti.serial);
    }

    /// Finished text.
    pub fn ime_commit(&mut self, text: String) {
        let Some(ti) = self.ime_active() else { return };
        ti.obj.preedit_string(None, 0, 0);
        ti.obj.commit_string(Some(text));
        ti.obj.done(ti.serial);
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
                enabled: false,
                rect: (0, 0, 0, 0),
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
            R::Commit => {
                ti.serial = ti.serial.wrapping_add(1);
                if let Some(on) = ti.pending_enable.take() {
                    ti.enabled = on && ti.entered.is_some();
                }
                if let Some(r) = ti.pending_rect.take() {
                    ti.rect = r;
                }
                state.ime_update();
            }
            // Surrounding text, content type, change cause: the browser's
            // IME works on its own (empty) textarea, so they can't be used.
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
    /// Text from the browser: committed to a text-input app, typed
    /// otherwise. Characters the keymap can't make are dropped.
    pub fn type_text(&mut self, text: String) {
        if self.ime_active().is_some() {
            return self.ime_commit(text);
        }
        let kb = self.seat.get_keyboard().unwrap();
        // (evdev code, level) per character, from the current layout.
        let keys: Vec<(u32, u32)> = kb.with_xkb_state(self, |ctx| {
            let xkb = ctx.xkb().lock().unwrap();
            // SAFETY: only read, while the lock is held.
            let (keymap, st) = unsafe { (xkb.keymap(), xkb.state()) };
            let layout = st.serialize_layout(smithay::input::keyboard::xkb::STATE_LAYOUT_EFFECTIVE);
            let lookup = |c: char| -> Option<(u32, u32)> {
                match c {
                    '\n' | '\r' => return Some((ENTER, 0)),
                    '\t' => return Some((TAB, 0)),
                    _ => {}
                }
                let want = smithay::input::keyboard::xkb::utf32_to_keysym(c as u32);
                let (min, max) = (keymap.min_keycode().raw(), keymap.max_keycode().raw());
                // Levels 1-4: plain, Shift, AltGr, Shift+AltGr.
                for level in 0..4 {
                    for code in min.max(9)..=max {
                        let key = smithay::input::keyboard::Keycode::new(code);
                        if level < keymap.num_levels_for_key(key, layout)
                            && keymap.key_get_syms_by_level(key, layout, level).contains(&want)
                        {
                            return Some((code - 8, level));
                        }
                    }
                }
                None
            };
            text.chars().filter_map(lookup).collect()
        });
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
    }
}
