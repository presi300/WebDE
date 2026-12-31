// How the network worker shows video (its `pace`) and enlarges games
// (`enlarge`), with a screen, a decoder and a clock of the test's own.

/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest';
import SOURCE from './net-worker.js?raw';
import { AVC, HEV, decodes } from './codecs';
import { watchStarts } from './starts';

const REFRESH = 1000 / 60, SECONDS = 10;

/** The worker, with those in place of the browser's, and what's asked for of
 * its insides. */
function worker(scope: Record<string, unknown>, ...names: string[]) {
  const all = {
    self: { postMessage() {} }, WebSocket: { OPEN: 1 },
    setInterval() {}, setTimeout: () => 0, clearTimeout() {},
    VideoDecoder: undefined, createEnlarger: () => null, AVC, HEV, decodes, watchStarts,
    ...scope,
  };
  return new Function(...Object.keys(all), `${SOURCE.replace(/^import .*$/gm, '')}; return { ${names} };`)(...Object.values(all));
}

/** Play `SECONDS` of 60 pictures a second, each coming as late as `late`
 * says (ms): what the screen showed at each refresh, after the first two
 * seconds, and how long each had waited since it came. */
function play(late: (i: number) => number) {
  let now = 0, onScreen = -1, refresh = () => {};
  const came = new Map<number, number>();
  const ctx = { drawImage: (f: { timestamp: number }) => { onScreen = f.timestamp; } };
  const { newWin, wins, pace } = worker({
    performance: { now: () => now },
    requestAnimationFrame: (f: () => void) => { refresh = f; },
  }, 'newWin', 'wins', 'pace');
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

/** Three seconds of 30 pictures a second, sent evenly, to a browser that
 * gets round to things every `turn` ms (`late`: the connection brings them in
 * pairs instead): what the page counts. */
function count(turn: number, late = false) {
  let now = 0, refresh = () => {};
  const { newWin, wins, noteDraw, shown } = worker({
    performance: { now: () => now },
    requestAnimationFrame: (f: () => void) => { refresh = f; },
  }, 'newWin', 'wins', 'noteDraw', 'shown');
  const w = newWin({ width: 100, height: 100, getContext: () => ({ drawImage() {} }), addEventListener() {} });
  wins.set(w.id = 1, w);
  const due = Array.from({ length: 150 }, (_, i) => (late ? Math.floor(i / 2) * 2 + 2 : i) * (1000 / 30));
  for (now = 0; now < 5000; now += turn) {
    const next = refresh;
    refresh = () => {};
    next();
    while (due.length && due[0] <= now) { due.shift(); now += 0.5; noteDraw(w, now); }
  }
  return shown as { skipped: number; bunched: number };
}

describe('pictures never seen', () => {
  it('came bunched up, if the screen refreshed in time', () => {
    const { skipped, bunched } = count(REFRESH, true);
    expect(skipped).toBeGreaterThan(20);
    expect(bunched).toBeGreaterThan(skipped / 2);
  });
  it('are the browser’s doing, if it was held up itself', () => {
    const { skipped, bunched } = count(90);
    expect(skipped).toBeGreaterThan(20);
    expect(bunched).toBeLessThan(skipped / 4);
  });
});

/** A window of 640 × 400 whose picture comes as video, a GPU that takes
 * `takes` ms to enlarge it (and 20 to say so), and what the page's canvas shows. */
function game(takes: number) {
  let now = 0, enlarged = 0;
  class Canvas {
    from: unknown = null; // what was drawn on it last
    constructor(public width: number, public height: number) {}
    getContext() { return { drawImage: (from: unknown) => { this.from = from; } }; }
    addEventListener() {}
  }
  const self: any = { postMessage() {} };
  const big = { name: 'enlarged' };
  const { newWin, wins, drawVideo, drawn } = worker({
    self, OffscreenCanvas: Canvas,
    performance: { now: () => now },
    requestAnimationFrame() {},
    createEnlarger: () => ({ draw() { now += takes; enlarged++; return big; }, finish() { now += 20; } }),
  }, 'newWin', 'wins', 'drawVideo', 'drawn');
  const canvas = new Canvas(640, 400), w = newWin(canvas);
  wins.set(w.id = 1, w);
  const picture = { name: 'a picture', displayWidth: 640, displayHeight: 400, timestamp: 0, close() {} };
  return {
    canvas, drawn: () => drawn(w),
    tell: (m: object) => self.onmessage({ data: { id: 1, ...m } }),
    play(pictures: number) {
      for (let i = 0; i < pictures; i++) { now += REFRESH; drawVideo(w, { frame: picture, arrived: now }); }
    },
    shows: () => ({ size: [canvas.width, canvas.height], enlarged: canvas.from === big }),
    trials: () => enlarged,
  };
}
const AS_IT_CAME = { size: [640, 400], enlarged: false }, ENLARGED = { size: [1280, 800], enlarged: true };

describe('a full-screen game with fewer pixels than the screen', () => {
  it('is enlarged once it has moved for a while, and until it leaves full screen', () => {
    const g = game(1);
    g.play(1000);
    expect(g.shows()).toEqual(AS_IT_CAME);
    g.tell({ t: 'fills', w: 1280, h: 800 });
    g.play(60);
    expect(g.shows()).toEqual(AS_IT_CAME);
    g.play(200);
    expect(g.shows()).toEqual(ENLARGED);
    g.drawn(); // a still picture
    expect(g.shows()).toEqual(ENLARGED);
    g.tell({ t: 'fills', w: 0, h: 0 });
    expect(g.shows()).toEqual(AS_IT_CAME);
  });
  it('follows the screen', () => {
    const g = game(1);
    g.tell({ t: 'fills', w: 1280, h: 800 });
    g.play(200);
    g.tell({ t: 'fills', w: 1920, h: 1200 });
    expect(g.shows()).toEqual({ size: [1920, 1200], enlarged: true });
    g.tell({ t: 'fills', w: 650, h: 406 });
    expect(g.shows()).toEqual(AS_IT_CAME);
  });
  it('is left to the browser when Settings say so', () => {
    const g = game(1);
    g.tell({ t: 'fills', w: 1280, h: 800 });
    g.play(200);
    g.tell({ t: 'sharp', on: false });
    expect(g.shows()).toEqual(AS_IT_CAME);
    g.play(200);
    expect(g.shows()).toEqual(AS_IT_CAME);
    g.tell({ t: 'sharp', on: true });
    expect(g.shows()).toEqual(ENLARGED);
  });
  it('is left to the browser if the GPU is too slow, tried a few times', () => {
    const g = game(9);
    g.tell({ t: 'fills', w: 1280, h: 800 });
    g.play(60 * 60);
    expect(g.shows()).toEqual(AS_IT_CAME);
    expect(g.trials()).toBe(3 * (1 + 3 * (1 + 6)));
  });
});

describe('a window that moves only in parts', () => {
  /** What's done to the window's canvas for each video picture: "picture" is
   * one straight from the decoder, "copy" a part of one. */
  function play(...parts: (number[][] | null | undefined)[]) {
    const done: string[] = [];
    const ctx = new Proxy({}, {
      get: (_, name: string) => (...[from, ...args]: unknown[]) => {
        done.push(name !== 'drawImage' ? `${name} ${[from, ...args]}` : from instanceof Canvas ? `copy ${args}` : 'picture');
      },
      set: () => true,
    });
    class Canvas {
      constructor(public width: number, public height: number) {}
      getContext() { return { canvas: this, drawImage() {} }; }
    }
    const sockets: any[] = [], decoders: any[] = [];
    class Socket { static OPEN = 1; readyState = 1; send() {} constructor() { sockets.push(this); } }
    class Decoder {
      state = 'configured';
      constructor(public to: any) { decoders.push(this); }
      configure() {}
      decode({ timestamp }: { timestamp: number }) { this.to.output({ timestamp, displayWidth: 640, displayHeight: 400, close() {} }); }
    }
    const { newWin, wins, connect } = worker({
      performance: { now: () => 0 }, requestAnimationFrame() {},
      WebSocket: Socket, VideoDecoder: Decoder, OffscreenCanvas: Canvas,
      EncodedVideoChunk: class { timestamp: number; constructor(o: { timestamp: number }) { this.timestamp = o.timestamp; } },
    }, 'newWin', 'wins', 'connect');
    const w = newWin({ width: 640, height: 400, getContext: () => ctx, addEventListener() {} });
    wins.set(w.id = 1, w);
    connect('');
    const [socket] = sockets;
    parts.forEach((p, i) => {
      if (p !== undefined) socket.onmessage({ data: JSON.stringify({ t: 'video_parts', id: 1, parts: p }) });
      const frame = new DataView(new ArrayBuffer(40));
      frame.setUint8(0, 7);
      [1, i + 1, 640, 400].forEach((v, at) => frame.setUint32(1 + at * 4, v, true));
      frame.setUint8(17, 4);
      frame.setUint8(18, 1);
      socket.onmessage({ data: frame.buffer });
    });
    return w.chain.then(() => done);
  }
  // (Never clipped: see `asideFor`.)
  const PARTS = ['clearRect 32,64,96,32', 'copy 32,64,96,32,32,64,96,32', 'clearRect 0,0,32,32', 'copy 0,0,32,32,0,0,32,32'];

  it('is drawn there only, from the next picture until told otherwise', async () => {
    expect(await play(undefined, [[32, 64, 96, 32], [0, 0, 32, 32]], undefined, null)).toEqual(['picture', ...PARTS, ...PARTS, 'picture']);
  });
});

describe('HEVC', () => {
  it('that keeps failing to decode is given up: the session is asked for H.264', async () => {
    const sent: any[] = [], posted: any[] = [];
    class Socket { static OPEN = 1; readyState = 1; send(m: string) { sent.push(JSON.parse(m)); } }
    // A browser that says it decodes HEVC, and doesn't.
    class Decoder {
      state = 'configured';
      codec = '';
      constructor(public to: any) {}
      configure({ codec }: { codec: string }) { this.codec = codec; }
      decode({ timestamp }: { timestamp: number }) {
        if (this.codec.startsWith('hev')) { this.state = 'closed'; this.to.error(new Error('Unsupported configuration')); }
        else this.to.output({ timestamp, displayWidth: 64, displayHeight: 64, close() {} });
      }
    }
    let now = 0;
    const { newWin, wins, connect, onFrame } = worker({
      self: { postMessage: (m: any) => posted.push(m) }, console: { warn() {}, error() {} },
      performance: { now: () => now }, requestAnimationFrame() {},
      WebSocket: Socket, VideoDecoder: Decoder, decodes: async () => true,
      EncodedVideoChunk: class { timestamp: number; constructor(o: { timestamp: number }) { this.timestamp = o.timestamp; } },
    }, 'newWin', 'wins', 'connect', 'onFrame');
    const w = newWin({ width: 64, height: 64, getContext: () => new Proxy({}, { get: () => () => {}, set: () => true }), addEventListener() {} });
    wins.set(w.id = 1, w);
    connect('');
    const keyframe = (seq: number) => {
      const frame = new DataView(new ArrayBuffer(40));
      frame.setUint8(0, 7);
      [1, seq, 64, 64].forEach((v, at) => frame.setUint32(1 + at * 4, v, true));
      frame.setUint8(17, 5);
      frame.setUint8(18, 1);
      return frame.buffer;
    };
    const caps = () => sent.filter((m) => m.t === 'caps');
    for (let seq = 1; seq <= 3; seq++) {
      expect(caps(), 'not before it failed thrice').toEqual([]);
      now += 1000;
      onFrame(keyframe(seq));
      await w.chain;
    }
    await new Promise((r) => setTimeout(r));
    expect(caps().at(-1)).toMatchObject({ hevc: false, h264: true });
    expect(posted.filter((m) => m.t === 'hevc_failed')).toHaveLength(1);
    expect(sent.filter((m) => m.t === 'keyframe').length, 'and a keyframe each time').toBe(3);
  });
});

describe('a decoder that keeps the last pictures back', () => {
  /** Video, then a still, then more video, with a decoder that gives a picture
   * out only once `held` more have come, or it's flushed. `slow`: it takes
   * that many of the worker's waits over each picture instead. */
  async function play({ held = 0, slow = 0 }) {
    const done: string[] = [], sent: any[] = [];
    let flushes = 0;
    class Socket { static OPEN = 1; readyState = 1; send(m: string) { sent.push(JSON.parse(m)); } }
    class Decoder {
      state = 'configured';
      inside: number[] = [];
      constructor(public to: any) {}
      configure() {}
      out() { this.to.output({ name: 'video', timestamp: this.inside.shift(), displayWidth: 64, displayHeight: 64, close() {} }); }
      decode({ timestamp }: { timestamp: number }) {
        this.inside.push(timestamp);
        while (!slow && this.inside.length > held) this.out();
      }
      async flush() { flushes++; while (this.inside.length) this.out(); }
    }
    let decoder: Decoder | undefined, waits = 0;
    const { newWin, wins, connect, onFrame } = worker({
      performance: { now: () => 1000 }, requestAnimationFrame() {}, console: { warn() {}, error() {} },
      // Each wait is over as soon as all else has been done.
      setTimeout: (f: () => void, ms: number) => {
        if (ms !== 250) return 0;
        return setTimeout(() => { if (slow && ++waits % slow === 0 && decoder?.inside.length) decoder.out(); setTimeout(f); });
      },
      clearTimeout: (t: any) => clearTimeout(t),
      WebSocket: Socket, VideoDecoder: class extends Decoder { constructor(to: any) { super(to); decoder = this; } },
      createImageBitmap: async () => ({ name: 'still', close() {} }), Blob: class {},
      EncodedVideoChunk: class { timestamp: number; constructor(o: { timestamp: number }) { this.timestamp = o.timestamp; } },
    }, 'newWin', 'wins', 'connect', 'onFrame');
    const ctx = { drawImage: (p: any) => done.push(p.name === 'video' ? `video ${p.timestamp}` : p.name), clearRect() {} };
    const w = newWin({ width: 64, height: 64, getContext: () => ctx, addEventListener() {} });
    wins.set(w.id = 1, w);
    connect('');
    const frame = (seq: number, codec: number, key: boolean) => {
      const f = new DataView(new ArrayBuffer(40));
      f.setUint8(0, 7);
      [1, seq, 64, 64].forEach((v, at) => f.setUint32(1 + at * 4, v, true));
      f.setUint8(17, codec);
      f.setUint8(18, key ? 1 : 0);
      onFrame(f.buffer);
    };
    for (let seq = 1; seq <= 3; seq++) frame(seq, 4, seq === 1);
    frame(4, 1, true);
    await Promise.race([w.chain, new Promise((r) => setTimeout(r, 200))]);
    const acked = sent.some((m) => m.t === 'ack' && m.seq === 4);
    frame(5, 4, false);
    await Promise.race([w.chain, new Promise((r) => setTimeout(r, 200))]);
    return { done, acked, flushes, keyframes: sent.filter((m) => m.t === 'keyframe').length };
  }
  const ALL = ['video 1', 'video 2', 'video 3', 'still'];

  it('is made to give them out, in order, before the still that follows', async () => {
    const { done, acked, flushes, keyframes } = await play({ held: 4 });
    expect(done).toEqual(ALL);
    expect(acked).toBe(true);
    expect(flushes).toBe(1);
    expect(keyframes, 'a flushed decoder goes on from a keyframe').toBe(1);
  });
  it('isn’t confused with one that gives them out at once', async () => {
    expect(await play({})).toEqual({ done: [...ALL, 'video 5'], acked: true, flushes: 0, keyframes: 0 });
  });
  it('nor with one that is only slow', async () => {
    const { done, flushes, keyframes } = await play({ slow: 1 });
    expect(done.slice(0, 4)).toEqual(ALL);
    expect(flushes).toBe(0);
    expect(keyframes).toBe(0);
  });
});
