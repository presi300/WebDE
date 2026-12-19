// Audio: the host streams app audio in 10 ms chunks of 48 kHz stereo
// (silence isn't sent), as Opus where this browser decodes it (WebCodecs)
// and its settings ask for compressed sound, otherwise as s16le PCM. An
// AudioWorklet plays it from a jitter buffer that grows when the connection
// stalls (a lost packet holds up all behind it until it's sent again) and
// shrinks again when it doesn't. The microphone, when
// shared, goes the other way as 48 kHz mono PCM. One AudioContext serves
// all sessions of the tab; each session has its own player.

import { serverSettings } from './prefs';

/** The players, in the audio thread. Exported for tests. */
export const WORKLET = `
const RATE = 48000;
// Seconds of sound kept ahead: at least, at most (half a second rides out a
// mobile link's usual hold-ups; a longer stall is better heard than waited
// for, as the sound would lag the picture by that much), and above that
// what's dropped.
const LEAST = 0.04, MOST = 0.5, SPARE = 0.2;
// Running out is a stall when what was held up then comes at once: more
// than this (s) by the next time sound is played. Sound that had ended and
// starts again comes one 10 ms chunk at a time.
const BACKLOG = 0.015;
// The buffer shrinks by this much after so long without a stall.
const SHRINK = 0.01, CALM = 10;
class Player extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(RATE * 2); // 1 s of interleaved stereo
    this.r = 0; this.n = 0; this.playing = false;
    this.lead = LEAST; // what's kept ahead now
    this.ranOut = -1; // when it last ran out while playing
    this.calmSince = 0;
    this.stalls = 0;
    // Int16Array (PCM) or Float32Array (decoded Opus), interleaved stereo.
    this.port.onmessage = (e) => this.push(e.data, e.data instanceof Float32Array ? 1 : 1 / 32768);
  }
  drop(samples) { // whole frames only, to keep L/R aligned
    samples -= samples % 2;
    this.r = (this.r + samples) % this.buf.length;
    this.n -= samples;
  }
  push(s, k) {
    const cap = this.buf.length;
    if (this.n + s.length > cap) this.drop(this.n + s.length - cap);
    let w = (this.r + this.n) % cap;
    for (let i = 0; i < s.length; i++) { this.buf[w] = s[i] * k; w = (w + 1) % cap; }
    this.n += s.length;
    // Fell far behind (after a long stall): skip ahead rather than lag forever.
    if (this.n > (this.lead + SPARE) * RATE * 2) this.drop(this.n - (this.lead + 0.02) * RATE * 2);
  }
  process(_, outputs) {
    const [l, r] = outputs[0];
    if (currentTime - this.calmSince > CALM && this.lead > LEAST) {
      this.lead = Math.max(LEAST, this.lead - SHRINK);
      this.calmSince = currentTime;
    }
    if (this.ranOut >= 0 && this.n > 0) {
      if (this.n > BACKLOG * RATE * 2) {
        // Held up: keep as much more ahead from now on.
        this.lead = Math.min(MOST, this.lead + (currentTime - this.ranOut) + 0.01);
        this.stalls++;
        this.port.postMessage({ stalls: this.stalls, lead: this.lead });
      }
      this.ranOut = -1;
      this.calmSince = currentTime;
    }
    // Start once enough is queued, so jitter doesn't cause gaps.
    if (!this.playing && this.n >= this.lead * RATE * 2) this.playing = true;
    for (let i = 0; i < l.length; i++) {
      if (this.playing && this.n >= 2) {
        l[i] = this.buf[this.r];
        r[i] = this.buf[(this.r + 1) % this.buf.length];
        this.drop(2);
      } else {
        l[i] = r[i] = 0;
        if (this.playing) this.ranOut = currentTime;
        this.playing = false;
      }
    }
    return true;
  }
}
class Mic extends AudioWorkletProcessor {
  constructor() { super(); this.acc = new Int16Array(480); this.i = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      for (let k = 0; k < ch.length; k++) {
        this.acc[this.i++] = Math.max(-32768, Math.min(32767, Math.round(ch[k] * 32768)));
        if (this.i === this.acc.length) {
          this.port.postMessage(this.acc.buffer, [this.acc.buffer]);
          this.acc = new Int16Array(480);
          this.i = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('webde-player', Player);
registerProcessor('webde-mic', Mic);
`;

