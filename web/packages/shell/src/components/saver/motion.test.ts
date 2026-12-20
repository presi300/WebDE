import { describe, expect, test } from 'vitest';
import { framesDue, KeepsUp, LEVELS, ShaderClock, startLevel, weight } from './motion';

const run = (c: ShaderClock, seconds: number, moving: boolean) => {
  let going = true;
  for (let t = 0; t < seconds; t += 1 / 30) going = c.step(1 / 30, moving);
  return going;
};

describe('a shader’s clock', () => {
  test('gets going, then comes to rest within a few seconds, never jumping', () => {
    const c = new ShaderClock(24);
    run(c, 8, true);
    expect(c.speed).toBeGreaterThan(0.99);
    let before = c.time, step = Infinity;
    for (let i = 0; i < 200 && c.step(1 / 30, false); i++) {
      const now = c.time - before;
      expect(now).toBeLessThanOrEqual(step);
      [before, step] = [c.time, now];
    }
    expect(c.speed).toBe(0);
    const rest = c.time;
    expect(run(c, 1, false)).toBe(false);
    expect(c.time).toBe(rest);
  });

  test('a long gap doesn’t make it jump', () => {
    const c = new ShaderClock(0);
    run(c, 8, true);
    const before = c.time;
    c.step(3600, true);
    expect(c.time - before).toBeLessThan(0.2);
  });
});

test('fewer pixels for a slower device, and none moving on one far too slow', () => {
  expect([2, 10, 15, 40, 80, 200, 400].map(startLevel)).toEqual([0, 0, 1, 2, 3, 3, null]);
  expect([1, 8, 30].map(weight)).toEqual(['light', 'fine', 'heavy']);
  expect(LEVELS[0]).toBe(1);
});

test('notices a device that doesn’t keep up, not a tab that was hidden', () => {
  const slow = new KeepsUp(), fast = new KeepsUp();
  const said = (k: KeepsUp, ms: number) => Array.from({ length: 200 }, () => k.frame(ms)).some(Boolean);
  expect(said(slow, 60)).toBe(true);
  expect(said(fast, 17)).toBe(false);
  expect(said(fast, 34)).toBe(false);
  expect(said(fast, 5000)).toBe(false);
});

test('slower and faster', () => {
  const slow = new ShaderClock(0), usual = new ShaderClock(0);
  slow.pace = 0.5;
  run(slow, 8, true);
  run(usual, 8, true);
  expect(slow.time / usual.time).toBeCloseTo(0.5);
  expect([0.01, 1 / 30 - 0.002, 1 / 30, 2 / 30, 5].map(framesDue)).toEqual([0, 1, 1, 2, 3]);
});
