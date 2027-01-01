// Session layer 5 of 6: the keyboard. Keys, shortcuts and text from the
// page's keysink, input methods and the on-screen keyboard, and the
// clipboard (pastes travel with the paste key).

import { offerCopied, type OfferedFiles } from '../downloads';
import { toasts } from '../store';
import { EVDEV } from './evdev';
import { isMac, macShortcut, sentCode, type Shortcut } from './keys';
import { MEDIA_KEYS } from './media';
import { reportError } from '../log';
import { filesOf, PASTED_FILE, Pointer } from './pointer';
import { fillKeysink, isTyping, keysink, viewHeight } from './page';
import { shellHasKeyboard } from './policy';
import { editBetween, isBackspace, replacedBytes, type FieldText } from './textEdit';
import type { MediaPlayer } from './types';

const MODIFIERS = new Set(['ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight', 'CapsLock'].map((c) => EVDEV[c]));

/** The biggest image sent to apps' clipboard (bytes): a WebSocket message
 * over 16 MiB would end the connection. */
const MAX_CLIP_IMAGE = 15 << 20;
/** And the longest HTML (characters, each up to three bytes). */
const MAX_CLIP_HTML = 2 << 20;

/** A paste key is held back until the browser's paste event has brought
 * the clipboard over, or this long. */
const PASTE_WAIT = 200;
/** keyCode for "the input method has this key". */
const IME_KEYCODE = 229;
/** An app says what its text is this long after an edit (ms), or it left it
 * as it was. */
const EDIT_ANSWER = 1000;
/** The on-screen keyboard is up once the view shrank by KBD_SHOWN px, and
 * gone once it's back within KBD_GONE px. */
const KBD_SHOWN = 100;
const KBD_GONE = 50;

export abstract class Keyboard extends Pointer {
  protected pressedKeys = new Set<number>();
  protected ctrlHeld() { return this.pressedKeys.has(EVDEV.ControlLeft) || this.pressedKeys.has(EVDEV.ControlRight); }
  /** The on-screen keyboard is asked for (touch devices). It was shown
   * because an app took text input, rather than by the user. */
  vkbd = false;
  private vkbdAuto = false;
  /** Viewport height before the keyboard came up, and whether it has
   * shrunk since (so its growing back means the keyboard went away). */
  private vkbdView = { base: 0, shrunk: false, refocusing: false };
  /** Text typed so far for the composition under way (apps without
   * text-input get composed words typed as they change). */
  private composed = '';
  protected lastClip: string | null = null;
  /** Pasted files are on their way to the server. */
  private pasting = false;
  private pendingPaste: { code: number; released: boolean; queue: number[]; timer: number; run?: () => void; again: () => void } | null = null;
  /** The last key went to the app as a key though the input method had
   * it (keyCode 229): the text it puts in the keysink isn't for typing. */
  private swallowText = false;
  private ime = { on: false, id: null as number | null, rect: null as number[] | null, around: null as FieldText | null };
  /** What the app's text is as far as the keysink knows: what the next change
   * in it is measured against. */
  private known: FieldText = { text: ' ', start: 1, end: 1 };
  private composing = false;
  /** Edits sent, by number: the host says which one the app had when it told
   * of its text. */
  private edits = 0;
  private editTimer = 0;

  // From the Session.
  abstract media: MediaPlayer[];
  abstract mediaAction(action: string, player?: MediaPlayer, position?: number): void;

  /** The focused window takes keyboard input from the page. */
  private get keyTarget() {
    if (this.keyLayer !== null && this.wins.has(this.keyLayer)) return this.wins.get(this.keyLayer)!;
    if (this.focusedId === null) return null;
    const w = this.wins.get(this.focusedId);
    return w && this.takesKeys(w) ? w : null;
  }

