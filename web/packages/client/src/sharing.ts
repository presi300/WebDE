// Sharing this device's microphone and speakers with a session that's open
// on another device (src/server/sharing.rs). The page holds a WebSocket to
// the server, saying what it offers; when a session uses it, the page
// connects to that session too, only for sound (src/session/shared.rs).
//
// Nothing is recorded until a session uses the microphone. Both connections
// are kept up: lost ones are made again, and a session that was using the
// device goes on if that takes less than RETURN_WITHIN.
//
// No timers for anything that matters while it's used: browsers slow them
// down in a tab nobody looks at. The server and the session ask whether the
// page is there, and it answers.

import { api, LoginNeeded } from './api';
import { Emitter, toasts } from './store';
import { Mic, Player, audioContext } from './session/audio';
import { effectiveStreamPrefs } from './session/prefs';

/** What a device shares, or a session uses of it. */
export interface SharedParts { microphone: boolean; speakers: boolean }

/** A device that shares, for a session to use (`manager.sharedDevices`). */
export interface SharedDevice extends SharedParts {
  id: string;
  name: string;
  /** This browser itself. */
  this_device: boolean;
  /** The session using it. */
  used_by: { id: string; name: string } | null;
}

/** The session that uses this device, as the server says it. */
interface Use extends SharedParts {
  id: string;
  session: string;
  name: string;
  /** The device it was chosen on. */
  by: string;
  /** Which start of the server said so (it forgets when it restarts). */
  server: string;
}

const KEY = 'webde.share';
/** The server is asked again this soon after a lost connection, doubling up
 * to RETRY_MAX. */
const RETRY_FIRST = 500;
const RETRY_MAX = 5000;
/** The server asks every 5 s whether the page is there; without a word for
 * this long, the connection is lost. */
const SILENCE = 16_000;
/** As in src/server/sharing.rs. */
const RETURN_WITHIN = 60_000;
/** Sound of the microphone waiting to be sent, in bytes: over this (half a
 * second) it's dropped, or people would hear it ever later. */
const MIC_BACKLOG = 48_000;

