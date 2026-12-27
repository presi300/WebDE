// This browser's streaming choices, as something to watch: Settings and the
// quick settings change them, and every session hears at once.

import type { GamesStream } from '../api';
import { Emitter } from '../store';
import { manager } from './manager';
import { loadResolution, loadStreamPrefs, saveResolution, saveStreamPrefs, type OwnStream } from './prefs';

class StreamPrefs extends Emitter {
  /** This browser's own choices (null: the server's for everything). */
  prefs = loadStreamPrefs();
  resolution = loadResolution();
  update(p: OwnStream) {
    this.prefs = { ...(this.prefs || {}), ...p };
    saveStreamPrefs(this.prefs);
    for (const x of manager.sessions.values()) x.sendStreamPrefs();
    this.changed();
  }
  /** For games, videos and full-screen windows alone; undefined: as for
   * everything else. */
  updateGames(p: Partial<GamesStream>) {
    const games = Object.fromEntries(Object.entries({ ...this.prefs?.games, ...p }).filter(([, v]) => v !== undefined));
    this.update({ games });
  }
  /** Games as everything else again. */
  resetGames() {
    const { games: _, games_quality: __, ...rest } = this.prefs || {};
    this.prefs = rest;
    this.update({});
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
}
export const streamPrefs = new StreamPrefs();
