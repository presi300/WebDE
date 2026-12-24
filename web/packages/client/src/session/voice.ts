// The microphone's sound on its way to the session: as Opus where the session
// takes it, this browser encodes it (WebCodecs) and its settings ask for
// compressed sound, otherwise as the PCM it is.

import type { Sound } from '../api';

/** Opus's bitrate for the microphone (bit/s; one voice in mono), by the
 * browser's sound quality; null: uncompressed. */
export const VOICE_BITRATE: Record<Sound, number | null> = { high: 64_000, standard: 40_000, low: 24_000, uncompressed: null };

/** Binary messages' kinds. */
const PCM = 2, OPUS = 7;
/** Flags of an Opus message: the first packet of a new stream. */
const NEW_STREAM = 1;
const RATE = 48_000;
/** The settings are looked at again after this many chunks (10 ms each). */
const LOOK_AGAIN = 50;

const config = (bitrate: number): AudioEncoderConfig => ({ codec: 'opus', sampleRate: RATE, numberOfChannels: 1, bitrate });

let support: Promise<boolean> | null = null;

/** Whether this browser encodes Opus (WebCodecs, on secure pages). */
export function canEncodeOpus(): Promise<boolean> {
  support ??= (async () => {
    try {
      return typeof AudioEncoder !== 'undefined' && (await AudioEncoder.isConfigSupported(config(VOICE_BITRATE.high!))).supported === true;
    } catch { return false; }
  })();
  return support;
}

export class Voice {
  private encoder: AudioEncoder | null = null;
  private bitrate: number | null = null;
  private chunks = 0;
  private samples = 0;
  /** It failed here: PCM from then on. */
  private broken = false;

  /** `send` gets the messages for the session. `wanted`: Opus's bitrate now,
   * or null for PCM. */
  constructor(private send: (msg: Uint8Array) => void, private wanted: () => number | null) {}

  /** A chunk of 48 kHz mono sound. */
  push(pcm: Int16Array<ArrayBuffer>) {
    if (this.chunks++ % LOOK_AGAIN === 0) {
      const bitrate = this.broken ? null : this.wanted();
      if (bitrate !== this.bitrate) this.change(bitrate);
    }
    if (this.encoder) {
      try {
        const data = new AudioData({ format: 's16', sampleRate: RATE, numberOfFrames: pcm.length, numberOfChannels: 1, timestamp: this.samples / RATE * 1e6, data: pcm });
        this.samples += pcm.length;
        this.encoder.encode(data);
        data.close();
        return;
      } catch (e) { this.failed(e); }
    }
    const msg = new Uint8Array(pcm.byteLength + 1);
    msg[0] = PCM;
    msg.set(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), 1);
    this.send(msg);
  }

  private change(bitrate: number | null) {
    this.close();
    this.bitrate = bitrate;
    if (bitrate === null) return;
    let first = true;
    const encoder: AudioEncoder = new AudioEncoder({
      output: (chunk) => {
        if (this.encoder !== encoder) return;
        const msg = new Uint8Array(chunk.byteLength + 2);
        msg[0] = OPUS;
        msg[1] = first ? NEW_STREAM : 0;
        first = false;
        chunk.copyTo(msg.subarray(2));
        this.send(msg);
      },
      error: (e) => { if (this.encoder === encoder) this.failed(e); },
    });
    this.encoder = encoder;
    try { encoder.configure(config(bitrate)); } catch (e) { this.failed(e); }
  }

  private failed(e: unknown) {
    console.warn('microphone: Opus encoding failed, so it’s sent uncompressed', e);
    this.broken = true;
    this.close();
  }

  close() {
    const e = this.encoder;
    this.encoder = null;
    this.bitrate = null;
    try { if (e && e.state !== 'closed') e.close(); } catch { /* already closed */ }
  }
}
