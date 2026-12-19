// Video of this device for the session's apps (its camera, its screen):
// compressed here with WebCodecs, one message per picture. The session
// decodes it and gives it to apps (src/feed/).

/** Pictures the encoder may have waiting: more, and the next are skipped. */
const MAX_WAITING = 2;
/** Of a still picture (a screen nobody touches) no more come by themselves:
 * the last one is sent again this often, this many times. The first is
 * rough, and each makes it sharper. */
const AGAIN_EVERY = 250, AGAIN = 6;
/** Without a first picture of it for this many of those times, listen anew:
 * the only one may have come just before, and comes again to each new
 * listener. */
const LISTEN_AGAIN = 2;

/** What the session decodes, the best first, by its number for it. (H.264
 * level 4: what's taller than 16:9 doesn't fit 3.1.) */
const CODECS: { id: number; config: Partial<VideoEncoderConfig> & { codec: string } }[] = [
  { id: 0, config: { codec: 'avc1.42E028', avc: { format: 'annexb' } } },
  { id: 1, config: { codec: 'vp8' } },
];

/** Whether this browser can send video at all. */
export const canSendVideo = () => window.isSecureContext && !!navigator.mediaDevices && typeof VideoEncoder !== 'undefined';

/** Call `tick` every so many ms, also while nobody looks at the tab (a
 * page's own timers are slowed down then, a worker's aren't). Returns how to
 * stop. */
function clock(ms: number, tick: () => void): () => void {
  const url = URL.createObjectURL(new Blob([`setInterval(() => postMessage(0), ${ms})`], { type: 'text/javascript' }));
  const worker = new Worker(url);
  URL.revokeObjectURL(url);
  worker.onmessage = tick;
  return () => worker.terminate();
}

/** Call `onFrame` with every picture of a track (to be closed there). Returns
 * how to stop. */
function readFrames(track: MediaStreamTrack, fps: number, onFrame: (f: VideoFrame) => void): () => void {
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
  // Firefox and Safari: pictures of a <video>.
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.srcObject = new MediaStream([track]);
  video.play().catch(() => {});
  const stop = clock(1000 / fps, () => {
    if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) onFrame(new VideoFrame(video, { timestamp: performance.now() * 1000 }));
  });
  return () => { stop(); video.srcObject = null; };
}

export interface PictureOptions {
  fps: number;
  bitrate: number;
  /** It may stand still, and has text: a screen. */
  still?: boolean;
  /** The message for a picture, up to its data: the flags (1: a key picture)
   * and codec are its last two bytes. */
  head: (flags: number, codec: number) => number[];
  /** Send one. Says whether it went out: after one that didn't, a key picture
   * comes. */
  send: (msg: Uint8Array) => boolean;
  /** The connection is behind: skip pictures until it isn't. */
  busy: () => boolean;
  /** It ended by itself. */
  failed: (e: unknown) => void;
}

/** A track's pictures, compressed and sent from now until `stop`, beginning
 * with a key picture. */
export class Pictures {
  private stopReading: () => void = () => {};
  private stopClock: () => void = () => {};
  /** Ticks of the clock without any picture yet. */
  private waited = 0;
  private encoder: VideoEncoder | null = null;
  private codec = 0;
  private size = '';
  private wantKey = false;
  /** A picture didn't go out: those after it mean nothing up to a key one. */
  private held = false;
  /** The last picture, for sending it again, and how often still. */
  private last: VideoFrame | null = null;
  private again = 0;
  /** One was encoded since the clock last ticked. */
  private fresh = false;
  private ended = false;

  constructor(private readonly track: MediaStreamTrack, private readonly o: PictureOptions) {
    this.read();
    if (o.still) this.stopClock = clock(AGAIN_EVERY, () => {
      if (!this.last && ++this.waited % LISTEN_AGAIN === 0) this.read();
      if (!this.fresh && this.last && this.again > 0 && this.encode(this.last)) this.again--;
      this.fresh = false;
    });
  }

  private read() {
    this.stopReading();
    this.stopReading = readFrames(this.track, this.o.fps, (frame) => {
      if (this.ended) { frame.close(); return; }
      if (this.o.still) {
        this.last?.close();
        this.last = frame.clone();
        this.again = AGAIN;
      }
      this.encode(frame);
      frame.close();
    });
  }

  /** The next picture can be decoded without those before it. */
  key() {
    this.wantKey = true;
    this.again = AGAIN;
  }

  stop() {
    this.ended = true;
    this.stopReading();
    this.stopClock();
    this.last?.close();
    this.last = null;
    this.closeEncoder();
  }

  /** Whether it was taken. */
  private encode(frame: VideoFrame): boolean {
    try {
      // Even sizes, as the codecs want. (It may change: a phone is turned, a
      // window resized.)
      const width = frame.displayWidth & ~1, height = frame.displayHeight & ~1;
      if (!width || !height) return false;
      if (!this.encoder || this.size !== `${width}x${height}`) this.open(width, height);
      if (this.encoder!.encodeQueueSize > MAX_WAITING || this.o.busy()) return false;
      // (One sent again has to be later than itself.)
      const now = this.o.still ? new VideoFrame(frame, { timestamp: performance.now() * 1000 }) : frame;
      try { this.encoder!.encode(now, { keyFrame: this.wantKey }); } finally { if (now !== frame) now.close(); }
      this.wantKey = false;
      this.fresh = true;
      return true;
    } catch (e) {
      this.encoderFailed(e);
      return false;
    }
  }

  private open(width: number, height: number) {
    this.closeEncoder();
    const { id, config } = CODECS[this.codec];
    const encoder: VideoEncoder = new VideoEncoder({
      output: (chunk) => {
        const key = chunk.type === 'key';
        if (this.encoder !== encoder || (this.held && !key)) return;
        const head = this.o.head(key ? 1 : 0, id);
        const msg = new Uint8Array(chunk.byteLength + head.length);
        msg.set(head);
        chunk.copyTo(msg.subarray(head.length));
        this.held = !this.o.send(msg);
        if (this.held) this.wantKey = true;
      },
      error: (e) => { if (this.encoder === encoder) this.encoderFailed(e); },
    });
    const hint = this.o.still ? { contentHint: 'text' } : {};
    encoder.configure({ ...config, ...hint, width, height, bitrate: this.o.bitrate, framerate: this.o.fps, latencyMode: 'realtime' });
    this.encoder = encoder;
    this.size = `${width}x${height}`;
    this.wantKey = true;
  }

  /** The browser doesn't have this codec after all: the next one. */
  private encoderFailed(e: unknown) {
    this.closeEncoder();
    if (++this.codec >= CODECS.length) {
      this.stop();
      this.o.failed(e);
    }
  }

  private closeEncoder() {
    const e = this.encoder;
    this.encoder = null;
    try { if (e && e.state !== 'closed') e.close(); } catch { /* already closed */ }
  }
}
