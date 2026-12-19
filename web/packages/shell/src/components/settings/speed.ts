// How heavy an animated wallpaper is here, and what comes of it, in words.

import { hopeless, startLevel, weight } from '../saver/motion';
import type { Animate } from '../saver/prefs';

export const frameTime = (ms: number) => `${ms < 1 ? 'under 1' : ms < 10 ? ms.toFixed(1) : Math.round(ms)} ms a frame`;

export function comesOfIt(ms: number, animate: Animate): string {
  const level = startLevel(ms);
  if (animate === 'off') return 'Animation is off in this browser.';
  if (hopeless(ms)) return 'That’s too slow to move at all here, so it stays still.';
  if (level === null) return animate === 'auto' ? 'That’s too slow, so it stays still.' : 'It may stutter.';
  return level > 0 ? 'It’s drawn with fewer pixels to keep it smooth.' : 'It runs at full quality.';
}

export const heaviness = (ms: number) => (startLevel(ms) === null ? 'too slow' : weight(ms));
