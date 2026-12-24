// How heavy an animated wallpaper is here, and what comes of it, in words.

import { hopeless, startLevel, weight } from '../saver/motion';
import type { Animate } from '../saver/prefs';

export const frameTime = (ms: number) => `${ms < 1 ? 'under 1' : ms < 10 ? ms.toFixed(1) : Math.round(ms)} ms per frame`;

export function comesOfIt(ms: number, animate: Animate): string {
  const level = startLevel(ms);
  if (animate === 'off') return 'Animation is off in this browser.';
  if (hopeless(ms)) return 'This device is too slow to animate it, so it stays still.';
  if (level === null) return animate === 'auto' ? 'This device is too slow to animate it smoothly, so it stays still.' : 'It may stutter.';
  return level > 0 ? 'It’s shown at a lower resolution to stay smooth.' : 'It runs at full quality.';
}

export const heaviness = (ms: number) => (startLevel(ms) === null ? 'too slow' : weight(ms));
