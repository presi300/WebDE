// How the network worker shows video (its `pace`), with a screen, a decoder
// and a clock of the test's own.

/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest';
import SOURCE from './net-worker.js?raw';

const REFRESH = 1000 / 60, SECONDS = 10;

/** Play `SECONDS` of 60 pictures a second, each coming as late as `late`
 * says (ms): what the screen showed at each refresh, after the first two
 * seconds, and how long each had waited since it came. */
function play(late: (i: number) => number) {
  let now = 0, onScreen = -1, refresh = () => {};
  const came = new Map<number, number>();
  const ctx = { drawImage: (f: { timestamp: number }) => { onScreen = f.timestamp; } };
  const scope = {
    self: { postMessage() {} }, WebSocket: { OPEN: 1 },
    performance: { now: () => now },
    requestAnimationFrame: (f: () => void) => { refresh = f; },
    setInterval() {}, setTimeout: () => 0, clearTimeout() {},
    VideoDecoder: undefined,
  };
  // The worker with those in place of the browser's.
  const { newWin, wins, pace } = new Function(...Object.keys(scope), `${SOURCE}; return { newWin, wins, pace };`)(...Object.values(scope));
  const w = newWin({ width: 100, height: 100, getContext: () => ctx, addEventListener() {} });
  wins.set(w.id = 1, w);

  // (Half a refresh from the screen's, in order, as a connection has them.)
  let last = 0;
  const pictures = Array.from({ length: 60 * SECONDS }, (_, i) => ({ i, at: last = Math.max(last, (i + 0.5) * REFRESH + late(i)) }));
  const seen: number[] = [], waited: number[] = [];
  for (let r = 1; r < 60 * SECONDS; r++) {
    while (pictures.length && pictures[0].at < r * REFRESH) {
      const { i, at } = pictures.shift()!;
      now = at;
      came.set(i, at);
      pace(w, { frame: { timestamp: i, displayWidth: 100, displayHeight: 100, close() {} }, arrived: at });
    }
    // The screen shows what's drawn, then the worker draws for the next.
    now = r * REFRESH;
    if (r > 120) { seen.push(onScreen); waited.push(now - came.get(onScreen)!); }
    const next = refresh;
    refresh = () => {};
    next();
  }
  return { fresh: new Set(seen).size / seen.length, waited: waited.reduce((a, b) => a + b) / waited.length, inOrder: seen.every((p, i) => !i || p >= seen[i - 1]) };
}

describe('video pictures', () => {
  it('are drawn as they come on an even connection', () => {
    const { fresh, waited } = play(() => 0);
    expect(fresh).toBe(1);
    expect(waited).toBeLessThan(REFRESH);
  });
  it('are each shown though they come in bunches', () => {
    // Two at a time: without pacing, half are never seen.
    const { fresh, waited, inOrder } = play((i) => (i % 2 ? 0 : REFRESH));
    expect(fresh).toBeGreaterThan(0.95);
    expect(inOrder).toBe(true);
    expect(waited).toBeLessThan(3 * REFRESH);
  });
  it('don’t stay late when it evens out', () => {
    const { waited } = play((i) => (i < 180 && i % 2 === 0 ? REFRESH : 0));
    expect(waited).toBeLessThan(1.3 * REFRESH);
  });
});