  onKeyDown(e: KeyboardEvent) {
    // Media keys work the session's player, wherever the focus is.
    const media = MEDIA_KEYS[e.code];
    if (media && this.media.length && !isTyping()) {
      e.preventDefault();
      if (!e.repeat) this.mediaAction(media);
      return;
    }
    if (!this.keyTarget || isTyping()) return;
    if (e.isComposing) return;
    const phys = EVDEV[e.code];
    // keyCode 229: the browser's input method has the key. For phone
    // keyboards (no key code) and IMEs typing into an app with
    // text-input, the text comes as input and composition events on the
    // keysink. A physical key otherwise goes to the app as a key (macOS
    // gives 229 for dead keys, and for every key with some input
    // sources), and the text the keysink then gets is dropped.
    this.swallowText = false;
    if (e.keyCode === IME_KEYCODE) {
      if (phys === undefined || this.lastTouch) return;
      if (this.ime.on && (e.key.length === 1 || ['Process', 'Dead', 'Unidentified'].includes(e.key))) return;
      this.swallowText = true;
    }
    if (phys === undefined) return;
    const code = sentCode(phys);
    const mac = isMac;
    // CapsLock on a Mac: keydown when it turns on, keyup when it turns off.
    if (mac && e.code === 'CapsLock') { e.preventDefault(); this.tapKey(code); return; }
    const appId = this.keyTarget.appId;
    const sc = macShortcut(e, appId);
    // Paste shortcuts: let the browser fire its paste event (which carries
    // the clipboard), push that to the host, *then* forward the key.
    const isPaste = (mac
      ? (e.metaKey && !e.ctrlKey && !e.altKey && e.code === 'KeyV')
      : (e.ctrlKey && !e.altKey && !e.metaKey && e.code === 'KeyV'))
      || (e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && e.code === 'Insert');
    if (isPaste && !e.repeat && !this.pendingPaste && document.activeElement === keysink()) {
      // macOS sends no keyup for keys let go while Command is held: tap.
      const tap = mac && e.metaKey;
      const mods = [...this.pressedKeys].filter((c) => MODIFIERS.has(c));
      if (!tap) this.pressedKeys.add(code);
      this.pendingPaste = {
        code, released: false, queue: [], timer: window.setTimeout(() => this.flushPaste(), PASTE_WAIT),
        run: tap ? () => (sc ? this.runShortcut(sc) : this.tapKey(code)) : undefined,
        again: () => this.runShortcut(sc ?? { mods, keys: [code], lift: null }),
      };
      return; // no preventDefault, or there's no paste event
    }
    // Stop the browser from acting on keys meant for the app. Some combos
    // (Ctrl+W/T/N, Alt+Tab, Super; Cmd+Q/W/Tab on a Mac) the browser or
    // OS never hands us; the Keyboard Lock API can capture more in
    // fullscreen (Chromium only).
    e.preventDefault();
    if (sc) { this.runShortcut(sc); return; } // repeats too: it's a tap
    // macOS sends no keyup for keys let go while Command is held: send a
    // tap (and again for each repeat, as the app can't repeat it).
    if (mac && e.metaKey && !MODIFIERS.has(phys)) {
      if (!this.pressedKeys.has(code)) this.tapKey(code);
      return;
    }
    if (e.repeat || this.pressedKeys.has(code)) return; // clients do their own repeat
    this.pressedKeys.add(code);
    this.send({ t: 'key', code, pressed: true });
    // The browser refused the mouse before: a key press lets it ask again, as a click does. (Esc
    // doesn't, and a modifier may be the start of a shortcut.)
    if (phys !== EVDEV.Escape && !MODIFIERS.has(phys)) this.recapture(this.keyTarget);
  }

  /** Send a translated shortcut (macShortcut) as taps. */
  private runShortcut(sc: Shortcut) {
    const lift = sc.lift === 'cmd' ? [EVDEV.ControlLeft, EVDEV.ControlRight] : sc.lift === 'alt' ? [EVDEV.AltLeft, EVDEV.AltRight] : [];
    const held = lift.filter((c) => this.pressedKeys.has(c));
    for (const c of held) this.send({ t: 'key', code: c, pressed: false });
    for (const m of sc.mods) if (!this.pressedKeys.has(m)) this.send({ t: 'key', code: m, pressed: true });
    for (const k of sc.keys) this.tapKey(k);
    for (const m of [...sc.mods].reverse()) if (!this.pressedKeys.has(m)) this.send({ t: 'key', code: m, pressed: false });
    for (const c of held) this.send({ t: 'key', code: c, pressed: true });
  }

