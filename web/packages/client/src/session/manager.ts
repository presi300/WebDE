// The sessions of this tab.
//
// Sessions run on the server independently of tabs. A tab attaches any
// number of them and shows one at a time; the others stay connected but
// aren't streamed. Attaching a session that another tab shows moves it
// here (the other tab can bring it back). Detaching leaves it running.

import { Emitter, toasts } from '../store';
import { api, LoginNeeded, type ConfigInfo, type RestorableSession, type SessionInfo } from '../api';
import { chat } from '../chat';
import type { SharedDevice } from '../sharing';
import { coverAll, Session } from './Session';
import { ownTab } from './ownTab';
import { setServerSettings } from './prefs';
import { checkProtocol } from '../protocol';

/** The session list is refreshed this often, and this soon after this
 * tab starts or ends one (the server has caught up by then). */
const REFRESH_EVERY = 5000;
const REFRESH_SOON = 500;
/** An answer to that is given up after this long (ms): a connection that died
 * unnoticed would hold it for minutes, and with a few of them every other
 * request. */
const REFRESH_TIMEOUT = 10_000;

const TAB_KEY = 'webde.tab';

class Manager extends Emitter {
  /** Attached in this tab, in tab order. */
  sessions = new Map<string, Session>();
  activeId: string | null = null;
  /** All sessions on the server (refreshed now and then). */
  list: SessionInfo[] = [];
  /** Sessions that stopped and can be started again (see `restore`). */
  restorable: RestorableSession[] = [];
  /** The server's build; sessions started by an older one lack newer features. */
  build = '';
  /** Single-instance apps running outside WebDE (on the host's desktop). */
  hostApps: string[] = [];
  /** Program names of apps that run once per user (the server's
   * `session.single_instance_apps`). */
  singleInstance = new Set<string>();
  /** Other devices that share their microphone and speakers. */
  sharedDevices: SharedDevice[] = [];
  loaded = false;
  /** Which start of the server the list is from (it changes each time the
   * server starts). */
  serverStart = '';
  /** When the default shell's settings were last saved, by any page: `saved`
   * of `api.shell()`. */
  shellSaved = '';
  /** WebDE is this login's desktop: it can log out. */
  canLogout = false;
  /** The server's settings, as last read; null before that. */
  config: ConfigInfo | null = null;
  private pollTimer = 0;
  /** Called with the session shown in this tab just before it stops being
   *  shown (another is shown, or it's closed here), while its windows are
   *  still laid out: a shell can keep a still of it. */
  onLeave: ((s: Session) => void) | null = null;

  get active(): Session | null {
    return (this.activeId && this.sessions.get(this.activeId)) || null;
  }

  async init() {
    fetch('/api/ping').then((r) => r.json()).then((p) => checkProtocol('The WebDE server', p.protocol, 'restart WebDE')).catch(() => { /* offline: the connection says so */ });
    await Promise.all([this.refresh(), this.loadDefaults()]);
    if (ownTab) {
      const { session, window } = ownTab;
      this.sessions.set(session, new Session(session, this.info(session)?.name || 'Session', window));
      this.activate(session);
      this.ready();
      return;
    }
    let saved: { attached: string[]; active: string | null; server?: string } | null = null;
    try { saved = JSON.parse(sessionStorage.getItem(TAB_KEY) || 'null'); } catch { /* none */ }
    // Reloaded: the sessions it had. A new tab, or the server started
    // again since: the picker, as which one to show (and whether one that
    // stopped comes back) is the user's choice.
    const live = new Set(this.list.map((s) => s.id));
    const restore = saved?.server && saved.server === this.serverStart ? (saved.attached || []).filter((id) => live.has(id)) : [];
    if (restore.length) {
      for (const id of restore) this.attach(id, false);
      this.activate(saved?.active && restore.includes(saved.active) ? saved.active : restore[0]);
    }
    this.ready();
  }

  private ready() {
    this.loaded = true;
    this.changed();
    let waiting = false;
    this.pollTimer = window.setInterval(async () => {
      if (waiting) return;
      waiting = true;
      await this.refresh();
      waiting = false;
    }, REFRESH_EVERY);
    // The network may have gone or come back while nobody looked.
    const wake = () => { for (const s of this.sessions.values()) s.wake(); };
    window.addEventListener('online', wake);
    window.addEventListener('pageshow', (e) => { if (e.persisted) wake(); });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') wake(); });
  }

  /** The server's settings: the defaults for this browser's own
   * (streaming, resolution, keyboard, sound). */
  async loadDefaults() {
    try {
      const info = await api.config();
      this.config = info;
      setServerSettings(info.effective);
      this.canLogout = !!info.logout;
      this.changed();
      for (const s of this.sessions.values()) { s.sendStreamPrefs(); s.sendOutput(); }
    } catch { /* keep going without */ }
  }

  async refresh() {
    try {
      const r = await api.sessions(AbortSignal.timeout(REFRESH_TIMEOUT));
      const restarted = !!this.serverStart && !!r.server_start && r.server_start !== this.serverStart;
      this.serverStart = r.server_start || '';
      this.list = r.sessions;
      this.restorable = r.restorable || [];
      this.build = r.build;
      this.shellSaved = r.shell_saved ?? '';
      this.hostApps = r.host_apps || [];
      this.sharedDevices = (r.shared_devices || []).filter((d) => !d.this_device);
      if (!ownTab) chat.follow(!!r.chat);
      this.singleInstance = new Set(r.single_instance_apps || []);
      // Keep names in step (renamed in another tab).
      for (const info of this.list) {
        const s = this.sessions.get(info.id);
        if (s && s.name !== info.name) { s.name = info.name; s.changed(); }
      }
      // (A window's own tab has nothing to pick: it connects again.)
      if (restarted && !ownTab) this.closeAll();
      this.changed();
    } catch (e) {
      // Logged out (from another device): show the login screen.
      if (e instanceof LoginNeeded) location.reload();
      console.warn('session list unavailable', e);
    }
  }

