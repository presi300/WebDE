// Whether this browser shows see-through panels. Blurring what's behind them
// is most of what drawing the shell costs a browser without a graphics card,
// so with "Automatic" one that keeps falling behind gets solid ones.

import { useLayoutEffect } from 'react';
import { Emitter, manager, toasts } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { applyTheme } from '@webde/kit';
import { KeepsUp } from '../components/saver/motion';
import { shell, type Theme } from './config';

const KEY = 'webde.panels';

/** auto: unless this browser is too slow for them. */
export type Translucent = 'auto' | 'on' | 'off';

class Panels extends Emitter {
  /** Null: nothing chosen here yet. */
  private chosen: Translucent | null = null;
  /** Automatic found this browser too slow. */
  private slow = false;

  constructor() {
    super();
    this.read();
    // (Chosen in another tab.)
    addEventListener('storage', (e) => { if (e.key === KEY) { this.read(); this.changed(); } });
  }

  private read() {
    let own: { choice?: unknown; slow?: unknown } = {};
    try { own = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { /* none */ }
    this.chosen = own.choice === 'auto' || own.choice === 'on' || own.choice === 'off' ? own.choice : null;
    this.slow = own.slow === true;
  }

  private save() {
    localStorage.setItem(KEY, JSON.stringify({ choice: this.chosen ?? undefined, slow: this.slow }));
    this.changed();
  }

  /** Until something is chosen here, `theme.blur` counts: false (chosen before
   * each browser had its own choice, or the system's default) is off. */
  choice(t: Theme): Translucent { return this.chosen ?? (t.blur ? 'auto' : 'off'); }

  /** Choosing Automatic (again) gives them another try. */
  choose(choice: Translucent) {
    this.chosen = choice;
    this.slow = false;
    this.save();
  }

  translucent(t: Theme) {
    const choice = this.choice(t);
    return choice === 'on' || (choice === 'auto' && !this.slow);
  }

  /** Solid because this browser is too slow. */
  gaveUp(t: Theme) { return this.slow && this.choice(t) === 'auto'; }

  tooSlow() {
    this.slow = true;
    this.save();
  }
}

export const panels = new Panels();

/** Put the theme on the page, with panels as this browser has them. */
export function useTheme(theme: Theme) {
  useEmitter(panels);
  const blur = panels.translucent(theme);
  useLayoutEffect(() => applyTheme({ ...theme, blur }), [theme, blur]);
}

/** This many slow moments (`KeepsUp`: two seconds each) … */
const SLOW_MOMENTS = 3;
/** … within this long (ms) make a slow browser: one that's busy for a moment,
 * starting an app say, isn't. */
const LATELY = 20_000;

/** Tells a browser that's slow from one that was busy for a moment. */
export class SlowBrowser {
  private keepsUp = new KeepsUp();
  private moments: number[] = [];

  /** A frame, `ms` after the one before. Whether it's too slow. */
  frame(now: number, ms: number): boolean {
    if (!this.keepsUp.frame(ms)) return false;
    this.moments = [...this.moments.filter((t) => now - t < LATELY), now];
    return this.moments.length >= SLOW_MOMENTS;
  }
}

/** Windows drawing this often a second keep the page busy: a video, scrolling. */
const MOVING_FPS = 10;
/** How often that's looked at, and how long a drag counts as going on after
 * the pointer last moved (ms). */
const LOOK_EVERY = 1000, DRAG_LASTS = 300;
/** How long the notice stays (ms): there's something to decide. */
const NOTICE_MS = 30_000;

/** Watch whether this browser keeps up with see-through panels. Only while
 * something moves: asking for frames all the time would keep an idle page
 * awake, and frames that nothing needs say little. */
export function watchPanels() {
  let slow = new SlowBrowser(), until = 0, last = 0, frame = 0;
  const wanted = () => {
    const t = shell.get().theme;
    // (Nothing of the shell shows over a full-screen app.)
    return !document.hidden && panels.choice(t) === 'auto' && panels.translucent(t) && !!manager.active && !manager.active.fullscreenShown;
  };
  const tick = () => {
    const now = performance.now(), ms = now - last;
    last = now;
    frame = 0;
    if (!wanted()) { slow = new SlowBrowser(); return; }
    if (slow.frame(now, ms)) {
      slow = new SlowBrowser();
      panels.tooSlow();
      toasts.show('Translucent panels were turned off because this browser couldn’t keep up.', NOTICE_MS, 'neutral', { label: 'Undo', run: () => panels.choose('on') });
      return;
    }
    if (now < until) frame = requestAnimationFrame(tick);
  };
  const moves = (ms: number) => {
    if (!wanted()) return;
    until = Math.max(until, performance.now() + ms);
    if (frame) return;
    last = performance.now();
    frame = requestAnimationFrame(tick);
  };
  setInterval(() => { if ((manager.active?.stats.fps ?? 0) >= MOVING_FPS) moves(LOOK_EVERY * 1.5); }, LOOK_EVERY);
  addEventListener('pointermove', (e) => { if (e.buttons) moves(DRAG_LASTS); }, { capture: true, passive: true });
}