  onKeyUp(e: KeyboardEvent) {
    // Alt let go after Alt+drag: not a press for the browser's menu bar.
    if (e.key === 'Alt' && this.altUsed) { e.preventDefault(); this.altUsed = false; }
    const phys = EVDEV[e.code];
    if (phys === undefined) return;
    const code = sentCode(phys);
    if (isMac && e.code === 'CapsLock') {
      if (this.keyTarget && !isTyping()) { e.preventDefault(); this.tapKey(code); }
      return;
    }
    // Command let go on a Mac: keys let go while it was down never sent a
    // keyup; release them now.
    if (isMac && (e.code === 'MetaLeft' || e.code === 'MetaRight')) {
      for (const k of [...this.pressedKeys]) {
        if (!MODIFIERS.has(k) && !(this.pendingPaste && this.pendingPaste.code === k)) {
          this.pressedKeys.delete(k);
          this.send({ t: 'key', code: k, pressed: false });
        }
      }
    }
    if (!this.pressedKeys.has(code)) return;
    e.preventDefault();
    if (this.pendingPaste && this.pendingPaste.code === code) {
      this.pendingPaste.released = true; // released before the press was forwarded
      return;
    }
    this.pressedKeys.delete(code);
    // Keep key order while the paste key is held back (Ctrl must not be
    // released before V reaches the app).
    if (this.pendingPaste) { this.pendingPaste.queue.push(code); return; }
    this.send({ t: 'key', code, pressed: false });
  }

  releaseKeys() {
    const paste = this.pendingPaste;
    // (A paste key held back is pressed yet: let go right after, and the
    // others, Ctrl among them, after that.)
    if (paste) paste.released = true;
    for (const code of this.pressedKeys) {
      if (!paste) this.send({ t: 'key', code, pressed: false });
      else if (code !== paste.code) paste.queue.push(code);
    }
    this.pressedKeys.clear();
  }

  onWindowFocus() {
    this.sendActive();
    if (this.keyTarget && !shellHasKeyboard()) keysink().focus({ preventScroll: true });
    this.syncClipboardFromBrowser(false);
  }

  onKeysinkInput(e: InputEvent) {
    // Text and edits from an input method without a composition (phone
    // keyboards, emoji pickers). Keys forwarded as keycodes never get
    // here: their keydown is cancelled. Text goes to a text-input app as
    // text, and is typed as keys for others (by the host, in its keymap).
    if (e.isComposing || e.inputType === 'insertCompositionText') {
      if (this.composing && this.ime.around && this.keyTarget && !this.swallowText) this.sendEdit('composing');
      return;
    }
    if (this.swallowText) { this.refillKeysink(); return; }
    if (this.keyTarget && this.ime.around && e.inputType !== 'insertLineBreak' && e.inputType !== 'insertParagraph') {
      this.sendEdit('edited');
      return;
    }
    if (this.keyTarget) {
      switch (e.inputType) {
        case 'insertText':
        case 'insertReplacementText':
        case 'insertFromPaste':
          if (e.data) this.send({ t: 'text', text: e.data });
          break;
        case 'insertLineBreak':
        case 'insertParagraph':
          this.tapKey(EVDEV.Enter);
          break;
        case 'deleteContentBackward':
        case 'deleteWordBackward':
          this.tapKey(EVDEV.Backspace);
          break;
        case 'deleteContentForward':
          this.tapKey(EVDEV.Delete);
          break;
      }
    }
    this.refillKeysink();
  }

  private tapKey(code: number) {
    this.send({ t: 'key', code, pressed: true });
    this.send({ t: 'key', code, pressed: false });
  }

