// What this browser keeps for itself about animated wallpapers: whether they
// move here, and how fast this device draws each.

import { Emitter } from '@webde/client';
import { fullSize, measure } from './shaders';

const KEY = 'webde.animation';

/** auto: unless the device is too slow. */
export type Animate = 'auto' | 'on' | 'off';

/** A frame's time (ms), and how many pixels it had. */
interface Speed { ms: number; pixels: number }

class AnimationPrefs extends Emitter {
  animate: Animate = 'auto';
  private speeds: Record<string, Speed> = {};
  /** Being measured now. */
  private running = new Map<string, Promise<number>>();

  constructor() {
    super();
    try {
      const own = JSON.parse(localStorage.getItem(KEY) || '{}');
      if (own.animate === 'on' || own.animate === 'off') this.animate = own.animate;
      if (own.speeds && typeof own.speeds === 'object') this.speeds = own.speeds;
    } catch { /* none */ }
  }

  private save() {
    localStorage.setItem(KEY, JSON.stringify({ animate: this.animate, speeds: this.speeds }));
    this.changed();
  }

  set(animate: Animate) { this.animate = animate; this.save(); }

  /** How long a frame of `id` takes at the screen's size now, in ms;
   * undefined: not measured. */
  speed(id: string): number | undefined {
    const s = this.speeds[id], [w, h] = fullSize();
    return s && s.pixels > 0 ? s.ms * w * h / s.pixels : undefined;
  }

  /** Measure it (again). Rejects without WebGL. */
  measure(id: string): Promise<number> {
    let run = this.running.get(id);
    if (!run) {
      const [w, h] = fullSize();
      run = measure(id).then((ms) => {
        this.speeds[id] = { ms, pixels: w * h };
        this.save();
        return ms;
      }).finally(() => this.running.delete(id));
      this.running.set(id, run);
    }
    return run;
  }
}

export const animationPrefs = new AnimationPrefs();

/** The system asks for less motion: nothing moves, whatever is set here. */
export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
