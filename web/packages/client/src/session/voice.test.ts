import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Voice } from './voice';

/** An encoder that makes a packet of each chunk: its bitrate in kbit/s. */
class Encoder {
  static fails = false;
  state = 'unconfigured';
  private kbps = 0;
  constructor(private o: { output: (c: unknown) => void; error: (e: unknown) => void }) {}
  configure(c: { bitrate: number }) { this.kbps = c.bitrate / 1000; this.state = 'configured'; }
  encode() {
    if (Encoder.fails) { this.o.error(new Error('no')); return; }
    const { kbps } = this;
    this.o.output({ byteLength: 1, copyTo: (to: Uint8Array) => { to[0] = kbps; } });
  }
  close() { this.state = 'closed'; }
}

let sent: number[][];
const chunk = () => new Int16Array([1, 2]);
const push = (v: Voice, n: number) => { for (let i = 0; i < n; i++) v.push(chunk()); };

beforeEach(() => {
  sent = [];
  Encoder.fails = false;
  vi.stubGlobal('AudioEncoder', Encoder);
  vi.stubGlobal('AudioData', class { close() {} });
});
afterEach(() => vi.unstubAllGlobals());

test('Opus, with a new stream at each other bitrate, or PCM', () => {
  let bitrate: number | null = 64_000;
  const v = new Voice((m) => sent.push([...m]), () => bitrate);
  push(v, 50);
  expect(sent.slice(0, 2)).toEqual([[7, 1, 64], [7, 0, 64]]);
  bitrate = 24_000;
  push(v, 50);
  expect(sent.slice(50, 52)).toEqual([[7, 1, 24], [7, 0, 24]]);
  bitrate = null;
  push(v, 50);
  expect(sent[100]).toEqual([2, 1, 0, 2, 0]);
  expect(sent).toHaveLength(150);
});

test('PCM once encoding failed', () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  Encoder.fails = true;
  const v = new Voice((m) => sent.push([...m]), () => 64_000);
  push(v, 120);
  expect(sent).toHaveLength(119);
  expect(sent.every((m) => m[0] === 2)).toBe(true);
});
