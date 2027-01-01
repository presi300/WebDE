// Keyboard shortcuts: one registry for the shell's own actions and apps'
// global shortcuts (the GlobalShortcuts portal: the session keeps their
// keys, `Session.appShortcuts`; the shell's come first). Keys that match are caught before the session
// sends them to the focused app; the app gets back any keys it already had
// (Alt, for Alt+Tab), so nothing stays held there.
//
// Keys are written as modifiers and the physical key's `KeyboardEvent.code`,
// "Alt+Backquote", so they stay the same key on any keyboard layout. A
// modifier on its own ("Super") fires when it's let go with nothing pressed
// in between, and still reaches the app.
//
// The shell supplies its actions and default keys (`shortcuts.define`);
// which keys this browser uses is kept here, per browser, as each browser
// lets different keys through. A changed list is kept whole, so the
// defaults it has been offered are kept too: ones the shell gains later are
// added to it, and ones removed here stay removed. (Moving a list between
// browsers: shortcutFile.ts.)

import { activeSession, type Session } from './Session';
import { Emitter } from '../store';
import { isMac } from './keys';

export type Mod = 'Ctrl' | 'Alt' | 'Shift' | 'Super';
const MODS: Mod[] = ['Ctrl', 'Alt', 'Shift', 'Super'];
const MOD_CODES: Record<string, Mod> = {
  ControlLeft: 'Ctrl', ControlRight: 'Ctrl', AltLeft: 'Alt', AltRight: 'Alt', ShiftLeft: 'Shift', ShiftRight: 'Shift',
  MetaLeft: 'Super', MetaRight: 'Super', OSLeft: 'Super', OSRight: 'Super',
};

/** What an action gets when its keys are pressed. */
export interface ShortcutContext {
  /** Shift was held as well (a `reversible` action goes backwards). */
  reverse: boolean;
  /** The binding's modifiers: still held while the action runs (a window
   * switcher stays open until they're let go). */
  held: Mod[];
  /** The command of a binding to an action that `takesCommand`. */
  command?: string;
  /** The whole binding (or sequence step) that ran it. */
  binding: Binding;
}

/** Something the shell does on a key. */
export interface ShellAction {
  id: string;
  /** What it does, for the settings ("Switch windows"). */
  label: string;
  /** Shift with its keys runs it backwards. */
  reversible?: boolean;
  /** Its binding carries a command line (start this). */
  takesCommand?: boolean;
  /** A multibind: its keys run every binding on them, and every app's own
   * shortcut on them (held while they're held), not only the first. */
  sharesKeys?: boolean;
  /** Runs again and again while its keys are held. Others run once, however
   * long they're held. */
  repeats?: boolean;
  run(ctx: ShortcutContext): void | Promise<void>;
}

/** One step of a sequence: an action with its own fields, or a wait. */
export interface Step {
  /** An action's id, or "wait". */
  action: string;
  command?: string;
  app?: string;
  send?: string;
  /** For "wait": how long, in ms. */
  ms?: number;
  /** For a multibind's step: its `id`. */
  ref?: string;
}

/** Keys bound to an action, with what that action needs: a command line,
 * an app and the keys to send it, a sequence's steps. */
export interface Binding {
  keys: string;
  action: string;
  /** What people call it ("Meeting mode"); the action's label otherwise. */
  name?: string;
  command?: string;
  /** For sending keys: the app (its id) and the keys ("Ctrl+Shift+KeyM"). */
  app?: string;
  send?: string;
  steps?: Step[];
  /** Shown when it runs (a multibind's, a sequence's). */
  notify?: string;
  /** A multibind's, for sequences to name it by. */
  id?: string;
}

const STORE = 'webde.shortcuts';
/** The defaults this browser's changed list has been offered (`defaultId`). */
const OFFERED_STORE = 'webde.shortcuts.offered';

/** Names a default among those offered: new keys for an old action count as
 * a new one. */
const defaultId = (b: Binding) => `${b.keys} ${b.action}`;

function offered(): string[] | null {
  try {
    const v = JSON.parse(localStorage.getItem(OFFERED_STORE) || 'null');
    return Array.isArray(v) ? v.filter((id) => typeof id === 'string') : null;
  } catch { return null; }
}

function own(): Binding[] | null {
  try {
    const v = JSON.parse(localStorage.getItem(STORE) || 'null');
    return Array.isArray(v) ? v.filter((b) => b && typeof b.keys === 'string' && typeof b.action === 'string') : null;
  } catch { return null; }
}

class Shortcuts extends Emitter {
  actions = new Map<string, ShellAction>();
  defaults: Binding[] = [];

