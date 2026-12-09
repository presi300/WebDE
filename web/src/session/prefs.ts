// Settings of this browser (each browser can differ: a laptop on Wi-Fi
// wants less streamed than a desktop on the LAN), and the server's
// settings they fall back on. Only this browser's own choices are stored;
// the rest follows the server.

import type { Resolution, ServerConfig, StreamSettings } from '../api';

export type { Resolution };

const KEY = 'webde.stream';

export function loadStreamPrefs(): Partial<StreamSettings> | null {
  try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; }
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
export function effectiveStreamPrefs(): Partial<StreamSettings> | null {
  const own = loadStreamPrefs();
  if (!server) return own;
  return { ...server.stream, ...(own || {}) };
}

export function saveStreamPrefs(p: Partial<StreamSettings> | null) {
  if (p) localStorage.setItem(KEY, JSON.stringify(p));
  else localStorage.removeItem(KEY);
}

/** Resolution apps render at in this browser: the screen's device pixels,
 * or 1× (a quarter of the pixels on a 2× screen: much lighter to stream
 * over Wi-Fi, a little soft). This browser's choice, or the server's. */
const RES_KEY = 'webde.resolution';
export function loadResolution(): Resolution {
  const own = localStorage.getItem(RES_KEY);
  if (own === 'standard' || own === 'device') return own;
  return server?.stream.resolution === 'standard' ? 'standard' : 'device';
}
/** This browser has a resolution of its own. */
export const ownResolution = () => localStorage.getItem(RES_KEY) !== null;
/** null: follow the server's. */
export function saveResolution(r: Resolution | null) {
  if (r) localStorage.setItem(RES_KEY, r);
  else localStorage.removeItem(RES_KEY);
}
/** The scale sessions render at for this browser. */
export function outputScale() {
  return loadResolution() === 'standard' ? 1 : devicePixelRatio;
}
