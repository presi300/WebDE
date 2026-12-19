// This device's camera, for the session's apps: compressed here (WebCodecs)
// and sent as binary messages, only while an app uses it. The session
// decodes it and gives it to apps (src/feed/).

import { devicePrefs } from './audio';

/** What apps get (src/session/camera.rs): more would only be scaled down. */
const WIDTH = 1280, HEIGHT = 720, FPS = 30;
/** Enough for a face at that size, as video calls use. */
const BITRATE = 2_500_000;
/** Pictures the encoder may have waiting: more, and the next are skipped. */
const MAX_WAITING = 2;
/** The kind of its binary messages: `u8 5 | u8 flags (1: key) | u8 codec |
 * data`. */
const KIND = 5;

/** What the session decodes, the best first, by its number for it. (H.264
 * level 4: cameras taller than 16:9 don't fit 3.1.) */
const CODECS: { id: number; config: Partial<VideoEncoderConfig> & { codec: string } }[] = [
  { id: 0, config: { codec: 'avc1.42E028', avc: { format: 'annexb' } } },
  { id: 1, config: { codec: 'vp8' } },
];

/** Whether this browser can send a camera's pictures. */
export const canSendCamera = () => window.isSecureContext && !!navigator.mediaDevices && typeof VideoEncoder !== 'undefined';

/** Ask the browser for the camera. */
export async function openCamera(): Promise<MediaStream> {
  if (!canSendCamera()) throw new Error(window.isSecureContext ? 'this browser can’t compress video' : 'the camera needs a secure page (HTTPS)');
  const id = devicePrefs().camera;
  const wanted = { width: { ideal: WIDTH }, height: { ideal: HEIGHT }, frameRate: { ideal: FPS, max: FPS } };
  return navigator.mediaDevices.getUserMedia({ video: { ...wanted, ...(id ? { deviceId: { exact: id } } : {}) } }).catch((e) => {
    // That camera is gone: the default one.
    if (id && e?.name === 'OverconstrainedError') return navigator.mediaDevices.getUserMedia({ video: wanted });
    throw e;
  });
}

/** Call `onFrame` with every picture of a camera (to be closed there), also
 * while nobody looks at the tab. Returns how to stop. */
function readFrames(track: MediaStreamTrack, onFrame: (f: VideoFrame) => void): () => void {
  const Processor = (window as any).MediaStreamTrackProcessor;
  if (Processor) {
    const reader: ReadableStreamDefaultReader<VideoFrame> = new Processor({ track, maxBufferSize: 2 }).readable.getReader();
    (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        onFrame(value);
      }
    })().catch(() => { /* the track ended */ });
    return () => { reader.cancel().catch(() => {}); };
  }
  // Firefox and Safari: pictures of a <video>, at the pace of a worker's
  // timer (a page's own are slowed down in the background).
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.srcObject = new MediaStream([track]);
  video.play().catch(() => {});
  const url = URL.createObjectURL(new Blob([`setInterval(() => postMessage(0), ${1000 / FPS})`], { type: 'text/javascript' }));
  const clock = new Worker(url);
  URL.revokeObjectURL(url);
  clock.onmessage = () => {
    if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) onFrame(new VideoFrame(video, { timestamp: performance.now() * 1000 }));
  };
  return () => { clock.terminate(); video.srcObject = null; };
}

export class Camera {
  private stream: MediaStream | null = null;
  private stopReading: (() => void) | null = null;
  private encoder: VideoEncoder | null = null;
  private codec = 0;
  private size = '';
  private wantKey = false;
  /** A picture didn't go out: those after it mean nothing up to a key one. */
  private held = false;
  /** Which start this is: a stop while the browser still asks counts. */
  private run = 0;

  /** Sending, or about to. */
  on = false;

  /** Send pictures from now on, beginning with a key picture. `send` says
   * whether one went out: after one that didn't, a key picture comes.
   * `failed`: the camera ended by itself. */
  async start(send: (msg: Uint8Array) => boolean, failed: (e: unknown) => void) {
    if (this.on) { this.key(); return; }
    this.on = true;
    const run = ++this.run;
    const fail = (e: unknown) => {
      if (run !== this.run) return;
      this.stop();
      failed(e);
    };
    try {
      const stream = await openCamera();
      if (run !== this.run) { stream.getTracks().forEach((t) => t.stop()); return; }
      this.stream = stream;
      const track = stream.getVideoTracks()[0];
      track.onended = () => fail(new Error('it was disconnected'));
      this.codec = 0;
      this.stopReading = readFrames(track, (frame) => {
        try { if (run === this.run) this.encode(frame, send, fail); } catch (e) { this.encoderFailed(e, fail); } finally { frame.close(); }
      });
    } catch (e) {
      fail(e);
    }
  }

  /** The next picture can be decoded without those before it. */
  key() { this.wantKey = true; }

  stop() {
    this.run++;
    this.on = false;
    this.stopReading?.();
    this.stopReading = null;
    this.stream?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
    this.stream = null;
    this.closeEncoder();
  }

  private encode(frame: VideoFrame, send: (msg: Uint8Array) => boolean, fail: (e: unknown) => void) {
    // Even sizes, as the codecs want. (It may change: a phone is turned.)
    const width = frame.displayWidth & ~1, height = frame.displayHeight & ~1;
    if (!this.encoder || this.size !== `${width}x${height}`) {
      this.closeEncoder();
      const { id, config } = CODECS[this.codec];
      const encoder: VideoEncoder = new VideoEncoder({
        output: (chunk) => {
          const key = chunk.type === 'key';
          if (this.encoder !== encoder || (this.held && !key)) return;
          const msg = new Uint8Array(chunk.byteLength + 3);
          msg.set([KIND, key ? 1 : 0, id]);
          chunk.copyTo(msg.subarray(3));
          this.held = !send(msg);
          if (this.held) this.wantKey = true;
        },
        error: (e) => { if (this.encoder === encoder) this.encoderFailed(e, fail); },
      });
      encoder.configure({ ...config, width, height, bitrate: BITRATE, framerate: FPS, latencyMode: 'realtime' });
      this.encoder = encoder;
      this.size = `${width}x${height}`;
      this.wantKey = true;
    }
    if (this.encoder.encodeQueueSize > MAX_WAITING) return;
    this.encoder.encode(frame, { keyFrame: this.wantKey });
    this.wantKey = false;
  }

  /** The browser doesn't have this codec after all: the next one. */
  private encoderFailed(e: unknown, fail: (e: unknown) => void) {
    this.closeEncoder();
    if (++this.codec >= CODECS.length) fail(e);
  }

  private closeEncoder() {
    const e = this.encoder;
    this.encoder = null;
    try { if (e && e.state !== 'closed') e.close(); } catch { /* already closed */ }
  }
}
