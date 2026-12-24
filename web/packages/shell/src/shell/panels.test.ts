import { beforeEach, expect, test } from 'vitest';
import { DEFAULT_CONFIG } from './config';
import { panels, SlowBrowser } from './panels';

/** Frames `ms` apart, for `seconds`: whether that's too slow. */
function drawn(b: SlowBrowser, from: number, seconds: number, ms: number) {
  let slow = false;
  for (let t = from; t < from + seconds * 1000; t += ms) slow = b.frame(t, ms) || slow;
  return slow;
}

test('a browser that keeps falling behind is slow, not one busy for a moment', () => {
  expect(drawn(new SlowBrowser(), 0, 10, 66)).toBe(true);
  expect(drawn(new SlowBrowser(), 0, 60, 33), '30 a second').toBe(false);
  expect(drawn(new SlowBrowser(), 0, 4, 100), 'for four seconds').toBe(false);
  const b = new SlowBrowser();
  for (let minute = 0; minute < 10; minute++) {
    expect(drawn(b, minute * 60_000, 2.5, 100), 'now and then').toBe(false);
    expect(drawn(b, minute * 60_000 + 2500, 57, 17)).toBe(false);
  }
});

const glass = DEFAULT_CONFIG.theme, solid = { ...glass, blur: false };
beforeEach(() => panels.choose('auto'));

test('Automatic is solid once this browser was too slow, until it’s tried again', () => {
  expect(panels.translucent(glass)).toBe(true);
  panels.tooSlow();
  expect([panels.translucent(glass), panels.gaveUp(glass)]).toEqual([false, true]);
  panels.choose('on');
  expect([panels.translucent(glass), panels.gaveUp(glass)]).toEqual([true, false]);
  panels.tooSlow();
  panels.choose('auto');
  expect(panels.translucent(glass)).toBe(true);
});

test('off for every browser stays so until one chooses for itself', () => {
  localStorage.removeItem('webde.panels');
  dispatchEvent(new StorageEvent('storage', { key: 'webde.panels' }));
  expect([panels.choice(glass), panels.choice(solid)]).toEqual(['auto', 'off']);
  expect(panels.translucent(solid)).toBe(false);
  panels.choose('on');
  expect(panels.translucent(solid)).toBe(true);
});
