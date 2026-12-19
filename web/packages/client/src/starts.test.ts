import { expect, it } from 'vitest';
import { watchStarts, type Start } from './starts';

/** A window whose pictures come 60 times a second in the spans `moves` (s),
 * on a screen that refreshes `hz(t)` times a second: what's told. */
function told(moves: [number, number][], hz: (t: number) => number, every = 1000 / 60) {
  const out: Start[] = [];
  let now = 0, waiting: (() => void)[] = [], refreshed = 0;
  const starts = watchStarts((s) => out.push(s), (then) => { waiting.push(then); }, () => now);
  for (let i = 0; i < 60_000; i++) {
    now = i;
    const t = now / 1000;
    if (moves.some(([from, to]) => t >= from && t < to) && Math.floor(now / every) !== Math.floor((now - 1) / every)) {
      starts.came(1);
      starts.drew(1, now - 7);
    }
    if (now - refreshed >= 1000 / hz(t)) { refreshed = now; const all = waiting; waiting = []; all.forEach((then) => then()); }
    if (now % 1000 === 0) starts.tick();
  }
  return out;
}

it('tells of a screen that is slow when a window moves again', () => {
  const [first, again, ...more] = told([[1, 10], [40, 50]], (t) => (t > 40 && t < 43 ? 5 : 60));
  expect(more).toEqual([]);
  expect(first).toMatchObject({ id: 1, rested: null });
  expect(again.rested).toBe(30);
  again.came.forEach((n) => expect(n).toBeGreaterThan(55));
  expect(again.drawn).toEqual(again.came);
  expect(again.slowest).toEqual([7, 7, 7, 7, 7, 7]);
  again.refreshes.forEach((n, second) => (second < 3 ? expect(n).toBeLessThan(8) : expect(n).toBeGreaterThan(50)));
});

it('is silent about short pauses and blinking carets', () => {
  expect(told([[1, 10], [13, 20], [24, 30]], () => 60)).toHaveLength(1);
  expect(told([[1, 59]], () => 60, 530)).toEqual([]);
});