  info(id: string) {
    return this.list.find((s) => s.id === id);
  }

  private save() {
    if (ownTab) return;
    sessionStorage.setItem(TAB_KEY, JSON.stringify({ attached: [...this.sessions.keys()], active: this.activeId, server: this.serverStart }));
  }

  /** Open a session in this tab (moving it here if another tab has it). */
  attach(id: string, activate = true) {
    let s = this.sessions.get(id);
    if (!s) {
      s = new Session(id, this.info(id)?.name || 'Session');
      s.onLongLoss = () => this.closeAll();
      this.sessions.set(id, s);
    } else if (s.status === 'replaced' || s.status === 'offline') {
      s.takeOver();
    }
    if (activate) this.activate(id);
    this.save();
    this.changed();
    setTimeout(() => this.refresh(), REFRESH_SOON);
    return s;
  }

  activate(id: string | null) {
    if (id && !this.sessions.has(id)) { this.attach(id); return; }
    if (this.activeId !== id && this.active) this.leaving(this.active);
    this.activeId = id;
    for (const [sid, s] of this.sessions) if (sid !== id) s.setActive(false);
    if (id) this.sessions.get(id)?.setActive(true);
    this.save();
    this.changed();
  }

  private leaving(s: Session) {
    try { this.onLeave?.(s); } catch (e) { console.warn('onLeave', e); }
  }

  /** Nothing of the sessions can be seen for now (a screensaver): they
   * needn't send their windows, as in a hidden tab. Sound goes on. */
  setCovered(on: boolean) {
    coverAll(on);
    for (const s of this.sessions.values()) s.updateVisible();
  }

  /** Close the session in this tab; it keeps running on the server. */
  detach(id: string) {
    const s = this.sessions.get(id);
    if (!s) return;
    if (this.activeId === id) this.leaving(s);
    s.destroy();
    this.sessions.delete(id);
    if (this.activeId === id) this.activate([...this.sessions.keys()][0] ?? null);
    this.save();
    this.changed();
    setTimeout(() => this.refresh(), REFRESH_SOON);
  }

  /** Close every session in this tab, for the picker (they keep running
   * on the server). */
  closeAll() {
    if (this.active) this.leaving(this.active);
    for (const s of this.sessions.values()) s.destroy();
    this.sessions.clear();
    this.activeId = null;
    this.save();
    this.changed();
  }

  async create(name?: string, mobile = false) {
    try {
      const info = await api.createSession(name, mobile);
      await this.refresh();
      this.attach(info.id);
      return info;
    } catch (e: any) {
      toasts.show(`Couldn’t start a session: ${e.message || e}`, 5000, 'critical');
      return null;
    }
  }

  async rename(id: string, name: string) {
    try {
      await api.renameSession(id, name);
    } catch (e: any) {
      toasts.show(`Couldn’t rename the session: ${e.message || e}`, 5000, 'critical');
    }
    await this.refresh();
  }

  /** Start a stopped session again, with its apps and windows, and show it
   * (in place of its "stopped" screen if this tab had it). Already
   * started again (`session.restore = "always"`): just shown. */
  async restore(id: string) {
    try {
      if (!this.info(id)) await api.restoreSession(id);
    } catch (e: any) {
      toasts.show(`Couldn’t restore the session: ${e.message || e}`, 5000, 'critical');
      await this.refresh();
      return;
    }
    const at = [...this.sessions.keys()].indexOf(id);
    this.detach(id);
    await this.refresh();
    this.attach(id);
    // Back in its place among the tab's sessions.
    if (at >= 0) {
      const entries = [...this.sessions.entries()].filter(([k]) => k !== id);
      entries.splice(at, 0, [id, this.sessions.get(id)!]);
      this.sessions = new Map(entries);
      this.save();
      this.changed();
    }
  }

  /** Forget a stopped session (its saved layout). */
  async forget(id: string) {
    try {
      await api.forgetLayout(id);
    } catch (e: any) {
      toasts.show(`Couldn’t forget the session: ${e.message || e}`, 5000, 'critical');
    }
    await this.refresh();
  }

  /** End a session: its apps are closed. */
  async end(id: string) {
    this.detach(id);
    try {
      await api.endSession(id);
    } catch (e: any) {
      toasts.show(`Couldn’t end the session: ${e.message || e}`, 5000, 'critical');
    }
    await this.refresh();
  }

  /** Started by another build of WebDE (before an upgrade): restart it to
   * update. */
  outdated(id: string) {
    const b = this.info(id)?.build;
    return !!this.build && b !== undefined && b !== this.build;
  }

  /** Where a session is shown. */
  whereIs(id: string): 'here' | 'elsewhere' | 'nowhere' {
    const s = this.sessions.get(id);
    if (s && s.status !== 'replaced' && s.status !== 'ended') return 'here';
    const info = this.info(id);
    return info && info.attached > 0 ? 'elsewhere' : 'nowhere';
  }

  stop() {
    clearInterval(this.pollTimer);
  }
}

export const manager = new Manager();

/** A small touch screen. */
export function isPhone() {
  return matchMedia('(pointer: coarse) and (max-width: 820px), (pointer: coarse) and (max-height: 500px)').matches;
}