  /** Phone keyboards compose words as you type them. Apps without
   * text-input can't show that, so the word is typed as it changes:
   * erase what changed and type the rest. */
  private typeComposition(next: string) {
    const had = [...this.composed], now = [...next];
    let same = 0;
    while (same < had.length && same < now.length && had[same] === now[same]) same++;
    for (let i = same; i < had.length; i++) this.tapKey(EVDEV.Backspace);
    if (same < now.length) this.send({ t: 'text', text: now.slice(same).join('') });
    this.composed = next;
  }

  onCompositionStart() {
    this.composed = '';
    this.composing = true;
    this.placeKeysink();
  }

  /** Ask for (or put away) the on-screen keyboard. Browsers show it for a
   * focused text field unless it's marked inputmode=none, and only look
   * again when focus moves. */
  showKeyboard(on: boolean, auto = false) {
    if (this.vkbd === on) return;
    this.vkbd = on;
    this.vkbdAuto = on && auto;
    const k = keysink();
    k.inputMode = on ? 'text' : 'none';
    this.refillKeysink();
    this.vkbdView = { base: viewHeight(), shrunk: false, refocusing: true };
    if (document.activeElement === k || on) {
      k.blur();
      k.focus({ preventScroll: true });
    }
    this.vkbdView.refocusing = false;
    this.changed();
  }

  /** The keyboard went away without us (the phone's own Back, or focus
   * moving elsewhere): keep the toggle in step. */
  private keyboardGone() {
    if (!this.vkbd) return;
    this.vkbd = this.vkbdAuto = false;
    keysink().inputMode = 'none';
    this.changed();
  }

  onKeysinkBlur() {
    if (!this.vkbdView.refocusing) this.keyboardGone();
  }

  onViewportResize() {
    if (!this.vkbd) return;
    const h = viewHeight(), v = this.vkbdView;
    if (h < v.base - KBD_SHOWN) v.shrunk = true;
    else if (v.shrunk && h >= v.base - KBD_GONE) this.keyboardGone();
  }

  /** The phone's Back: closes what's in front (the overlay, menus, the
   * on-screen keyboard, a dialog), or gives the app Escape. */
  back() {
    if (this.overlay) { this.setOverlay(null); return; }
    if ([...this.wins.values()].some((w) => w.kind === 'popup')) { this.send({ t: 'dismiss_popups' }); return; }
    if (this.vkbd) { this.showKeyboard(false); return; }
    const w = this.focusedId === null ? undefined : this.wins.get(this.focusedId);
    if (!w) { this.setOverlay('home'); return; }
    if (w.kind === 'web') { this.close(w); return; }
    this.tapKey(EVDEV.Escape);
  }

  /** The page lost focus (another browser window, the host's Alt+Tab):
   * nothing held down will be seen released. */
  onBlur() {
    this.releaseKeys();
    this.send({ t: 'release_buttons' });
  }

  // ------------------------------------------------------------ clipboard
  //
  // The host owns the clipboard while apps copy/paste among themselves;
  // the browser's clipboard is synced in both directions. `lastClip` is the
  // text both sides are known to agree on, so it isn't bounced back and
  // forth (which would also replace an app's rich clipboard data with
  // plain text).

  private flushPaste() {
    if (!this.pendingPaste) return;
    const { code, released, queue, timer, run } = this.pendingPaste;
    clearTimeout(timer);
    this.pendingPaste = null;
    if (run) {
      run();
      for (const c of queue) this.send({ t: 'key', code: c, pressed: false });
      return;
    }
    this.send({ t: 'key', code, pressed: true });
    if (released) {
      this.pressedKeys.delete(code);
      this.send({ t: 'key', code, pressed: false });
    }
    for (const c of queue) this.send({ t: 'key', code: c, pressed: false });
  }