let ctx: AudioContext | null = null;
let ready: Promise<AudioContext> | null = null;

/** The shared context, with the worklets loaded where there are any:
 * browsers only offer AudioWorklet on secure pages (HTTPS or localhost). */
export function audioContext(): Promise<AudioContext> {
  if (!ready) {
    ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
    const c = ctx;
    const out = devicePrefs().output;
    if (out) applyOutput(out);
    if (c.audioWorklet) {
      const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
      ready = c.audioWorklet.addModule(url).then(() => c);
    } else {
      ready = Promise.resolve(c);
    }
  }
  return ready;
}

export const audioRunning = () => !!ctx && ctx.state === 'running';

/** Which of this device's speakers, microphones and cameras to use, and how the
 * browser treats the microphone (per browser). */
export interface DevicePrefs {
  /** Speakers (a deviceId; '' = the system's default). */
  output: string;
  /** Microphone (a deviceId; '' = the system's default). */
  input: string;
  /** Camera (a deviceId; '' = the system's default). */
  camera: string;
  echoCancellation: boolean;
  noiseSuppression: boolean;
  autoGainControl: boolean;
}

const DEVICE_DEFAULTS: DevicePrefs = { output: '', input: '', camera: '', echoCancellation: true, noiseSuppression: true, autoGainControl: true };
const DEVICE_KEY = 'webde.audio-devices';
/** Where older versions kept every one of these, defaults included. */
const OLD_DEVICE_KEY = 'webde-audio-devices';

/** This browser's choices (older versions' stored defaults dropped once,
 * so the server's can apply). */
function ownDevicePrefs(): Partial<DevicePrefs> {
  const old = localStorage.getItem(OLD_DEVICE_KEY);
  if (old !== null) {
    localStorage.removeItem(OLD_DEVICE_KEY);
    try {
      const own = Object.fromEntries(Object.entries(JSON.parse(old)).filter(([k, v]) => k in DEVICE_DEFAULTS && DEVICE_DEFAULTS[k as keyof DevicePrefs] !== v));
      localStorage.setItem(DEVICE_KEY, JSON.stringify(own));
    } catch { /* nothing worth keeping */ }
  }
  try { return JSON.parse(localStorage.getItem(DEVICE_KEY) || '{}'); } catch { return {}; }
}

/** This browser's choices over the server's defaults. */
export function devicePrefs(): DevicePrefs {
  const b = serverSettings()?.browser;
  const server = b ? { echoCancellation: b.echo_cancellation, noiseSuppression: b.noise_suppression, autoGainControl: b.auto_gain } : {};
  return { ...DEVICE_DEFAULTS, ...server, ...ownDevicePrefs() };
}

export function saveDevicePrefs(p: Partial<DevicePrefs>) {
  localStorage.setItem(DEVICE_KEY, JSON.stringify({ ...ownDevicePrefs(), ...p }));
  if ('output' in p) applyOutput(devicePrefs().output);
}

/** The browser can choose which speakers play (Chromium). */
export const canPickOutput = () => typeof (AudioContext.prototype as any).setSinkId === 'function';

function applyOutput(id: string) {
  if (!ctx || !canPickOutput()) return;
  (ctx as any).setSinkId(id).catch(() => (ctx as any).setSinkId(''));
}

/** This device's speakers, microphones and cameras. */
export interface Devices {
  inputs: MediaDeviceInfo[];
  outputs: MediaDeviceInfo[];
  cameras: MediaDeviceInfo[];
  /** There is a camera, though it may not be in `cameras` yet. */
  hasCamera: boolean;
}

/** They're listed only once the page may use the microphone (the cameras:
 * the camera). */
