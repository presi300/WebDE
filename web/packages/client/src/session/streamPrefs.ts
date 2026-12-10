// This browser's streaming choices, as something to watch: Settings and the
// quick settings change them, and every session hears at once.

import type { StreamSettings } from '../api';
import { Emitter } from '../store';
import { manager } from './manager';
import { loadResolution, loadStreamPrefs, saveResolution, saveStreamPrefs } from './prefs';

export const streamPrefs = new (class extends Emitter {
  /** This browser's own choices (null: the server's for everything). */
  prefs = loadStreamPrefs();
  resolution = loadResolution();
  update(p: Partial<StreamSettings>) {
    this.prefs = { ...(this.prefs || {}), ...p };
    saveStreamPrefs(this.prefs);
    for (const x of manager.sessions.values()) x.sendStreamPrefs();
    this.changed();
  }
  setResolution(r: number) {
    saveResolution(r);
    this.resolution = loadResolution();
    for (const x of manager.sessions.values()) x.sendOutput();
    this.changed();
  }
  /** Back to the server's defaults. */
  reset() {
    this.prefs = null;
    saveStreamPrefs(null);
    saveResolution(null);
    this.resolution = loadResolution();
    // The host keeps a viewer's settings until told otherwise.
    for (const x of manager.sessions.values()) { x.sendStreamPrefs(); x.sendOutput(); }
    this.changed();
  }
})();