  /** The shell's actions and its default keys. A changed list gets the
   * defaults it hasn't been offered. `unseen`: the actions whose defaults
   * are newer than the record of what was offered, so a list without that
   * record gets them too. */
  define(actions: ShellAction[], defaults: Binding[], unseen: string[] = []) {
    for (const a of actions) this.actions.set(a.id, a);
    this.defaults = defaults;
    if (own()) this.offer(offered() ?? defaults.filter((b) => !unseen.includes(b.action)).map(defaultId));
    this.changed();
  }

  /** This browser's keys (the defaults until changed here). */
  get bindings(): Binding[] {
    return own() ?? this.defaults;
  }

  /** The defaults `bindings` has been offered: goes with a list that's
   * moved to another browser, whose shell may have more. */
  get offered(): string[] {
    return [...new Set([...(own() && offered()) || [], ...this.defaults.map(defaultId)])];
  }

  /** Change this browser's keys. `seen`: the defaults the list has been
   * offered, when it comes from elsewhere; it gets the others. */
  set(list: Binding[], seen = this.offered) {
    localStorage.setItem(STORE, JSON.stringify(list));
    this.offer(seen);
    this.changed();
  }

  /** Adds the defaults not in `seen` to this browser's list, except where
   * it already uses the keys, or has the action on keys of its own. */
  private offer(seen: string[]) {
    const list = own() ?? [];
    const added = this.defaults.filter((d) => !seen.includes(defaultId(d)) && !list.some((b) => b.keys === d.keys || b.action === d.action));
    if (added.length) localStorage.setItem(STORE, JSON.stringify([...list, ...added]));
    localStorage.setItem(OFFERED_STORE, JSON.stringify([...new Set([...seen, ...this.defaults.map(defaultId)])]));
  }

  /** Back to the shell's defaults. */
  reset() {
    localStorage.removeItem(STORE);
    localStorage.removeItem(OFFERED_STORE);
    this.changed();
  }

  /** Whether this browser has changed the keys. */
  get changedHere() {
    return own() !== null;
  }

  /** What a multibind's keys do, without the keys: every binding on them
   * runs, and apps' own shortcuts on them are pressed and let go. */
  trigger(keys: string) {
    for (const x of appsOn(keys)) { x.s.appShortcutPressed(x.app, x.id, true); x.s.appShortcutPressed(x.app, x.id, false); }
    runAll(keys, []);
  }

  /** The action these keys run, if any (and whether backwards). */
  match(e: KeyboardEvent): { action: string; reverse: boolean } | null {
    const hit = find(comboOf(e), e.shiftKey);
    return hit && { action: hit[1].id, reverse: hit[2] };
  }

  /** Every key press and release goes to `fn`, and nowhere else, until the
   * returned function is called: a window switcher, open while its keys
   * are held. */
  grab(fn: (e: KeyboardEvent) => void): () => void {
    grabbed = fn;
    return () => { if (grabbed === fn) grabbed = null; };
  }
}
export const shortcuts = new Shortcuts();

let grabbed: ((e: KeyboardEvent) => void) | null = null;

/** While grabbed, the page and the apps see no keys. */
function toGrab(e: KeyboardEvent): boolean {
  if (!grabbed) return false;
  e.preventDefault();
  e.stopImmediatePropagation();
  grabbed(e);
  return true;
}

/** The keys of a key press ("Ctrl+Shift+KeyT"); a modifier pressed on its
 * own gives the modifiers held ("Super"). */
export function comboOf(e: KeyboardEvent): string {
  const mods = new Set<Mod>();
  if (e.ctrlKey) mods.add('Ctrl');
  if (e.altKey) mods.add('Alt');
  if (e.shiftKey) mods.add('Shift');
  if (e.metaKey) mods.add('Super');
  const own = MOD_CODES[e.code];
  if (own) mods.add(own);
  const list = MODS.filter((m) => mods.has(m));
  return own ? list.join('+') : [...list, e.code].join('+');
}

const LABELS: Record<string, string> = {
  Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'",
  Comma: ',', Period: '.', Slash: '/', Space: 'Space', Escape: 'Esc', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
  PageUp: 'Page Up', PageDown: 'Page Down', PrintScreen: 'Print Screen', IntlBackslash: '<', ContextMenu: 'Menu',
};

/** Each key of a combination as people name it: ["Alt", "`"]. On a Mac,
 * Super is Command and Alt is Option (the kit's `Kbd` shows their signs). */
export function keyNames(keys: string): string[] {
  return keys.split('+').filter(Boolean).map((k) => {
    if (k === 'Super') return isMac ? 'Cmd' : 'Super';
    if (k === 'Alt') return isMac ? 'Option' : 'Alt';
    if (MODS.includes(k as Mod)) return k;
    if (LABELS[k]) return LABELS[k];
    if (/^Key[A-Z]$/.test(k)) return k.slice(3);
    if (/^Digit\d$/.test(k)) return k.slice(5);
    if (/^Numpad/.test(k)) return `Num ${k.slice(6)}`;
    return k;
  });
}