export async function audioDevices(): Promise<Devices> {
  const all = await navigator.mediaDevices?.enumerateDevices?.().catch(() => []) ?? [];
  const real = (d: MediaDeviceInfo) => d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications';
  return {
    inputs: all.filter((d) => d.kind === 'audioinput' && real(d)),
    outputs: all.filter((d) => d.kind === 'audiooutput' && real(d)),
    cameras: all.filter((d) => d.kind === 'videoinput' && real(d)),
    hasCamera: all.some((d) => d.kind === 'videoinput'),
  };
}

/** Whether app sound is wanted: this browser's choice, or the server's. */
export const audioPref = {
  get on() {
    const own = localStorage.getItem('webde-audio');
    return own === null ? serverSettings()?.browser.sound !== false : own !== 'off';
  },
  set on(v: boolean) { localStorage.setItem('webde-audio', v ? 'on' : 'off'); },
};

const OPUS: AudioDecoderConfig = { codec: 'opus', sampleRate: 48000, numberOfChannels: 2 };
let opusSupport: Promise<boolean> | null = null;

/** Whether this browser decodes Opus (WebCodecs, on secure pages). */
export function canDecodeOpus(): Promise<boolean> {
  opusSupport ??= (async () => {
    try {
      return typeof AudioDecoder !== 'undefined' && (await AudioDecoder.isConfigSupported(OPUS)).supported === true;
    } catch { return false; }
  })();
  return opusSupport;
}

/** Decoders that failed in a row before Opus is given up for PCM. */
const OPUS_TRIES = 3;

export class Player {
  node: AudioWorkletNode | null = null;
  private pending: Promise<void> | null = null;
  /** Without AudioWorklet: chunks are scheduled as buffers back to back. */
  private fallback: { ctx: AudioContext; at: number } | null = null;
  private decoder: AudioDecoder | null = null;
  /** Timestamps for the decoder's chunks (µs; only their order matters). */
  private ts = 0;
  private opusFailures = 0;
  /** Opus failed here: the session is asked for PCM instead. */
  opusBroken = false;
  /** Called once Opus is given up. */
  onOpusFailed: (() => void) | null = null;
  /** How often the connection held sound up so it ran out, and how much
   * is kept ahead since (s). */
  stalls = { count: 0, lead: 0.04 };

  /** Whether to ask for Opus. */
  async opus(): Promise<boolean> {
    return !this.opusBroken && await canDecodeOpus();
  }

  async start(): Promise<boolean> {
    const c = await audioContext();
    if (!c.audioWorklet) {
      this.fallback ??= { ctx: c, at: 0 };
      await c.resume();
      return c.state === 'running';
    }
    if (!this.node) {
      this.pending ??= Promise.resolve().then(() => {
        this.node = new AudioWorkletNode(c, 'webde-player', { outputChannelCount: [2] });
        this.node.port.onmessage = (e) => { this.stalls = { count: e.data.stalls, lead: e.data.lead }; };
        this.node.connect(c.destination);
      });
      await this.pending;
    }
    await c.resume();
    return c.state === 'running';
  }

  /** A sound message from the session: `u8 4 | s16le stereo PCM` or
   * `u8 8 | u8 flags | Opus packet` (flags: 1 = a new stream). */
  push(buf: ArrayBuffer) {
    const kind = new Uint8Array(buf, 0, 1)[0];
    if (kind === 8) this.decode(buf);
    else this.play(new Int16Array(buf.slice(1))); // own, aligned buffer
  }

  /** Interleaved stereo samples to play. */
  private play(s: Int16Array | Float32Array) {
    if (this.fallback) this.schedule(s);
    else this.node?.port.postMessage(s, [s.buffer]);
  }

  private decode(buf: ArrayBuffer) {
    if (this.opusBroken) return;
    const bytes = new Uint8Array(buf);
    if (bytes.length < 3) return;
    try {
      if ((bytes[1] & 1) || !this.decoder || this.decoder.state === 'closed') this.newDecoder();
      this.decoder!.decode(new EncodedAudioChunk({ type: 'key', timestamp: this.ts, data: bytes.subarray(2) }));
      this.ts += 10_000;
    } catch (e) {
      this.decoderFailed(e);
    }
  }

