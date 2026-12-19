// This device's camera, for the session's apps: sent as binary messages
// (pictures.ts), only while an app uses it.

import { devicePrefs } from './audio';
import { canSendVideo, Pictures } from './pictures';

/** What apps get (src/session/camera.rs): more would only be scaled down. */
const WIDTH = 1280, HEIGHT = 720, FPS = 30;
/** Enough for a face at that size, as video calls use. */
const BITRATE = 2_500_000;
/** The kind of its binary messages: `u8 5 | u8 flags (1: key) | u8 codec |
 * data`. */
const KIND = 5;

/** Whether this browser can send a camera's pictures. */
export const canSendCamera = canSendVideo;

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

export class Camera {
  private stream: MediaStream | null = null;
  private pictures: Pictures | null = null;
  /** Which start this is: a stop while the browser still asks counts. */
  private run = 0;

  /** Sending, or about to. */
  on = false;

  /** Send pictures from now on, beginning with a key picture (`send`, `busy`:
   * as in Pictures). `failed`: the camera ended by itself. */
  async start(send: (msg: Uint8Array) => boolean, busy: () => boolean, failed: (e: unknown) => void) {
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
      this.pictures = new Pictures(track, { fps: FPS, bitrate: BITRATE, head: (flags, codec) => [KIND, flags, codec], send, busy, failed: fail });
    } catch (e) {
      fail(e);
    }
  }

  /** The next picture can be decoded without those before it. */
  key() { this.pictures?.key(); }

  stop() {
    this.run++;
    this.on = false;
    this.pictures?.stop();
    this.pictures = null;
    this.stream?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
    this.stream = null;
  }
}
