import { describe, expect, test } from 'vitest';
import { applyPatch, atPath, diff, equal, getPath, merge, patch } from './tree';

describe('merge', () => {
  test('objects merge key by key', () => {
    expect(merge({ bar: { size: 40, side: 'bottom' }, theme: 'dark' }, { bar: { size: 48 } }))
      .toEqual({ bar: { size: 48, side: 'bottom' }, theme: 'dark' });
  });

  test('a list replaces the one below', () => {
    expect(merge({ pinned: ['foot', 'mpv'] }, { pinned: ['foot'] })).toEqual({ pinned: ['foot'] });
  });

  test('nothing on top leaves the value, null replaces it', () => {
    expect(merge({ a: 1 }, undefined)).toEqual({ a: 1 });
    expect(merge({ a: 1 }, { a: null })).toEqual({ a: null });
  });

  test('neither side is changed', () => {
    const base = { bar: { size: 40 } }, over = { bar: { side: 'top' } };
    merge(base, over);
    expect([base, over]).toEqual([{ bar: { size: 40 } }, { bar: { side: 'top' } }]);
  });
});

describe('equal', () => {
  test.each([
    ['the order of keys does not matter', { a: 1, b: 2 }, { b: 2, a: 1 }, true],
    ['the order of a list does', [1, 2], [2, 1], false],
    ['a key more', { a: 1 }, { a: 1, b: undefined }, false],
    ['a list is not an object', [], {}, false],
    ['null is not an object', null, {}, false],
    ['deep inside', { a: [{ b: 1 }] }, { a: [{ b: 1 }] }, true],
  ])('%s', (_, a, b, same) => expect(equal(a, b)).toBe(same));
});

describe('diff', () => {
  test('keeps only what differs', () => {
    expect(diff({ bar: { size: 48, side: 'bottom' }, theme: 'dark' }, { bar: { size: 40, side: 'bottom' }, theme: 'dark' }))
      .toEqual({ bar: { size: 48 } });
  });

  test('is undefined when nothing does', () => {
    expect(diff({ bar: { size: 40 } }, { bar: { size: 40 }, theme: 'dark' })).toBeUndefined();
  });

  test('merged back on the base, it gives the value again', () => {
    const base = { bar: { size: 40, side: 'bottom' }, pinned: ['a'] }, v = { bar: { size: 48, side: 'bottom' }, pinned: [], extra: true };
    expect(merge(base, diff(v, base))).toEqual(v);
  });
});

test('atPath and getPath take dotted paths', () => {
  expect(atPath('a.b', 1)).toEqual({ a: { b: 1 } });
  expect(getPath({ a: { b: 1 } }, 'a.b')).toBe(1);
  expect(getPath({ a: 1 }, 'a.b.c')).toBeUndefined();
});

test('a patch says what differs, and makes one of the other', () => {
  const from = { theme: { mode: 'dark', radius: 4, scheme: { name: 'A' } }, pinned: [1, 2], gone: { x: 1 }, same: { y: [1] } };
  const to = { theme: { mode: 'light', radius: 4 }, pinned: [2], same: { y: [1] }, fresh: { z: 1 } };
  const p = patch(from, to);
  expect(p).toEqual({ theme: { mode: 'light', scheme: null }, pinned: [2], gone: null, fresh: { z: 1 } });
  expect(applyPatch(from, p)).toEqual(to);
  expect(patch(to, to)).toEqual({});
  expect(patch({ a: undefined }, {}), 'undefined is not there').toEqual({});
});

test('two patches to the same thing both count', () => {
  const was = { theme: { mode: 'dark', radius: 4 }, icons: [1] };
  const one = patch(was, { theme: { mode: 'light', radius: 4 }, icons: [1] });
  const other = patch(was, { theme: { mode: 'dark', radius: 9 }, icons: [1, 2] });
  expect(applyPatch(applyPatch(was, one), other)).toEqual({ theme: { mode: 'light', radius: 9 }, icons: [1, 2] });
});
