// Keyboard settings of this browser, and macOS shortcuts.
//
// On a Mac, Command does what Ctrl does on Linux (copy, paste, save…), so
// by default it's sent to apps as Ctrl, and the macOS text-editing keys
// (Cmd/Option + arrows, Backspace) become their Linux equivalents.
// Terminals take Ctrl+Shift for their shortcuts (Ctrl+C interrupts), so
// Cmd+letter is Ctrl+Shift+letter there; the Control key stays Ctrl.

import { EVDEV } from './evdev';
import { Emitter } from '../store';
import { serverSettings } from './prefs';

/** What the Command (⌘) key is: Ctrl, Mac-style, or Super (as is). */
export type CmdKey = 'ctrl' | 'super';

export interface KeyPrefs {
  cmd: CmdKey;
}

const KEY = 'webde.keys';

export const isMac = (() => {
  const p = (navigator as any).userAgentData?.platform || navigator.platform || '';
  return /mac/i.test(p) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints === 0);
})();

/** This browser's choices; the rest follows the server's defaults. */
function ownKeyPrefs(): Partial<KeyPrefs> {
  try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; }
}

class KeyPrefsStore extends Emitter {
  get value(): KeyPrefs {
    const server = serverSettings()?.browser.command_key;
    const fallback: CmdKey = server && server !== 'auto' ? server : isMac ? 'ctrl' : 'super';
    return { cmd: fallback, ...ownKeyPrefs() };
  }
  set(p: Partial<KeyPrefs>) {
    localStorage.setItem(KEY, JSON.stringify({ ...ownKeyPrefs(), ...p }));
    this.changed();
  }
}
export const keyPrefs = new KeyPrefsStore();

/** Command acts as Ctrl (and the other macOS shortcuts apply). */
export const macShortcuts = () => isMac && keyPrefs.value.cmd === 'ctrl';

const CTRL = EVDEV.ControlLeft, SHIFT = EVDEV.ShiftLeft;

/** The code sent for a physical key (Command → Ctrl when Mac-style). */
export function sentCode(code: number) {
  if (macShortcuts()) {
    if (code === EVDEV.MetaLeft) return EVDEV.ControlLeft;
    if (code === EVDEV.MetaRight) return EVDEV.ControlRight;
  }
  return code;
}

const TERMINALS = /^(foot|footclient|kitty|alacritty|org\.wezfurlong\.wezterm|wezterm|org\.gnome\.console|kgx|gnome-terminal(-server)?|org\.gnome\.terminal|org\.gnome\.ptyxis|ptyxis|konsole|org\.kde\.konsole|xterm|uxterm|urxvt|rxvt|xfce4-terminal|tilix|com\.gexperts\.tilix|terminator|st(-256color)?|ghostty|com\.mitchellh\.ghostty|qterminal|lxterminal|sakura|terminology|io\.elementary\.terminal|blackbox|com\.raggesilver\.blackbox|warp|tabby|hyper)$/i;

export const isTerminal = (appId?: string) => !!appId && TERMINALS.test(appId);

/** A shortcut to send instead of a key pressed with Command or Option:
 * `mods` held for `keys` (tapped in turn); `lift` are modifiers the user
 * holds that must be let go meanwhile (they're sent as something else). */
export interface Shortcut { mods: number[]; keys: number[]; lift: 'cmd' | 'alt' | null }

/** The macOS meaning of a key pressed with Command or Option, in Linux
 * terms. Null: Cmd+key is just Ctrl+key (Command is already sent as Ctrl). */
export function macShortcut(e: KeyboardEvent, appId?: string): Shortcut | null {
  if (!macShortcuts()) return null;
  const k = EVDEV;
  const cmd = e.metaKey && !e.ctrlKey, opt = e.altKey && !e.metaKey && !e.ctrlKey;
  if (cmd) {
    switch (e.code) {
      case 'ArrowLeft': return { mods: [], keys: [k.Home], lift: 'cmd' };
      case 'ArrowRight': return { mods: [], keys: [k.End], lift: 'cmd' };
      case 'ArrowUp': return { mods: [CTRL], keys: [k.Home], lift: 'cmd' };
      case 'ArrowDown': return { mods: [CTRL], keys: [k.End], lift: 'cmd' };
    }
    if (!e.altKey && !e.shiftKey) {
      // Delete to the start / end of the line.
      if (e.code === 'Backspace') return { mods: [SHIFT], keys: [k.Home, k.Backspace], lift: 'cmd' };
      if (e.code === 'Delete') return { mods: [SHIFT], keys: [k.End, k.Delete], lift: 'cmd' };
    }
    // Terminal shortcuts are Ctrl+Shift+letter (Cmd+C copies, not ^C).
    if (isTerminal(appId) && /^Key[A-Z]$/.test(e.code) && !e.shiftKey && !e.altKey) {
      return { mods: [CTRL, SHIFT], keys: [k[e.code]], lift: 'cmd' };
    }
    return null;
  }
  if (opt) {
    // Option moves and deletes by word.
    switch (e.code) {
      case 'ArrowLeft': return { mods: [CTRL], keys: [k.ArrowLeft], lift: 'alt' };
      case 'ArrowRight': return { mods: [CTRL], keys: [k.ArrowRight], lift: 'alt' };
      case 'Backspace': return { mods: [CTRL], keys: [k.Backspace], lift: 'alt' };
      case 'Delete': return { mods: [CTRL], keys: [k.Delete], lift: 'alt' };
    }
  }
  return null;
}
