// Audio: the host streams app audio as 48 kHz stereo s16le PCM in 10 ms
// chunks (silence isn't sent). An AudioWorklet plays it from a small
// jitter buffer. The microphone, when shared, goes the other way as 48 kHz
// mono. One AudioContext serves all sessions of the tab; each session has
// its own player.

import { serverSettings } from './prefs';

const WORKLET = `
const RATE = 48000;
class Player extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(RATE * 2); // 1 s of interleaved stereo
    this.r = 0; this.n = 0; this.playing = false;
    this.port.onmessage = (e) => this.push(new Int16Array(e.data));
  }
  drop(samples) { // whole frames only, to keep L/R aligned
    samples -= samples % 2;
    this.r = (this.r + samples) % this.buf.length;
    this.n -= samples;
  }
  push(s) {
    const cap = this.buf.length;
    if (this.n + s.length > cap) this.drop(this.n + s.length - cap);
    let w = (this.r + this.n) % cap;
    for (let i = 0; i < s.length; i++) { this.buf[w] = s[i] / 32768; w = (w + 1) % cap; }
    this.n += s.length;
    // Fell behind (a network hiccup): skip ahead rather than lag forever.
    if (this.n > 0.25 * RATE * 2) this.drop(this.n - 0.06 * RATE * 2);
  }
  process(_, outputs) {
    const [l, r] = outputs[0];
    // Start once 40 ms are queued, so small jitter doesn't cause gaps.
    if (!this.playing && this.n >= 0.04 * RATE * 2) this.playing = true;
    for (let i = 0; i < l.length; i++) {
      if (this.playing && this.n >= 2) {
        l[i] = this.buf[this.r];
        r[i] = this.buf[(this.r + 1) % this.buf.length];
        this.drop(2);
      } else {
        l[i] = r[i] = 0;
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

/** Which of this device's speakers and microphones to use, and how the
 * browser treats the microphone (per browser). */
export interface DevicePrefs {
  /** Speakers (a deviceId; '' = the system's default). */
  output: string;
  /** Microphone (a deviceId; '' = the system's default). */
  input: string;
  echoCancellation: boolean;
  noiseSuppression: boolean;
  autoGainControl: boolean;
}

const DEVICE_DEFAULTS: DevicePrefs = { output: '', input: '', echoCancellation: true, noiseSuppression: true, autoGainControl: true };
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

/** This device's speakers and microphones (labels only once the page may
 * use the microphone). */
export async function audioDevices(): Promise<{ inputs: MediaDeviceInfo[]; outputs: MediaDeviceInfo[] }> {
  const all = await navigator.mediaDevices?.enumerateDevices?.().catch(() => []) ?? [];
  const real = (d: MediaDeviceInfo) => d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications';
  return {
    inputs: all.filter((d) => d.kind === 'audioinput' && real(d)),
    outputs: all.filter((d) => d.kind === 'audiooutput' && real(d)),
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

export class Player {
  node: AudioWorkletNode | null = null;
  private pending: Promise<void> | null = null;
  /** Without AudioWorklet: chunks are scheduled as buffers back to back. */
  private fallback: { ctx: AudioContext; at: number } | null = null;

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
        this.node.connect(c.destination);
      });
      await this.pending;
    }
    await c.resume();
    return c.state === 'running';
  }

  push(buf: ArrayBuffer) {
    if (this.fallback) { this.schedule(buf); return; }
    if (!this.node) return;
    const pcm = buf.slice(1); // own, aligned buffer
    this.node.port.postMessage(pcm, [pcm]);
  }

  private schedule(buf: ArrayBuffer) {
    const f = this.fallback!;
    const s = new Int16Array(buf.slice(1));
    const frames = s.length >> 1;
    if (!frames) return;
    const b = f.ctx.createBuffer(2, frames, 48000);
    const l = b.getChannelData(0), r = b.getChannelData(1);
    for (let i = 0; i < frames; i++) { l[i] = s[2 * i] / 32768; r[i] = s[2 * i + 1] / 32768; }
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
