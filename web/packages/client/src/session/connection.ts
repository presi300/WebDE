// Session layer 1 of 6: the connection. The network worker holds the
// WebSocket; this sends to it, takes what it gets, and reconnects.
// (Layers, each extending the one before: connection → windows → move →
// pointer → keyboard → Session. A layer declares what it needs from a
// later one as abstract.)

import { Emitter, toasts } from '../store';
import { reportError } from '../log';
import { api, LoginNeeded } from '../api';
import { Mic, Player, audioPref } from './audio';
import { Camera } from './camera';
import { effectiveStreamPrefs } from './prefs';
import type { NetStats, Status, Win } from './types';

/** Reconnecting waits RETRY_FIRST, doubling with each failure up to
 * RETRY_MAX: quick after a blip, gentle on a server that's down. */
const RETRY_FIRST = 500;
const RETRY_MAX = 5000;
/** Nothing from the session for this long (ms; it sends something every
 * second): the connection counts as lost, and says so. Shorter, a blip. */
export const LOST_AFTER = 5000;
/** Back after the connection was lost this long (ms): the tab offers the
 * sessions again (the picker) instead of carrying on where it was. */
export const PICKER_AFTER = 5 * 60_000;
/** Asking the server whether the session still exists gives up after this
 * long (ms): over a network that's gone, it may never answer. */
const ASK_TIMEOUT = 5000;

export abstract class Connection extends Emitter {
  readonly id: string;
  name: string;
  status: Status = 'connecting';
  /** Why the session ended, if it crashed (its crash report). */
  crash: { name: string; reason: string } | null = null;
  socketName = '';
  wins = new Map<number, Win>();
  focusedId: number | null = null;
  stats = { fps: 0, kbps: 0, video: false, hevc: false, decodeMs: null as number | null };
  /** When the session was last heard from (Date.now()), while the
   * connection is lost or being made again; null while it's fine. */
  lostSince: number | null = null;
  /** Called on reconnecting after the connection was lost for longer than
   * PICKER_AFTER. */
  onLongLoss: (() => void) | null = null;
  /** This browser said it decodes HEVC, then couldn't: video comes as H.264. */
  hevcFailed = false;
  net: NetStats | null = null;
  audioAvailable = false;
  /** The session decodes Opus, so the microphone can be sent as that. */
  protected microphoneOpus = false;
  /** A mobile session: phone-style shell, every app window fills the
   * screen. */
  mobile = false;
  /** The window this page is for, if it's that window's own tab (see
   * ownTab.ts); null for a page with the desktop. */
  ownWindow: number | null;
  readonly player = new Player();
  readonly mic = new Mic();
  readonly camera = new Camera();

  protected worker: Worker;
  protected connected = false;
  protected destroyed = false;
  private failures = 0;
  protected retryTimer = 0;
  protected visible = true;
  protected isActive = false;
  private drainSeq = 0;
  private drainWaiters = new Map<number, () => void>();

