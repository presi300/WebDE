// The stand-in for WebDE's server and session. The shell asks a server three ways: requests to
// /api, the worker that has the session's socket, and pictures (vite.config.ts sees to those).
// All of it is answered here, in the page; nothing is sent anywhere.
import { applyPatch } from '../../client/src/tree';
import { APPS, picture } from './site';

const small = matchMedia('(max-width: 700px)').matches;
const now = Math.floor(Date.now() / 1000);

// Storage may be missing in a page inside another one.
for (const name of ['localStorage', 'sessionStorage'] as const) {
  try { window[name].getItem('webde'); } catch {
    const kept = new Map<string, string>();
    Object.defineProperty(window, name, { value: {
      getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, String(v)); },
      removeItem: (k: string) => { kept.delete(k); }, clear: () => kept.clear(), key: () => null, length: 0,
    } });
  }
}

const SITE_ICONS = new Map(APPS.map((a) => [`site-${a.id}`, picture(a)]));
SITE_ICONS.set('preferences-system', picture(APPS.find((a) => a.id === 'settings')!));
(globalThis as any).siteIcon = (name: string) => SITE_ICONS.get(name) ?? 'data:,';

let made = 1;
const session = (id: string, name: string) => ({ id, name, created: now, state: 'running', responding: true, attached: 1, build: 'site', mobile: small, apps: [], app_groups: [], viewers: [] });
let sessions = [session('site', 'Website')];
sessionStorage.setItem('webde.tab', JSON.stringify({ attached: ['site'], active: 'site', server: 'site' }));

/** The desktop as the visitor finds it. Their own changes stay in their browser. */
const defaults = {
  version: 5,
  tour: { desktop: true, phone: true },
  saver: { minutes: 0, clock: true },
  bars: [{ id: 'main', edge: 'bottom', size: 44, widgets: [
    { id: 'w-menu', type: 'menu', props: { label: true } }, { id: 'w-tasks', type: 'tasks' }, { id: 'w-desks', type: 'desks' },
    { id: 'w-overview', type: 'overview' }, { id: 'w-settings', type: 'settings' }, { id: 'w-clock', type: 'clock' },
  ] }],
  pinned: [],
  desktop: {
    showIcons: true, iconSize: 48,
    icons: APPS.filter((a) => a.id !== 'welcome').map((a, i) => ({ id: `i-${a.id}`, name: a.name, cmd: `site-${a.id}`, icon: `site-${a.id}`, x: 16, y: 16 + i * 96 })),
    widgets: [{ id: 'd-clock', type: 'clock', x: -24, y: 24, size: 'M' }],
  },
};
const KEPT = 'webde.site';
const kept = () => { try { return JSON.parse(localStorage.getItem(KEPT) || '{}'); } catch { return {}; } };

const stream = { quality: 'auto', games_quality: 'same', video: 'auto', codec: 'auto', max_fps: 60, sharp_upscaling: true };
const effective = {
  apps: [], networks: [], tailnet_users: [], keyboard: { layout: 'us', variant: '', options: '', model: '' }, stream, log_level: 'info',
  session: { gpu: true, audio: false, camera: false, single_instance_apps: [], dbus_forward: [], restore: 'ask' },
  browser: { command_key: 'auto', sound: false, echo_cancellation: true, noise_suppression: true, auto_gain: true },
};
const config = { path: '', defaults_file: null, user: {}, effective, defaults: effective, sources: {}, locked: [], version: '1.0.0', runtime_dir: '' };

const answers: Record<string, (method: string, body: any, id: string) => unknown> = {
  ping: () => ({ protocol: 1 }),
  me: () => ({ device: { id: 'visitor', name: 'Visitor', kind: 'browser' }, local: false, state: 'ok', password: 'stored', retry_at: 0, min_password: 8 }),
  config: () => config,
  shell: (method, body) => { if (method === 'PATCH') localStorage.setItem(KEPT, JSON.stringify(applyPatch(kept(), body))); return { defaults, user: kept(), saved: '' }; },
  apps: () => ({ terminal: null, apps: APPS.map((a) => ({ id: `site-${a.id}`, name: a.name, exec: `site-${a.id}`, icon: `site-${a.id}`, comment: a.about, generic_name: '', keywords: [], categories: [a.category], terminal: false })) }),
  sessions: (method, body, id) => {
    if (method === 'DELETE') sessions = sessions.filter((s) => s.id !== id);
    else if (method === 'POST' && id) for (const s of sessions) { if (s.id === id && body?.name) s.name = body.name; }
    else if (method === 'POST') { const s = session(`site-${++made}`, body?.name || `Session ${made}`); sessions = [...sessions, s]; return s; }
    return { sessions, restorable: [], build: 'site', host_apps: [], single_instance_apps: [], server_start: 'site', shared_devices: [], chat: false };
  },
};
const LISTS = ['wallpapers', 'shaders', 'fonts', 'cursor-themes', 'icon-themes'];

const realFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input), location.href);
  const at = url.pathname.indexOf('/api/');
  if (at < 0) return realFetch(input, init);
  const [what, id = ''] = url.pathname.slice(at + 5).split('/');
  // (Waiting for a password prompt that never comes.)
  if (what === 'auth') return new Promise(() => {});
  let body: any;
  try { body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined; } catch { /* a picture */ }
  const value = LISTS.includes(what) ? [] : answers[what]?.(init?.method ?? 'GET', body, id);
  return new Response(JSON.stringify(value ?? {}), { status: value || what === 'client-log' ? 200 : 404, headers: { 'Content-Type': 'application/json' } });
};

/** A session's connection: it says hello, and starts "apps" by opening their windows. */
class SessionWorker extends EventTarget {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: unknown = null;
  private say(data: unknown) { setTimeout(() => this.onmessage?.({ data })); }
  postMessage(m: { t: string; data?: unknown; n?: number }) {
    if (m.t === 'connect') {
      this.say({ t: 'open' });
      this.say({ t: 'text', data: JSON.stringify({ t: 'hello', protocol: 1, socket: 'site', audio: false, tray: false, mobile: small }) });
    } else if (m.t === 'drain') this.say({ t: 'drained', n: m.n });
    else if (m.t === 'send' && typeof m.data === 'string') {
      const said = JSON.parse(m.data);
      if (said.t === 'spawn') dispatchEvent(new CustomEvent('site-open', { detail: said.cmd }));
    }
  }
  terminate() { this.onmessage = null; }
}
const RealWorker = window.Worker;
window.Worker = new Proxy(RealWorker, {
  construct: (target, args) => (/net-worker/.test(String(args[0])) ? new SessionWorker() : new target(...(args as [URL]))),
});
