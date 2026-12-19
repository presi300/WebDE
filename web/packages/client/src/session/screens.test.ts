import { describe, expect, it } from 'vitest';
import { screenSize } from './screens';

describe('the size a screen is shared in', () => {
  it('is the screen’s own when that’s small enough', () => {
    expect(screenSize(1920, 1080)).toEqual([1920, 1080]);
    expect(screenSize(801, 601)).toEqual([800, 600]);
  });
  it('is never more than 1920×1080 pixels, in the screen’s shape', () => {
    expect(screenSize(3840, 2160)).toEqual([1920, 1080]);
    expect(screenSize(1080, 1920)).toEqual([1080, 1920]);
    for (const [w, h] of [[1920, 1200], [3440, 1440], [2560, 1600], [5000, 20]]) {
      const [sw, sh] = screenSize(w, h);
      expect(sw * sh).toBeLessThanOrEqual(1920 * 1080);
      expect(Math.max(sw, sh)).toBeLessThanOrEqual(1920);
      expect(sw % 2 + sh % 2).toBe(0);
    }
  });
});
