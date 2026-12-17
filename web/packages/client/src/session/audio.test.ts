import { describe, expect, it } from 'vitest';
import { WORKLET } from './audio';

// The sound player as it runs in the audio thread, with time under the
// test's control: 128 frames each process(), 10 ms chunks as they arrive.
function player() {
  const clock = { t: 0 };
  const posted: any[] = [];
  const kinds: Record<string, any> = {};
  Object.defineProperty(globalThis, 'currentTime', { get: () => clock.t, configurable: true });
  class AudioWorkletProcessor { port = { postMessage: (m: any) => posted.push(m), onmessage: null as any }; }
  new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', WORKLET)(
    AudioWorkletProcessor, (name: string, k: any) => { kinds[name] = k; }, 48000);
  const p = new kinds['webde-player']();
  const out = [new Float32Array(128), new Float32Array(128)];
  let silent = 0, playing = false, runsOut = 0;
  // Play until `until` (s), with chunks arriving at the given times.
  const run = (until: number, arrivals: number[]) => {
    const queue = [...arrivals];
    while (clock.t < until) {
      while (queue.length && queue[0] <= clock.t) { queue.shift(); p.port.onmessage({ data: new Int16Array(960).fill(1000) }); }
      p.process([], [out]);
      const sounding = out[0][127] !== 0;
      if (playing && !sounding) runsOut++;
      if (!sounding) silent++;
      playing = sounding;
      clock.t += 128 / 48000;
    }
  };
  const chunks = (from: number, to: number, held?: [number, number]) => {
    const a: number[] = [];
    for (let t = from; t < to; t += 0.01) a.push(held && t >= held[0] && t < held[1] ? held[1] : t);
    return a;
  };
  return { p, posted, run, chunks, clock, runsOut: () => runsOut };
}

describe('sound player', () => {
  it('keeps more ahead after a stall, so the next one is ridden out', () => {
    const s = player();
    // 2 s of sound; held up 100 ms at 0.5 s (a lost packet resent).
    s.run(2, s.chunks(0, 2, [0.5, 0.6]));
    expect(s.runsOut()).toBe(1);
    expect(s.posted.at(-1).stalls).toBe(1);
    const lead = s.p.lead;
    expect(lead).toBeGreaterThan(0.1);
    // The same stall again plays through.
    s.run(4, s.chunks(2, 4, [2.5, 2.6]));
    expect(s.runsOut()).toBe(1);
    expect(s.p.lead).toBe(lead);
  });

  it("doesn't count sound that ended and started again as a stall", () => {
    const s = player();
    s.run(2, [...s.chunks(0, 0.5), ...s.chunks(0.8, 2)]);
    expect(s.posted).toEqual([]);
    expect(s.p.lead).toBe(0.04);
  });

  it('shrinks again on a calm link', () => {
    const s = player();
    s.run(1, s.chunks(0, 1, [0.3, 0.45]));
    const grown = s.p.lead;
    s.run(32, s.chunks(1, 32));
    expect(s.p.lead).toBeLessThan(grown - 0.02);
    expect(s.p.lead).toBeGreaterThanOrEqual(0.04);
  });
});