  private newDecoder() {
    this.closeDecoder();
    const d: AudioDecoder = new AudioDecoder({
      output: (a) => {
        if (this.decoder === d) this.decoded(a);
        else a.close();
      },
      error: (e) => { if (this.decoder === d) this.decoderFailed(e); },
    });
    d.configure(OPUS);
    this.decoder = d;
  }

  private decoded(a: AudioData) {
    this.opusFailures = 0;
    const n = a.numberOfFrames;
    const l = new Float32Array(n), r = new Float32Array(n);
    try {
      a.copyTo(l, { planeIndex: 0, format: 'f32-planar' });
      if (a.numberOfChannels > 1) a.copyTo(r, { planeIndex: 1, format: 'f32-planar' });
      else r.set(l);
    } finally {
      a.close();
    }
    const s = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) { s[2 * i] = l[i]; s[2 * i + 1] = r[i]; }
    this.play(s);
  }

  private decoderFailed(e: unknown) {
    console.error('sound: Opus decoding failed', e);
    this.closeDecoder();
    if (++this.opusFailures >= OPUS_TRIES && !this.opusBroken) {
      this.opusBroken = true;
      this.onOpusFailed?.();
    }
  }

  private closeDecoder() {
    const d = this.decoder;
    this.decoder = null;
    try { if (d && d.state !== 'closed') d.close(); } catch { /* already closed */ }
  }

  private schedule(s: Int16Array | Float32Array) {
    const f = this.fallback!;
    const k = s instanceof Float32Array ? 1 : 1 / 32768;
    const frames = s.length >> 1;
    if (!frames) return;
    const b = f.ctx.createBuffer(2, frames, 48000);
    const l = b.getChannelData(0), r = b.getChannelData(1);
    for (let i = 0; i < frames; i++) { l[i] = s[2 * i] * k; r[i] = s[2 * i + 1] * k; }
    const now = f.ctx.currentTime;
    // Start 60 ms ahead after a gap (jitter room); skip ahead if far behind.
    if (f.at < now || f.at > now + 0.3) f.at = now + 0.06;
    const src = f.ctx.createBufferSource();
    src.buffer = b;
    src.connect(f.ctx.destination);
    src.start(f.at);
    f.at += frames / 48000;
  }

  close() {
    this.closeDecoder();
    this.node?.disconnect();
    this.node = null;
    this.pending = null;
    this.fallback = null;
  }
}

export class Mic {
  private stream: MediaStream | null = null;
  private src: MediaStreamAudioSourceNode | null = null;
  private node: AudioWorkletNode | null = null;

  get on() { return !!this.stream; }

  async start(onPcm: (bytes: Uint8Array) => void) {
    if (!window.isSecureContext || !navigator.mediaDevices) throw new Error('the microphone needs a secure page (HTTPS)');
    const c = await audioContext();
    await c.resume();
    const p = devicePrefs();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: p.echoCancellation, noiseSuppression: p.noiseSuppression, autoGainControl: p.autoGainControl,
        ...(p.input ? { deviceId: { exact: p.input } } : {}),
      },
    }).catch((e) => {
      // That microphone is gone: the default one.
      if (p.input && e?.name === 'OverconstrainedError') {
        return navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: p.echoCancellation, noiseSuppression: p.noiseSuppression, autoGainControl: p.autoGainControl } });
      }
      throw e;
    });
    const src = c.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(c, 'webde-mic', { numberOfInputs: 1, numberOfOutputs: 0 });
    node.port.onmessage = (e) => {
      const msg = new Uint8Array(e.data.byteLength + 1);
      msg[0] = 2; // kind: microphone PCM
      msg.set(new Uint8Array(e.data), 1);
      onPcm(msg);
    };
    src.connect(node);
    Object.assign(this, { stream, src, node });
  }

  stop() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.src?.disconnect();
    if (this.node) this.node.port.onmessage = null;
    this.stream = null;
    this.src = null;
    this.node = null;
  }
}
