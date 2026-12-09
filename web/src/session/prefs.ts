// Streaming settings of this browser (each browser can differ: a laptop on
// Wi-Fi wants less than a desktop on the LAN). Unset fields use the
// server's defaults.

import type { StreamSettings } from '../api';

const KEY = 'webde.stream';

export function loadStreamPrefs(): Partial<StreamSettings> | null {
  try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; }
}

/** The server's defaults (config file + launch options), once known. */
let serverDefaults: StreamSettings | null = null;

export function setServerStreamDefaults(s: StreamSettings) {
  serverDefaults = s;
}

/** What a session should use for this browser: its own choices over the
 * server's defaults. Always complete (a partial message would reset the
 * missing fields to built-in defaults). */
export function effectiveStreamPrefs(): Partial<StreamSettings> | null {
  const own = loadStreamPrefs();
  if (!serverDefaults) return own;
  return { ...serverDefaults, ...(own || {}) };
}

export function saveStreamPrefs(p: Partial<StreamSettings> | null) {
  if (p) localStorage.setItem(KEY, JSON.stringify(p));
  else localStorage.removeItem(KEY);
}

/** Resolution apps render at in this browser: the screen's device pixels,
 * or 1× (a quarter of the pixels on a 2× screen: much lighter to stream
 * over Wi-Fi, a little soft). */
export type Resolution = 'device' | 'standard';
const RES_KEY = 'webde.resolution';
export function loadResolution(): Resolution {
  return localStorage.getItem(RES_KEY) === 'standard' ? 'standard' : 'device';
}
export function saveResolution(r: Resolution) {
  localStorage.setItem(RES_KEY, r);
}
/** The scale sessions render at for this browser. */
export function outputScale() {
  return loadResolution() === 'standard' ? 1 : devicePixelRatio;
}