  async onPaste(e: ClipboardEvent) {
    if (!this.pendingPaste) return; // pasting into a web input: leave it alone
    e.preventDefault();
    // (All of it now: it's gone once this event is over.)
    const data = e.clipboardData!;
    const text = data.getData('text/plain'), html = data.getData('text/html');
    const files = data.files.length ? filesOf(data) : [];
    // A picture that was copied as such: browsers make a file of it, with this name. (With text
    // next to it, it's a picture of that text: office suites add one.)
    const picture = files.length === 1 && files[0].type === 'image/png' && files[0].name === 'image.png';
    if (picture && (!text || text === files[0].name)) {
      clearTimeout(this.pendingPaste.timer); // the key waits for the picture
      try {
        if (!await this.sendImage(files[0])) toasts.show('This image is too large to paste. Copy it as a file instead.', 5000, 'warning');
        this.lastClip = null;
      } finally {
        this.flushPaste();
      }
      return;
    }
    if (files.length && !picture) { this.pasteFiles(files); return; }
    if (text && text !== this.lastClip) this.sendText(text, html);
    this.flushPaste();
  }

  /** Files copied on the browser's machine: they're saved on the server, and
   * pasted once they're there. That can take a while, so the keys are let
   * go of meanwhile, and pressed again for the window that had them. */
  private async pasteFiles(files: File[]) {
    const { code, queue, timer, again } = this.pendingPaste!;
    clearTimeout(timer);
    this.pendingPaste = null;
    this.pressedKeys.delete(code);
    for (const c of queue) this.send({ t: 'key', code: c, pressed: false });
    if (this.pasting) { toasts.show('The previous files are still being sent. Try again in a moment.'); return; }
    this.pasting = true;
    const target = this.keyTarget;
    this.lastClip = null;
    try {
      this.send({ t: 'paste_begin', files: files.map((f) => ({ name: f.name })) });
      await this.upload(PASTED_FILE, files);
      this.send({ t: 'paste_end' });
      if (this.keyTarget === target) again();
      else toasts.show('The files were uploaded. You can now paste them.', 5000);
    } catch (err) {
      reportError('file paste', err);
      toasts.show(`Couldn’t paste the files: ${(err as Error)?.message || err}`, 6000, 'critical');
    } finally {
      this.pasting = false;
    }
  }

  private sendText(text: string, html: string) {
    // (Formatting that's too big for a message goes without: the text is what matters.)
    this.send({ t: 'set_clipboard', text, ...(html && html.length <= MAX_CLIP_HTML && { html }) });
    this.lastClip = text;
  }

  private async sendImage(png: Blob) {
    const bytes = new Uint8Array(await png.arrayBuffer());
    if (bytes.length > MAX_CLIP_IMAGE) return false;
    const msg = new Uint8Array(bytes.length + 1);
    msg[0] = 1; // kind: clipboard PNG
    msg.set(bytes, 1);
    this.sendBinary(msg);
    return true;
  }

  /** An app copied text, or files (mostly with their paths as text). */
  protected onClipboard({ text, html, files }: { text?: string; html?: string; files?: OfferedFiles }) {
    const said = !!files && offerCopied(files);
    this.lastClip = text ?? null;
    if (text === undefined) return;
    const plain = () => navigator.clipboard.writeText(text);
    const both = () => navigator.clipboard.write([new ClipboardItem({
      'text/plain': new Blob([text], { type: 'text/plain' }), 'text/html': new Blob([html!], { type: 'text/html' }),
    })]);
    writeClipboard(html && 'ClipboardItem' in window ? both : plain, said ? null : 'Copied.');
  }

