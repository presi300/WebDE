// Keyboard shortcuts: one registry for the shell's own actions (and, later,
// apps' global shortcuts). Keys that match are caught before the session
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
// lets different keys through.

import { activeSession } from './Session';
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
  run(ctx: ShortcutContext): void;
}

/** Keys bound to an action. */
export interface Binding {
  keys: string;
  action: string;
  command?: string;
}

const STORE = 'webde.shortcuts';

function own(): Binding[] | null {
  try {
    const v = JSON.parse(localStorage.getItem(STORE) || 'null');
    return Array.isArray(v) ? v.filter((b) => b && typeof b.keys === 'string' && typeof b.action === 'string') : null;
  } catch { return null; }
}

export const shortcuts = new (class extends Emitter {
  actions = new Map<string, ShellAction>();
  defaults: Binding[] = [];

  /** The shell's actions and its default keys. */
  define(actions: ShellAction[], defaults: Binding[]) {
    for (const a of actions) this.actions.set(a.id, a);
    this.defaults = defaults;
    this.changed();
  }

  /** This browser's keys (the defaults until changed here). */
  get bindings(): Binding[] {
    return own() ?? this.defaults;
  }

  set(list: Binding[]) {
    localStorage.setItem(STORE, JSON.stringify(list));
    this.changed();
  }

  /** Back to the shell's defaults. */
  reset() {
    localStorage.removeItem(STORE);
    this.changed();
  }

  /** Whether this browser has changed the keys. */
  get changedHere() {
    return own() !== null;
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
})();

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

const modsOf = (keys: string) => keys.split('+').filter((k) => MODS.includes(k as Mod)) as Mod[];
const isModsOnly = (keys: string) => !!keys && keys.split('+').every((k) => MODS.includes(k as Mod));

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

/** Inside a field that records keys (marked `data-key-capture`): its keys
 * are its own. */
const capturing = (e: Event) => !!(e.target as Element | null)?.closest?.('[data-key-capture]');

/** Watches the keyboard for shortcuts; before the session's own listeners,
 * which send keys to apps. */
export function installShortcuts() {
  // A modifier pressed on its own, waiting to be let go.
  let lone: string | null = null;
  window.addEventListener('keydown', (e) => {
    if (toGrab(e)) { lone = null; return; }
    if (capturing(e) || e.isComposing || e.getModifierState?.('AltGraph')) { lone = null; return; }
    const combo = comboOf(e);
    if (MOD_CODES[e.code]) { if (!e.repeat) lone = combo; return; }
    lone = null;
    const hit = find(combo, e.shiftKey);
    if (!hit) return;
    const [b, a, reverse] = hit;
    e.preventDefault();
    e.stopImmediatePropagation();
    activeSession()?.releaseKeys();
    a.run({ reverse, held: modsOf(b.keys).filter((m) => !(reverse && m === 'Shift')), command: b.command });
  }, true);
  window.addEventListener('keyup', (e) => {
    if (toGrab(e)) { lone = null; return; }
    if (!MOD_CODES[e.code] || lone === null) { lone = null; return; }
    const keys = lone;
    lone = null;
    if (capturing(e) || !isModsOnly(keys)) return;
    const hit = find(keys, false);
    if (hit) hit[1].run({ reverse: false, held: [], command: hit[0].command });
  }, true);
  window.addEventListener('pointerdown', () => { lone = null; }, true);
  window.addEventListener('blur', () => { lone = null; });
}
