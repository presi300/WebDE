// Timers' endings: each running timer widget, wherever it is, says so when
// it's done, whether or not it can be seen.

import { toasts } from '@webde/client';
import { shell } from '../../shell/config';

/** One that ended longer ago than this (the page wasn't open) isn't news. */
const STILL_NEWS_MS = 15_000;
/** How long the message stays: it's looked up at from something else. */
const SHOWN_MS = 15_000;

/** A timer's settings until it's given others. */
export const TIMER = { minutes: 25, label: 'Focus' };

export const minutes = (n: number) => `${n} minute${n === 1 ? '' : 's'}`;

export function watchTimers() {
  let waiting = 0;
  const said = new Set<string>();
  const look = () => {
    clearTimeout(waiting);
    const now = Date.now();
    let next = Infinity;
    const { desktop, overlay } = shell.get();
    for (const w of [...desktop.widgets, ...overlay.widgets]) {
      const props = { ...TIMER, ...w.props } as typeof TIMER & { endsAt?: number };
      const end = w.type === 'timer' ? Number(props.endsAt) : 0;
      if (!end) continue;
      if (end > now) { next = Math.min(next, end); continue; }
      const key = `${w.id} ${end}`;
      if (said.has(key)) continue;
      said.add(key);
      if (now - end < STILL_NEWS_MS) toasts.show(`Time’s up: ${props.label}, ${minutes(props.minutes)}.`, SHOWN_MS);
    }
    // (A timer holds no longer than about 24 days: those look again.)
    if (next !== Infinity) waiting = window.setTimeout(look, Math.min(next - now + 20, 2 ** 31 - 1));
  };
  look();
  return shell.subscribe(look);
}
