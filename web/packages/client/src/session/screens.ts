// Screens of this device shared with the session's apps: the browser asks
// which screen, window or tab, and its pictures go to the session
// (pictures.ts) while the app has it.

import { canSendVideo, Pictures } from './pictures';

/** The most sent: 1920×1080 pixels, also upright (src/session/screens.rs). */
const MAX_SIDE = 1920, MAX_AREA = 1920 * 1080, MIN_SIDE = 16, FPS = 30;
/** Enough for text that scrolls at that size. One that stands still costs
 * next to nothing. */
const BITRATE = 6_000_000;
/** The kind of its binary messages: `u8 6 | u32 id | u8 flags (1: key) | u8
 * codec | data`. */
const KIND = 6;
/** How long to wait for a first picture, in ms, and how often to listen anew
 * meanwhile: what stands still gives only one, which may come just before
 * it's listened for, and once more to each new listener. */
const FIRST_PICTURE = 5000, LISTEN_AGAIN = 400;

/** Whether this browser can share a screen. (Phones' can't.) */
export const canShareScreen = () => canSendVideo() && !!navigator.mediaDevices.getDisplayMedia;

/** How this page knows its own tab among those captured. (Random: another
 * WebDE tab isn't this one.) */
const THIS_TAB = Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(36)).join('-');
/** What's captured now, for any session. */
const captured = new Set<MediaStreamTrack>();

/** Whether this very tab is shared. (Asked of the browser each time: the user
 * can switch to another tab there.) */
export const sharesThisTab = () => [...captured].some((t) => t.readyState === 'live' && (t as any).getCaptureHandle?.()?.handle === THIS_TAB);

/** The size apps get for one captured in this size: no more than is sent,
 * and even. */
export function screenSize(w: number, h: number): [number, number] {
  const k = Math.min(1, MAX_SIDE / Math.max(w, h), Math.sqrt(MAX_AREA / (w * h)));
  const fit = (v: number) => Math.max(MIN_SIDE, Math.floor(v * k / 2) * 2);
  return [fit(w), fit(h)];
}

interface Shared {
  stream: MediaStream;
  pictures: Pictures | null;
  /** The session has it. */
  known: boolean;
}

export class Screens {
  private readonly shared = new Map<number, Shared>();

  /** `send`, `busy`: as in Pictures. `ended`: the user stopped one in the
   * browser. */
  constructor(private readonly send: (msg: Uint8Array) => boolean, private readonly busy: () => boolean, private readonly ended: (id: number) => void) {}

  get ids() { return [...this.shared.keys()]; }

  /** Let the user choose what to share (from a click: browsers insist). Its
   * size for apps, and whether it's a whole screen. */
  async choose(id: number, cursor: boolean): Promise<{ w: number; h: number; screen: boolean }> {
    const wanted: any = {
      video: { width: { max: MAX_SIDE }, height: { max: MAX_SIDE }, frameRate: { max: FPS }, cursor: cursor ? 'always' : 'never' },
      audio: false,
      // This tab shows the session, so it's what people will often want.
      selfBrowserSurface: 'include', surfaceSwitching: 'include',
    };
    try { (navigator.mediaDevices as any).setCaptureHandleConfig?.({ handle: THIS_TAB, permittedOrigins: [location.origin] }); } catch { /* in a frame */ }
    const stream = await navigator.mediaDevices.getDisplayMedia(wanted);
    const track = stream.getVideoTracks()[0];
    // What goes full screen in a captured tab gets the largest size asked for
    // as its own: that has to have the screen's shape, not be a square.
    if ((track.getSettings() as any).displaySurface === 'browser') {
      const [w, h] = screenSize(window.screen.width * devicePixelRatio, window.screen.height * devicePixelRatio);
      await track.applyConstraints({ ...wanted.video, width: { max: w }, height: { max: h } }).catch(() => {});
    }
    const { width, height } = await sizeOf(track).catch((e) => { track.stop(); throw e; });
    captured.add(track);
    this.shared.set(id, { stream, pictures: null, known: false });
    track.onended = () => { this.stop(id); this.ended(id); };
    const [w, h] = screenSize(width, height);
    return { w, h, screen: (track.getSettings() as any).displaySurface === 'monitor' };
  }

  /** What the session has now, and whose pictures it wants. Returns those it
   * has that this page doesn't (any more). */
  update(list: { id: number; on: boolean }[]): number[] {
    for (const [id, s] of this.shared) if (s.known && !list.some((l) => l.id === id)) this.stop(id);
    return list.filter(({ id, on }) => {
      const s = this.shared.get(id);
      if (!s) return true;
      s.known = true;
      if (on && !s.pictures) {
        const le = [id & 255, (id >> 8) & 255, (id >> 16) & 255, id >>> 24];
        s.pictures = new Pictures(s.stream.getVideoTracks()[0], {
          fps: FPS, bitrate: BITRATE, still: true, head: (flags, codec) => [KIND, ...le, flags, codec], send: this.send, busy: this.busy,
          failed: () => { this.stop(id); this.ended(id); },
        });
      } else if (!on) {
        s.pictures?.stop();
        s.pictures = null;
      }
      return false;
    }).map((l) => l.id);
  }

  /** The next picture can be decoded without those before it. */
  key(id?: number) {
    for (const [i, s] of this.shared) if (id === undefined || i === id) s.pictures?.key();
  }

  /** Connected again. The session may not have heard of those it didn't
   * confirm, and asks again; of the others it missed pictures. */
  reconnected() {
    for (const [id, s] of this.shared) if (!s.known) this.stop(id);
    this.key();
  }

  stop(id: number) {
    const s = this.shared.get(id);
    this.shared.delete(id);
    s?.pictures?.stop();
    s?.stream.getTracks().forEach((t) => { t.onended = null; t.stop(); captured.delete(t); });
  }

  stopAll() { for (const id of this.ids) this.stop(id); }
}

/** The size of what it captures, from its first picture: until then its
 * settings may say what was asked for. */
function sizeOf(track: MediaStreamTrack): Promise<{ width: number; height: number }> {
  return new Promise((done, failed) => {
    const video = document.createElement('video');
    const listen = () => { video.srcObject = new MediaStream([track]); };
    const stop = () => { clearTimeout(late); clearInterval(again); video.srcObject = null; };
    const late = setTimeout(() => { stop(); failed(new Error('the browser gives no picture of it')); }, FIRST_PICTURE);
    const again = setInterval(listen, LISTEN_AGAIN);
    video.muted = true;
    // (Not `play`, which may wait until the tab is looked at: the browser may
    // have gone to the one that was chosen.)
    video.onloadedmetadata = () => {
      const size = { width: video.videoWidth, height: video.videoHeight };
      stop();
      done(size);
    };
    listen();
  });
}
