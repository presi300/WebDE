// The screensaver's state (in the main script; what it shows loads with the
// first one): when it starts, what keeps it away, and coming back.
//
// It covers nothing up: the shell fades out, and the wallpaper, which is
// behind everything (Backdrop.tsx), is all that's left. It locks nothing.

import { Emitter, manager } from '@webde/client';
import { shell } from '../../shell/config';

/** The shell's fading, in ms (saver-on and saver-leaving in styles.css). */
const FADE_OUT = 1000;
const FADE_IN = 400;
/** While something keeps it away, look again at least this often, in ms: it
 * starts its whole delay after that ends. */
const KEPT_AWAY_CHECK = 30_000;
/** Right after it starts, the hand still leaving the mouse doesn't end it. */
const SETTLES = 1000;
/** Nor does a mouse nudged by less than this, in px. */
const NUDGE = 10;
/** A finger's tap comes to the page again as a mouse's click, this much
 * later at most, in ms. */
const TAP_ECHO = 400;
/** A wheel goes on turning by itself: a pause this long ends a turn, in ms. */
const WHEEL_PAUSE = 300;
/** Other tabs hear that the user is here at most this often, in ms. */
const TELL_EVERY = 5000;

/** The wallpaper moves for this long to show how fast it is, in ms. */
const PEEK = 4000;

/** What it shows, and the wallpaper's shader. */
export const loadBackdrop = () => import('./Backdrop');

class Saver extends Emitter {
  /** on: nobody's here. leaving: the shell is fading in (it can be used). */
  phase: 'off' | 'on' | 'leaving' = 'off';
  /** The shader that's drawn behind the desktop now (a wallpaper's value):
   * until then its place has a plain picture. */
  drawn: string | null = null;
  /** The wallpaper moves behind the desktop, to see how that looks. */
  peeking = false;
  private peekTimer = 0;
  /** When the user last did something, here or in another tab. */
  private last = Date.now();
  private since = 0;
  private timer = 0;

  setDrawn(value: string | null) {
    if (value === this.drawn) return;
    this.drawn = value;
    this.changed();
  }

  peek() {
    clearTimeout(this.peekTimer);
    this.peekTimer = window.setTimeout(() => { this.peeking = false; this.changed(); }, PEEK);
    if (this.peeking) return;
    this.peeking = true;
    this.changed();
  }

  async start() {
    if (this.phase === 'on') return;
    // (An update can have taken the file away: then there's none.)
    try { await loadBackdrop(); } catch { return; }
    clearTimeout(this.timer);
    this.phase = 'on';
    this.since = Date.now();
    const { classList } = document.documentElement;
    classList.remove('saver-leaving');
    classList.add('saver-on');
    // Nobody sees the windows: the sessions needn't send them.
    this.timer = window.setTimeout(() => manager.setCovered(true), FADE_OUT);
    this.changed();
  }

  wake() {
    if (this.phase !== 'on') return;
    clearTimeout(this.timer);
    manager.setCovered(false);
    this.phase = 'leaving';
    const { classList } = document.documentElement;
    classList.replace('saver-on', 'saver-leaving');
    this.timer = window.setTimeout(() => {
      classList.remove('saver-leaving');
      this.phase = 'off';
      this.changed();
    }, FADE_IN);
    this.changed();
  }

  /** Whether moving the mouse to here ends it. */
  private from: { x: number; y: number } | null = null;
  movedEnough(e: MouseEvent) {
    if (Date.now() - this.since < SETTLES) { this.from = null; return false; }
    this.from ??= { x: e.clientX, y: e.clientY };
    return Math.hypot(e.clientX - this.from.x, e.clientY - this.from.y) > NUDGE;
  }

  seen() { this.last = Date.now(); }

  private watching = false;
  /** Start it once nobody has been here for as long as Settings says. Only
   * for a page that has a wallpaper: the desktop and the login screen. */
  watch() {
    if (this.watching) return;
    this.watching = true;
    this.seen();
    let timer = 0;
    const check = () => {
      clearTimeout(timer);
      const delay = shell.get().saver.minutes * 60_000;
      if (!(delay > 0)) return; // (the setting calls again)
      const keptAway = document.hidden || this.phase !== 'off' || !!manager.active?.needsScreen;
      if (keptAway) this.seen();
      const left = this.last + delay - Date.now();
      if (left <= 0) { this.start(); this.seen(); }
      timer = window.setTimeout(check, Math.max(100, keptAway ? Math.min(delay, KEPT_AWAY_CHECK) : left <= 0 ? delay : left));
    };
    let minutes = shell.get().saver.minutes;
    shell.subscribe(() => {
      const now = shell.get().saver.minutes;
      if (now !== minutes) { minutes = now; check(); }
    });
    check();
  }
}

export const saver = new Saver();

/** Watch for the user. Before any other input listener: what ends the
 * screensaver goes to nobody else, with all that belongs to it (a key's
 * repeats and its release, a button's release and its click). */
export function installSaver() {
  const tabs = 'BroadcastChannel' in window ? new BroadcastChannel('webde.here') : null;
  let told = 0;
  const here = () => {
    saver.seen();
    if (Date.now() - told < TELL_EVERY) return;
    told = Date.now();
    tabs?.postMessage(0);
  };
  if (tabs) tabs.onmessage = () => saver.seen();

  const keys = new Set<string>();
  let press = false, wheelUntil = 0;
  const wakes = (e: Event): boolean => {
    if (saver.phase !== 'on') return false;
    switch (e.type) {
      case 'pointerdown': press = true; return true;
      case 'keydown': keys.add((e as KeyboardEvent).code); return true;
      case 'wheel': wheelUntil = Date.now() + WHEEL_PAUSE; return true;
      case 'pointermove': return saver.movedEnough(e as PointerEvent);
      default: return false;
    }
  };
  const belongs = (e: Event): boolean => {
    switch (e.type) {
      case 'keydown': return keys.has((e as KeyboardEvent).code);
      case 'keyup': return keys.delete((e as KeyboardEvent).code);
      case 'wheel':
        if (Date.now() > wheelUntil) return false;
        wheelUntil = Date.now() + WHEEL_PAUSE;
        return true;
      case 'pointermove': return false;
      case 'pointerup': case 'pointercancel':
        if (!press) return false;
        setTimeout(() => { press = false; }, (e as PointerEvent).pointerType === 'touch' ? TAP_ECHO : 0);
        return true;
      default: return press;
    }
  };
  const input = (e: Event) => {
    // (The page moving under a still mouse sends moves, too.)
    if (e.type !== 'pointermove' || (e as PointerEvent).movementX || (e as PointerEvent).movementY) here();
    const on = saver.phase === 'on';
    const woke = wakes(e);
    if (woke) saver.wake();
    if (!woke && !belongs(e) && !(on && e.type === 'pointermove')) return;
    e.stopImmediatePropagation();
    if (e.type !== 'wheel') e.preventDefault(); // (its listener is passive)
  };
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'mousedown', 'mouseup', 'click', 'auxclick', 'dblclick', 'contextmenu', 'keydown', 'keyup']) {
    window.addEventListener(type, input, { capture: true, passive: false });
  }
  window.addEventListener('wheel', input, { capture: true, passive: true });
  window.addEventListener('webde-controller', () => { here(); saver.wake(); });
  window.addEventListener('blur', () => keys.clear());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { here(); saver.wake(); } });
}