const socket = (path: string) => new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${path}`);

class Sharing extends Emitter {
  /** 'lost': shared, but the server can't be reached. */
  state: 'off' | 'starting' | 'shared' | 'lost' = 'off';
  name = '';
  parts: SharedParts = { microphone: true, speakers: true };
  use: Use | null = null;
  private readonly mic = new Mic();
  private readonly player = new Player();
  private server: WebSocket | null = null;
  private session: WebSocket | null = null;
  private heard = 0;
  private lostAt = 0;
  private failures = 0;
  private timer = 0;
  private watch = 0;
  private wake: WakeLockSentinel | null = null;
  /** Changes of the microphone, one after the other. */
  private changing: Promise<void> = Promise.resolve();

  constructor() {
    super();
    try {
      const own = JSON.parse(localStorage.getItem(KEY) || '{}');
      if (typeof own.name === 'string') this.name = own.name;
      for (const k of ['microphone', 'speakers'] as const) if (typeof own[k] === 'boolean') this.parts[k] = own[k];
    } catch { /* the defaults */ }
    this.player.onOpusFailed = () => this.describe();
    document.addEventListener('visibilitychange', () => { if (this.state !== 'off') this.stayAwake(); });
  }

  get on() { return this.state !== 'off'; }

  /** Change the name or what's shared, also while sharing. */
  async set(change: Partial<SharedParts & { name: string }>) {
    if (this.on && change.microphone && !this.parts.microphone && !await this.allowed()) return;
    const { name = this.name, ...parts } = change;
    this.name = name;
    this.parts = { ...this.parts, ...parts };
    localStorage.setItem(KEY, JSON.stringify({ name: this.name, ...this.parts }));
    if (this.on && !this.parts.microphone && !this.parts.speakers) this.stop();
    else this.offer();
    this.changed();
  }

  /** Start sharing. After a click: browsers want one for sound. */
  async start() {
    if (this.on) return;
    this.state = 'starting';
    this.changed();
    if (this.parts.microphone && !await this.allowed()) {
      this.state = 'off';
      this.changed();
      return;
    }
    if (this.parts.speakers) await audioContext().then((c) => c.resume()).catch(() => {});
    this.state = 'shared';
    this.stayAwake();
    this.connect();
    this.watch = window.setInterval(() => {
      if (this.server && Date.now() - this.heard > SILENCE) this.lost();
    }, SILENCE / 4);
    this.changed();
  }

  stop() {
    if (!this.on) return;
    this.state = 'off';
    this.send({ t: 'bye' });
    this.drop(this.server);
    this.server = null;
    clearTimeout(this.timer);
    clearInterval(this.watch);
    this.unused();
    this.wake?.release().catch(() => {});
    this.wake = null;
    this.changed();
  }

  /** Another microphone or other processing was chosen. */
  restartMic() {
    if (this.mic.on) this.setMic(true, true);
  }

  /** Whether the browser lets us use the microphone: it asks now, so it
   * doesn't have to when a session wants it. */
  private async allowed(): Promise<boolean> {
    try {
      if (!window.isSecureContext || !navigator.mediaDevices) throw new Error('it needs a secure page (HTTPS)');
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      s.getTracks().forEach((t) => t.stop());
      return true;
    } catch (e: any) {
      toasts.show(`The microphone isn’t available: ${e?.message || e}`, 8000, 'critical');
      return false;
    }
  }

  /** Keep the screen on, or the device goes to sleep in the meeting. */
  private async stayAwake() {
    if (document.visibilityState !== 'visible' || (this.wake && !this.wake.released)) return;
    this.wake = await navigator.wakeLock?.request('screen').catch(() => null) ?? null;
    if (!this.on) { this.wake?.release().catch(() => {}); this.wake = null; }
  }

  // ------------------------------------------------------- with the server

  private connect() {
    const ws = socket('/share');
    this.server = ws;
    this.heard = Date.now();
    ws.onopen = () => {
      this.failures = 0;
      this.state = 'shared';
      this.offer();
      this.changed();
    };
    ws.onmessage = (e) => {
      this.heard = Date.now();
      const m = JSON.parse(e.data);
      if (m.t === 'ping') ws.send('{"t":"pong"}');
      else if (m.t === 'use') this.usedBy(m);
      else if (m.t === 'unused') { this.unused(); this.changed(); }
      else if (m.t === 'replaced') {
        // Not `bye`: the other tab goes on with the same session.
        toasts.show('Another tab of this browser shares the device now.', 8000);
        this.server = null;
        this.drop(ws);
        this.stop();
      }
    };
    ws.onclose = () => this.lost();
  }

  private offer() {
    const u = this.use;
    this.send({ t: 'offer', name: this.name, ...this.parts, ...(u ? { using: { session: u.session, by: u.by, server: u.server, microphone: u.microphone, speakers: u.speakers } } : {}) });
  }

  private send(m: object) {
    if (this.server?.readyState === WebSocket.OPEN) this.server.send(JSON.stringify(m));
  }

  private lost() {
    this.drop(this.server);
    this.server = null;
    if (!this.on) return;
    if (this.state !== 'lost') this.lostAt = Date.now();
    this.state = 'lost';
    // The session doesn't wait any longer either.
    if (Date.now() - this.lostAt > RETURN_WITHIN) this.unused();
    // Logged out meanwhile? (The WebSocket doesn't say why it's refused.)
    if (++this.failures >= 2) api.me().then((me) => { if (me.state !== 'ok') location.reload(); }, (e) => { if (e instanceof LoginNeeded) location.reload(); });
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.connect(), Math.min(RETRY_MAX, RETRY_FIRST * 2 ** (this.failures - 1)));
    this.changed();
  }

  /** Close a connection without hearing from it again (one that's dead
   * takes its time to close). */
  private drop(ws: WebSocket | null) {
    if (!ws) return;
    ws.onopen = ws.onmessage = ws.onclose = null;
    ws.close();
  }

  // ------------------------------------------------------ with the session

  private usedBy(u: Use) {
    if (this.use && this.use.session !== u.session) this.unused();
    this.use = u;
    if (this.session) this.describe();
    else this.join();
    this.setMic(u.microphone);
    this.changed();
  }

  private join() {
    const u = this.use!;
    const ws = socket(`/s/${encodeURIComponent(u.session)}?share=${encodeURIComponent(u.id)}`);
    ws.binaryType = 'arraybuffer';
    this.session = ws;
    ws.onopen = () => this.describe();
    ws.onmessage = (e) => {
      if (typeof e.data !== 'string') this.player.push(e.data);
      else if (JSON.parse(e.data).t === 'ping') ws.send('{"t":"pong"}');
    };
    ws.onclose = () => {
      this.session = null;
      // Until the server says the session doesn't use it any more.
      if (this.use) window.setTimeout(() => { if (this.use && !this.session) this.join(); }, RETRY_FIRST * 2);
    };
  }

  /** Tell the session what it uses of this device, and how to send sound. */
  private async describe() {
    if (this.use?.speakers) await this.player.start().catch(() => false);
    const opus = await this.player.opus();
    const u = this.use;
    if (!u || this.session?.readyState !== WebSocket.OPEN) return;
    const sound = effectiveStreamPrefs()?.sound;
    this.session.send(JSON.stringify({ t: 'device', name: this.name, microphone: u.microphone, speakers: u.speakers, opus, ...(sound ? { sound } : {}) }));
  }

  private unused() {
    this.use = null;
    if (this.session?.readyState === WebSocket.OPEN) this.session.send('{"t":"bye"}');
    this.drop(this.session);
    this.session = null;
    this.setMic(false);
    this.player.close();
  }

  private setMic(on: boolean, again = false) {
    this.changing = this.changing.then(async () => {
      const wanted = on && !!this.use?.microphone;
      if (this.mic.on && (!wanted || again)) this.mic.stop();
      if (!wanted || this.mic.on) return;
      try {
        await this.mic.start((pcm) => {
          const s = this.session;
          if (s?.readyState === WebSocket.OPEN && s.bufferedAmount < MIC_BACKLOG) s.send(pcm as Uint8Array<ArrayBuffer>);
        });
        // (Not wanted any more by the time the browser had it.)
        if (!this.use?.microphone) this.mic.stop();
      } catch (e: any) {
        toasts.show(`The microphone isn’t available: ${e?.message || e}`, 8000, 'critical');
        this.set({ microphone: false });
      }
    });
  }
}

export const sharing = new Sharing();