  constructor(id: string, name: string, ownWindow: number | null = null) {
    super();
    this.ownWindow = ownWindow;
    this.id = id;
    this.name = name;
    this.worker = new Worker(new URL('../net-worker.js', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e) => this.onWorker(e.data);
    this.worker.onerror = (e) => reportError('network worker', `${e.message} (${e.filename}:${e.lineno})`);
  }

  // From later layers.
  protected abstract onMessage(m: any): void;
  protected abstract onCursor(buf: ArrayBuffer): void;
  protected abstract onClipboardImage(buf: ArrayBuffer): void;
  protected abstract onIcon(buf: ArrayBuffer): void;
  protected abstract onDragIcon(buf: ArrayBuffer): void;
  protected abstract layout(w: Win): void;
  protected abstract destroyWin(id: number): void;
  protected abstract sendOutput(): void;

  // ------------------------------------------------------------ connection

  connect() {
    clearTimeout(this.retryTimer);
    this.status = this.status === 'open' ? 'open' : 'connecting';
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    this.worker.postMessage({ t: 'connect', url: `${proto}://${location.host}/s/${this.id}${this.ownWindow === null ? '' : `?window=${this.ownWindow}`}` });
    this.changed();
  }


  /** Take the session back from the tab it moved to. */
  takeOver() {
    this.failures = 0;
    this.status = 'connecting';
    this.connect();
  }

  send(obj: unknown) {
    if (this.connected) this.worker.postMessage({ t: 'send', data: JSON.stringify(obj) });
  }

  sendBinary(bytes: Uint8Array) {
    if (this.connected) this.worker.postMessage({ t: 'send', data: bytes.buffer }, [bytes.buffer]);
  }

  /** The connection is behind with this device's pictures: none for now. */
  protected picturesBusy = false;

  /** A picture of the camera or a screen. */
  protected sendPicture(bytes: Uint8Array): boolean {
    if (this.connected) this.worker.postMessage({ t: 'picture', data: bytes.buffer }, [bytes.buffer]);
    return this.connected;
  }

  /** Resolves once the socket's send buffer has drained (for uploads). */
  protected drained(): Promise<void> {
    const n = ++this.drainSeq;
    return new Promise((resolve) => {
      this.drainWaiters.set(n, resolve);
      this.worker.postMessage({ t: 'drain', n });
    });
  }

  private onWorker(m: any) {
    switch (m.t) {
      case 'pictures_busy': this.picturesBusy = m.on; break;
      case 'open': {
        const lost = this.lostFor();
        this.lostSince = null;
        if (lost >= PICKER_AFTER && this.onLongLoss) { this.onLongLoss(); return; }
        this.connected = true;
        this.failures = 0;
        this.status = 'open';
        this.sendStreamPrefs();
        this.sendOutput();
        this.send({ t: 'visible', on: this.visible });
        this.sendActive();
        this.changed();
        break;
      }
      case 'error': reportError('network worker', m.msg, m.stack); break;
      case 'close':
        this.connected = false;
        for (const w of [...this.wins.values()]) if (w.kind !== 'web') this.destroyWin(w.id);
        this.focusedId = null;
        if (this.destroyed) return;
        if (this.status === 'replaced') {
          // Another tab took the session; don't fight it.
        } else {
          this.status = this.status === 'ended' ? 'ended' : 'offline';
          this.lostSince ??= Date.now();
          this.failures++;
          if (this.failures >= 2) {
            // Gone for good (ended elsewhere)? Then stop retrying.
            const late = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('no answer')), ASK_TIMEOUT));
            Promise.race([api.sessions(), late]).then((r) => {
              if (!r.sessions.some((s) => s.id === this.id)) {
                this.status = 'ended';
                this.changed();
                api.logs().then((l) => {
                  const c = l.crashes.find((x) => x.session === this.id);
                  if (c) { this.crash = { name: c.name, reason: c.reason }; this.changed(); }
                }, () => {});
              } else this.retry();
            }, (e) => (e instanceof LoginNeeded ? location.reload() : this.retry()));
          } else this.retry();
        }
        this.changed();
        break;
      case 'text': this.onMessage(JSON.parse(m.data)); break;
      case 'bin': {
        const kind = new Uint8Array(m.data, 0, 1)[0];
        if (kind === 2) this.onCursor(m.data);
        else if (kind === 3) this.onClipboardImage(m.data);
        else if (kind === 4 || kind === 8) { if (this.isActive && audioPref.on) this.player.push(m.data); }
        else if (kind === 5) this.onIcon(m.data);
        else if (kind === 6) this.onDragIcon(m.data);
        break;
      }
      case 'meta': {
        // A frame was drawn: its size and the geometry that came with it,
        // applied together.
        const w = this.wins.get(m.id);
        if (!w) break;
        if (m.size) { w.bw = m.size.w; w.bh = m.size.h; }
        if (m.geometry) this.onMessage(JSON.parse(m.geometry));
        else this.layout(w);
        break;
      }
      case 'hevc_failed':
        // (The worker told the session too: it sends H.264 now.)
        this.hevcFailed = true;
        this.changed();
        break;
      case 'slow_decode':
        slowDecodeNotice(m.ms);
        break;
      case 'stats':
        this.stats = { fps: m.frames, kbps: m.bytes / 1024, video: m.video > 0, hevc: m.hevc > 0, decodeMs: m.decode_ms };
        // (Sessions from before don't know it, nor send `slow`.)
        if (m.shown && this.net?.slow !== undefined) this.send({ t: 'shown', ...m.shown });
        if (m.quiet >= LOST_AFTER) this.lostSince ??= Date.now() - m.quiet;
        else if (this.connected) this.lostSince = null;
        this.changed();
        break;
      case 'drained': {
        const r = this.drainWaiters.get(m.n);
        this.drainWaiters.delete(m.n);
        r?.();
        break;
      }
    }
  }

  /** How long (ms) the session hasn't been heard from, while the
   * connection is lost; 0 while it's fine. */
  lostFor() {
    return this.lostSince === null ? 0 : Date.now() - this.lostSince;
  }

  /** The user is in this tab: the keyboard goes to its window, and not to
   * one in another tab of the session. */
  protected sendActive() {
    if (this.isActive && document.hasFocus()) this.send({ t: 'active' });
  }

  private retry() {
    if (this.destroyed || this.status === 'ended') return;
    this.retryTimer = window.setTimeout(() => this.connect(), Math.min(RETRY_MAX, RETRY_FIRST * 2 ** this.failures));
  }

  sendStreamPrefs() {
    const p = effectiveStreamPrefs();
    if (p) this.send({ t: 'stream', ...p });
    this.worker.postMessage({ t: 'sharp', on: p?.sharp_upscaling ?? true });
  }
}

/** Video decodes slowly in this browser: say so once per page. */
let slowNoticeShown = false;
function slowDecodeNotice(ms: number) {
  if (slowNoticeShown) return;
  slowNoticeShown = true;
  const firefox = /firefox/i.test(navigator.userAgent);
  toasts.show(`This browser takes ~${ms} ms to decode each video frame, too slow for smooth games.`
    + (firefox ? ' Firefox decodes WebCodecs video slowly here; a Chromium-based browser works much better.'
      : ' Check that hardware video decoding is enabled, or try a Chromium-based browser.'), 12000);
}
