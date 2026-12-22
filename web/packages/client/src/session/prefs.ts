// Settings of this browser (each browser can differ: a laptop on Wi-Fi
// wants less streamed than a desktop on the LAN), and the server's
// settings they fall back on. Only this browser's own choices are stored;
// the rest follows the server.

import type { GamesStream, Resolution, ServerConfig, StreamSettings } from '../api';

export type { Resolution };

/** What this browser chose itself. `games`: for games, videos and
 * full-screen windows alone. */
export type OwnStream = Partial<StreamSettings> & { games?: GamesStream };

const KEY = 'webde.stream';

export function loadStreamPrefs(): OwnStream | null {
  try {
    const own = JSON.parse(localStorage.getItem(KEY) || 'null');
    // "lossless" was a level of its own.
    return own?.quality === 'lossless' ? { ...own, quality: 'best' } : own;
  } catch { return null; }
}

/** The server's settings in effect, once known. */
let server: ServerConfig | null = null;

export function setServerSettings(c: ServerConfig) {
  server = c;
}

export const serverSettings = () => server;

/** What a session should use for this browser: its own choices over the
 * server's defaults. Always complete (a partial message would reset the
 * missing fields to built-in defaults). */
export function effectiveStreamPrefs(): OwnStream | null {
  const own = loadStreamPrefs();
  if (!server) return own;
  return { ...server.stream, ...(own || {}) };
}

export function saveStreamPrefs(p: OwnStream | null) {
  if (p) localStorage.setItem(KEY, JSON.stringify(p));
  else localStorage.removeItem(KEY);
}

/** The share of this screen's pixels apps render at, 0.25 to 1 (1: every
 * device pixel; 0.5 on a 2× screen is 1×, a quarter of the data, a little
 * softer). This browser's choice, or the server's. */
const RES_KEY = 'webde.resolution';
export const clampResolution = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0.25, v)) : 1);
export function loadResolution(): Resolution {
  const own = localStorage.getItem(RES_KEY);
  // Before it was a share: "standard" was 1×.
  if (own === 'standard') return clampResolution(1 / devicePixelRatio);
  if (own === 'device') return 1;
  if (own !== null && own !== '') return clampResolution(Number(own));
  const r = server?.stream.resolution as unknown;
  return typeof r === 'number' ? clampResolution(r) : 1;
}
/** This browser has a resolution of its own. */
export const ownResolution = () => localStorage.getItem(RES_KEY) !== null;
/** null: follow the server's. */
export function saveResolution(r: Resolution | null) {
  if (r !== null) localStorage.setItem(RES_KEY, String(clampResolution(r)));
  else localStorage.removeItem(RES_KEY);
}
/** The scale sessions render at for this browser. */
export function outputScale() {
  return Math.max(0.25, loadResolution() * devicePixelRatio);
}