  protected onClipboardImage(buf: ArrayBuffer) {
    this.lastClip = null;
    const blob = new Blob([new Uint8Array(buf, 1)], { type: 'image/png' });
    writeClipboard(() => navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]), 'Image copied.');
  }

  /** Put a picture (PNG) on the clipboard, for this browser and for the
   * session's apps. Call it from a click or a key press: browsers want one.
   * (So it takes a promise: waiting for the picture first would lose it.) */
  async copyImage(png: Promise<Blob>) {
    this.lastClip = null;
    const browser = !!navigator.clipboard?.write;
    if (browser) writeClipboard(() => navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]), 'Image copied.');
    if (!await this.sendImage(await png)) {
      if (!browser) toasts.show('This image is too large to copy. Save or download it instead.', 5000, 'warning');
      return;
    }
    if (!browser) toasts.show('The image was copied for apps in this session only. This browser only allows clipboard access over HTTPS.', 5000);
  }

  /** Pull the browser clipboard into the host (for pastes the browser
   * can't see, like "Paste" in an app's menu). Without `ask`, only runs if
   * permission was already granted, so it never prompts on its own. */
  async syncClipboardFromBrowser(ask: boolean) {
    if (!navigator.clipboard?.readText) return;
    if (!ask) {
      try {
        const p = await navigator.permissions.query({ name: 'clipboard-read' as PermissionName });
        if (p.state !== 'granted') return;
      } catch { return; } // e.g. Firefox: no such permission to query
    }
    try {
      const { text, html, png } = await readClipboard();
      if (text && text !== this.lastClip) {
        this.sendText(text, html);
        toasts.show('Clipboard sent to apps.');
      } else if (!text && png && ask) {
        // (Only when asked: there's no telling whether it was sent before.)
        this.lastClip = null;
        toasts.show(await this.sendImage(png) ? 'Clipboard sent to apps.' : 'This image is too large to send to apps.');
      } else if (ask) toasts.show('Apps already have the current clipboard.');
    } catch {
      if (ask) toasts.show('The browser didn’t allow access to the clipboard.');
    }
  }

  // ------------------------------------------------------------ input method
  // When the focused app enables text-input, the browser's IME composes in
  // the hidden textarea, which is moved to the app's caret so candidate
  // windows appear next to it. Preedit and result go to the app as text.
  //
  // Apps that say what's around their caret get more: the textarea holds that
  // text, so the IME can go by it, correct a word that's there or compose it
  // anew. What it made of the text is compared with what it was
  // (textEdit.ts), and the difference goes to the app.

  protected setIme(m: any) {
    const was = this.ime.on;
    this.ime.on = m.on;
    this.ime.id = m.on ? m.id : null;
    this.ime.rect = m.on ? [m.x, m.y, m.w, m.h] : null;
    const a = m.on ? m.around : null;
    this.ime.around = a ? { text: a.text, start: Math.min(a.cursor, a.anchor), end: Math.max(a.cursor, a.anchor) } : null;
    // (Said before the last edit reached the app: more is coming.)
    if (!m.on || !this.editTimer || m.edit >= this.edits) this.refillKeysink();
    this.placeKeysink();
    // On touch screens, a text field taking focus brings up the keyboard
    // (and leaving it puts away a keyboard that came up that way).
    if (m.on && !was && this.lastTouch && this.isActive) this.showKeyboard(true, true);
    else if (!m.on && was && this.vkbdAuto) this.showKeyboard(false);
  }

  /** The keysink holds what the app has around its caret, as it last said.
   * Not while composing: that would end it. */
  private refillKeysink() {
    clearTimeout(this.editTimer);
    this.editTimer = 0;
    // (Safari gives a field the focus with its selection.)
    if (this.composing || document.activeElement !== keysink()) return;
    const a = this.ime.around;
    // At the very start, Backspace may still do something (join two lines).
    this.known = !a ? { text: ' ', start: 1, end: 1 } : a.start ? a : { text: `\n${a.text}`, start: 1, end: a.end + 1 };
    fillKeysink(this.known.text, this.known.start, this.known.end);
  }

  /** The keyboard is on the keysink (again). */
  onKeysinkFocus() { this.refillKeysink(); }

  /** Give the app what changed in the keysink: typed or edited at once, being
   * composed, or what was composed. */
  private sendEdit(how: 'edited' | 'composing' | 'composed') {
    const k = keysink(), was = this.known, edit = editBetween(was, k.value);
    const at = was.start - edit.before, { text } = edit;
    const replaces = replacedBytes(was, edit), beside = !!(edit.before || edit.after);
    if (how === 'composing') {
      const chars = (to: number) => [...text.slice(0, Math.max(0, to - at))].length;
      this.send({ t: 'ime_preedit', text, cursor: [chars(k.selectionStart), chars(k.selectionEnd)], replaces, n: ++this.edits });
      // What it replaces is gone from the app's text; what's composed isn't
      // in it yet.
      this.known = { text: was.text.slice(0, at) + was.text.slice(was.end + edit.after), start: at, end: at };
      return;
    }
    // (Nothing is left of what was composed if it was cancelled: the app has
    // to hear that too.)
    if (how === 'composed' || beside && !isBackspace(was, edit)) this.send({ t: 'ime_commit', text, replaces, n: ++this.edits });
    else if (text) this.send({ t: 'text', text, n: ++this.edits });
    else if (isBackspace(was, edit)) this.tapKey(EVDEV.Backspace);
    this.known = { text: k.value, start: at + text.length, end: at + text.length };
    // The app says what its text is now, unless it had other ideas.
    clearTimeout(this.editTimer);
    this.editTimer = window.setTimeout(() => this.refillKeysink(), EDIT_ANSWER);
  }

  placeKeysink() {
    const k = keysink();
    const w = this.ime.on && this.ime.id !== null ? this.wins.get(this.ime.id) : null;
    if (!w || !w.surface || !this.ime.rect) {
      k.style.left = '-1000px';
      k.style.top = '0px';
      return;
    }
    const r = w.surface.canvas.getBoundingClientRect();
    const [x, y, , h] = this.ime.rect;
    k.style.left = `${r.left + x}px`;
    k.style.top = `${r.top + y}px`;
    k.style.height = `${Math.max(1, h)}px`;
  }

  onCompositionUpdate(e: CompositionEvent) {
    if (this.swallowText) return;
    if (!this.ime.on) {
      if (this.keyTarget) this.typeComposition(e.data || '');
      return;
    }
    // (With the app's text: once it's in the keysink, onKeysinkInput.)
    if (this.ime.around) return;
    const n = [...(e.data || '')].length;
    this.send({ t: 'ime_preedit', text: e.data || '', cursor: [n, n] });
  }

  onCompositionEnd(e: CompositionEvent) {
    this.composing = false;
    if (this.swallowText) this.composed = '';
    else if (this.ime.around) { this.sendEdit('composed'); return; }
    else if (!this.ime.on) {
      if (this.keyTarget) this.typeComposition(e.data || '');
      this.composed = '';
    } else if (e.data) this.send({ t: 'ime_commit', text: e.data });
    else this.send({ t: 'ime_preedit', text: '' });
    // Only after the event: changing the field mid-composition confuses
    // some keyboards.
    setTimeout(() => this.refillKeysink());
  }
}

/** What's on the browser's clipboard: text, the same formatted, or a picture. */
async function readClipboard(): Promise<{ text: string; html: string; png: Blob | null }> {
  if (!('ClipboardItem' in window)) return { text: await navigator.clipboard.readText(), html: '', png: null };
  const items = await navigator.clipboard.read();
  const get = async (type: string) => await items.find((i) => i.types.includes(type))?.getType(type) ?? null;
  return { text: await (await get('text/plain'))?.text() ?? '', html: await (await get('text/html'))?.text() ?? '', png: await get('image/png') };
}

// Browser clipboard writes can need a user gesture; retry on the next one.
let pendingWrite: { write: () => Promise<void>; note: string | null } | null = null;
function writeClipboard(write: () => Promise<void>, note: string | null) {
  if (!navigator.clipboard) return; // a page over HTTP
  write().then(() => { if (note) toasts.show(note, 1500); }, () => { pendingWrite = { write, note }; });
}
export function retryClipboardWrite() {
  if (!pendingWrite) return;
  const { write, note } = pendingWrite;
  pendingWrite = null;
  write().then(() => { if (note) toasts.show(note, 1500); }, () => {});
}