const MOD_KEY: Record<Mod, string> = { Ctrl: 'ControlLeft', Alt: 'AltLeft', Shift: 'ShiftLeft', Super: 'MetaLeft' };

/** Keys ("Ctrl+Shift+KeyM") as the key codes to press, modifiers first
 * (`KeyboardEvent.code`s); empty when there's no key to press. */
export function keyCodes(keys: string): string[] {
  return keys.split('+').filter(Boolean).map((k) => MOD_KEY[k as Mod] ?? k);
}

const XDG_MODS: Record<string, Mod> = { CTRL: 'Ctrl', CONTROL: 'Ctrl', ALT: 'Alt', SHIFT: 'Shift', LOGO: 'Super', SUPER: 'Super', META: 'Super' };
const XDG_KEYS: Record<string, string> = {
  Return: 'Enter', KP_Enter: 'NumpadEnter', space: 'Space', Escape: 'Escape', Tab: 'Tab', BackSpace: 'Backspace', Delete: 'Delete', Insert: 'Insert',
  Home: 'Home', End: 'End', Page_Up: 'PageUp', Prior: 'PageUp', Page_Down: 'PageDown', Next: 'PageDown', Left: 'ArrowLeft', Right: 'ArrowRight',
  Up: 'ArrowUp', Down: 'ArrowDown', Print: 'PrintScreen', Pause: 'Pause', Menu: 'ContextMenu', minus: 'Minus', equal: 'Equal', comma: 'Comma',
  period: 'Period', slash: 'Slash', backslash: 'Backslash', semicolon: 'Semicolon', apostrophe: 'Quote', grave: 'Backquote',
  bracketleft: 'BracketLeft', bracketright: 'BracketRight',
};

/** An app's suggested keys, as the XDG shortcuts spec writes them
 * ("CTRL+ALT+t", "LOGO+F1"), in the shell's terms ("Ctrl+Alt+KeyT");
 * "" when they can't be (an unknown key, or no key at all). */
export function fromXdgTrigger(t: string): string {
  const parts = t.split('+').map((p) => p.trim()).filter(Boolean);
  const key = parts.pop();
  if (!key) return '';
  const mods = new Set<Mod>();
  for (const p of parts) {
    const m = XDG_MODS[p.toUpperCase()];
    if (m) mods.add(m);
    else if (p.toUpperCase() !== 'NUM') return '';
  }
  let code = XDG_KEYS[key] ?? '';
  if (!code && /^[a-z]$/i.test(key)) code = `Key${key.toUpperCase()}`;
  else if (!code && /^[0-9]$/.test(key)) code = `Digit${key}`;
  else if (!code && /^F([1-9]|1[0-9]|2[0-4])$/.test(key)) code = key;
  if (!code) return '';
  return [...MODS.filter((m) => mods.has(m)), code].join('+');
}

/** Whether these keys can start an app's shortcut: a key, not modifiers
 * alone (they'd go off whenever the modifier is pressed for anything). */
export const canBeAppShortcut = (keys: string) => !!keys && !isModsOnly(keys);

const modsOf = (keys: string) => keys.split('+').filter((k) => MODS.includes(k as Mod)) as Mod[];
const isModsOnly = (keys: string) => !!keys && keys.split('+').every((k) => MODS.includes(k as Mod));

/** Whether a multibind has these keys. */
function shared(combo: string): boolean {
  return shortcuts.bindings.some((b) => b.keys === combo && shortcuts.actions.get(b.action)?.sharesKeys);
}

/** Every app's own shortcut on these keys, in the session in front. */
function appsOn(combo: string): { s: Session; app: string; id: string }[] {
  const s = activeSession();
  if (!s || !canBeAppShortcut(combo)) return [];
  return s.appShortcuts.flatMap((a) => a.shortcuts.filter((x) => x.active && x.keys === combo).map((x) => ({ s, app: a.app, id: x.id })));
}

/** Runs every binding on these keys (a multibind's), in their order. */
function runAll(combo: string, held: Mod[]) {
  for (const b of shortcuts.bindings) {
    const a = shortcuts.actions.get(b.action);
    if (a && b.keys === combo) void a.run({ reverse: false, held, command: b.command, binding: b });
  }
}

/** The binding for these keys: exactly, or (Shift held) a reversible
 * action's without Shift. */
