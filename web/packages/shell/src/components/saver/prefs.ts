// What this browser keeps for itself about animated wallpapers: whether they
// move here, how fast this device draws each, and which of the user's own it
// can't draw.

import { Emitter } from '@webde/client';
import { ownFile } from '../../shell/wallpapers';
import { fullSize, GraphicsLost, measure } from './shaders';
import { sources } from './sources';

const KEY = 'webde.animation';
/** The shader being tried right now, in case it takes the browser down. */
const TRYING = 'webde.animation.trying';
/** Speeds kept, the newest: each change to a shader has its own. */
const MAX_SPEEDS = 50;

/** auto: unless the device is too slow. */
export type Animate = 'auto' | 'on' | 'off';

/** A frame's time (ms), and how many pixels it had. */
interface Speed { ms: number; pixels: number }

class AnimationPrefs extends Emitter {
  animate: Animate = 'auto';
  /** By `sources.key`. */
  private speeds: Record<string, Speed> = {};
  /** Those that stopped this browser's graphics. */
  private unsafe: string[] = [];
  /** Being measured now. */
  private running = new Map<string, Promise<number>>();

  constructor() {
    super();
    this.read();
    sources.subscribe(() => this.changed());
  }

  private read() {
    try {
      const own = JSON.parse(localStorage.getItem(KEY) || '{}');
      if (own.animate === 'on' || own.animate === 'off') this.animate = own.animate;
      // (`speeds`, before: guesses for slow ones were far too high.)
      if (own.took && typeof own.took === 'object') this.speeds = own.took;
      if (Array.isArray(own.unsafe)) this.unsafe = own.unsafe;
    } catch { /* none */ }
  }

  private save() {
    this.speeds = Object.fromEntries(Object.entries(this.speeds).slice(-MAX_SPEEDS));
    localStorage.setItem(KEY, JSON.stringify({ animate: this.animate, took: this.speeds, unsafe: this.unsafe.slice(-MAX_SPEEDS) }));
    this.changed();
  }

  set(animate: Animate) { this.animate = animate; this.save(); }

  /** How long a frame of `id` takes at the screen's size now, in ms;
   * undefined: not measured. */
  speed(id: string): number | undefined {
    const s = this.speeds[sources.key(id)], [w, h] = fullSize(id);
    return s && s.pixels > 0 ? s.ms * w * h / s.pixels : undefined;
  }

  /** Measure it (again). Rejects where it can't be drawn. */
  measure(id: string): Promise<number> {
    const key = sources.key(id);
    let run = this.running.get(key);
    if (!run) {
      const [w, h] = fullSize(id);
      run = (ownFile(id) ? this.carefully(key, () => measure(id)) : measure(id)).then((ms) => {
        delete this.speeds[key]; // (so that it's the newest)
        this.speeds[key] = { ms, pixels: w * h };
        this.save();
        return ms;
      }).finally(() => this.running.delete(key));
      this.running.set(key, run);
    }
    return run;
  }

  /** Try one of the user's own shaders, that can be anything: if it takes the
   * browser or its graphics down, the next page to come by here knows. One tab
   * at a time, so a note that's there is one nobody took back. */
  private async carefully(key: string, test: () => Promise<number>): Promise<number> {
    const run = async () => {
      const left = localStorage.getItem(TRYING);
      if (left) { localStorage.removeItem(TRYING); this.distrust(left); }
      if (this.unsafe.includes(key)) throw new Error('it stopped this browser’s graphics before');
      const done = () => localStorage.removeItem(TRYING);
      localStorage.setItem(TRYING, key);
      window.addEventListener('pagehide', done);
      try {
        return await test();
      } catch (e) {
        if (e instanceof GraphicsLost) this.distrust(key);
        throw e;
      } finally {
        done();
        window.removeEventListener('pagehide', done);
      }
    };
    return navigator.locks ? navigator.locks.request(TRYING, run) : run();
  }

  private distrust(key: string) {
    if (!this.unsafe.includes(key)) this.unsafe.push(key);
    this.save();
  }

  /** It stopped the graphics while it moved. */
  stopped(id: string) { if (ownFile(id)) this.distrust(sources.key(id)); }
  isUnsafe(id: string) { return this.unsafe.includes(sources.key(id)); }
  /** Give it another try. */
  trust(id: string) { this.unsafe = this.unsafe.filter((k) => k !== sources.key(id)); this.save(); }

  /** Whether it can be drawn right now. (Those built in always can.) */
  usable(id: string) { return !ownFile(id) || (sources.has(id) && !this.isUnsafe(id) && this.speed(id) !== undefined); }

  /** Get one ready to draw: its code, and how heavy it is. Rejects, with the
   * reason, when it can't be drawn. */
  async ready(id: string) {
    if (!ownFile(id)) return;
    await sources.load(id);
    if (this.isUnsafe(id)) throw new Error('it stopped this browser’s graphics before');
    if (this.speed(id) === undefined) await this.measure(id);
  }
}

export const animationPrefs = new AnimationPrefs();

/** The system asks for less motion: nothing moves, whatever is set here. */
export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