function find(combo: string, shift: boolean): [Binding, ShellAction, boolean] | null {
  const list = shortcuts.bindings;
  for (const b of list) {
    const a = shortcuts.actions.get(b.action);
    if (a && b.keys === combo) return [b, a, false];
  }
  if (!shift) return null;
  const plain = combo.split('+').filter((k) => k !== 'Shift').join('+');
  for (const b of list) {
    const a = shortcuts.actions.get(b.action);
    if (a?.reversible && b.keys === plain) return [b, a, true];
  }
  return null;
}

/** The app's shortcut for these keys, in the session in front. */
function findApp(combo: string): { s: Session; app: string; id: string } | null {
  const s = activeSession();
  if (!s || !canBeAppShortcut(combo)) return null;
  for (const a of s.appShortcuts) {
    for (const x of a.shortcuts) if (x.active && x.keys === combo) return { s, app: a.app, id: x.id };
  }
  return null;
}

/** Apps' shortcuts held down (one, or a multibind's): let go with their
 * key. */
let appHeld: { code: string; list: { s: Session; app: string; id: string }[] } | null = null;

function letGoApp() {
  if (!appHeld) return;
  const h = appHeld;
  appHeld = null;
  for (const x of h.list) x.s.appShortcutPressed(x.app, x.id, false);
}

function holdApps(code: string, list: { s: Session; app: string; id: string }[]) {
  letGoApp();
  if (!list.length) return;
  appHeld = { code, list };
  for (const x of list) x.s.appShortcutPressed(x.app, x.id, true);
}

/** A key typed with AltGr (an @), not a shortcut. Not asked on a Mac: it
 * has no AltGr, and Firefox calls Option that, so no shortcut with Option
 * worked there. */
const typedWithAltGr = (e: KeyboardEvent) => !isMac && !!e.getModifierState?.('AltGraph');

const swallow = (e: KeyboardEvent) => { e.preventDefault(); e.stopImmediatePropagation(); };

/** Inside a field that records keys (marked `data-key-capture`): its keys
 * are its own. */
const capturing = (e: Event) => !!(e.target as Element | null)?.closest?.('[data-key-capture]');

/** Watches the keyboard for shortcuts; before the session's own listeners,
 * which send keys to apps. */
export function installShortcuts() {
  // A modifier pressed on its own, waiting to be let go.
  let lone: string | null = null;
  let printDown = false;
  window.addEventListener('keydown', (e) => {
    if (e.code === 'PrintScreen') {
      printDown = true;
      // Held down, it's still one screenshot.
      if (e.repeat) { swallow(e); return; }
    }
    if (toGrab(e)) { lone = null; return; }
    if (capturing(e) || e.isComposing || typedWithAltGr(e)) { lone = null; return; }
    const combo = comboOf(e);
    if (MOD_CODES[e.code]) { if (!e.repeat) lone = combo; return; }
    lone = null;
    // An app's shortcut held: its key repeating.
    if (appHeld && e.code === appHeld.code) { swallow(e); return; }
    if (shared(combo)) {
      swallow(e);
      if (e.repeat) return;
      activeSession()?.releaseKeys();
      holdApps(e.code, appsOn(combo));
      runAll(combo, modsOf(combo));
      return;
    }
    const hit = find(combo, e.shiftKey);
    if (!hit) {
      const app = findApp(combo);
      if (!app) return;
      swallow(e);
      app.s.releaseKeys();
      holdApps(e.code, [app]);
      return;
    }
    const [b, a, reverse] = hit;
    swallow(e);
    if (e.repeat && !a.repeats) return;
    activeSession()?.releaseKeys();
    a.run({ reverse, held: modsOf(b.keys).filter((m) => !(reverse && m === 'Shift')), command: b.command, binding: b });
  }, true);
  window.addEventListener('keyup', (e) => {
    if (e.code === 'PrintScreen') {
      // Windows keeps Print Screen's press to itself: browsers there only
      // see it let go. The press it lacks comes first, then.
      const { code, key, ctrlKey, altKey, shiftKey, metaKey } = e;
      if (!printDown) (e.target ?? window).dispatchEvent(new KeyboardEvent('keydown', { code, key, ctrlKey, altKey, shiftKey, metaKey, bubbles: true, cancelable: true }));
      printDown = false;
    }
    if (toGrab(e)) { lone = null; return; }
    if (appHeld && e.code === appHeld.code) { swallow(e); lone = null; letGoApp(); return; }
    if (!MOD_CODES[e.code] || lone === null) { lone = null; return; }
    const keys = lone;
    lone = null;
    if (capturing(e) || !isModsOnly(keys)) return;
    if (shared(keys)) { runAll(keys, []); return; }
    const hit = find(keys, false);
    if (hit) hit[1].run({ reverse: false, held: [], command: hit[0].command, binding: hit[0] });
  }, true);
  window.addEventListener('pointerdown', () => { lone = null; }, true);
  window.addEventListener('blur', () => { lone = null; printDown = false; letGoApp(); });
}
