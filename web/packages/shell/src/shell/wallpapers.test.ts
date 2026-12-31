import { describe, expect, test } from 'vitest';
import { wallpaperUrl } from '@webde/client';
import { BUILT_IN, shaderOf, speedOf, wallpaperCss, wallpaperName, WALLPAPERS, withCurrent, without } from './wallpapers';

const list = [...BUILT_IN];

describe('names', () => {
  test.each([
    [wallpaperUrl('/usr/share/backgrounds/blue-hills_4k.jpg'), 'Blue hills 4k'],
    [wallpaperUrl('/home/me/Été & co.png'), 'Été & co'],
    ['https://example.org/pictures/sea%20view.webp?w=1', 'Sea view'],
    ['https://example.org/', 'example.org'],
    ['https://example.org/%zz.png', 'Picture'],
    ['data:image/png;base64,AAAA', 'Picture'],
    ['#2c4a52', '#2c4a52'],
    ['linear-gradient(160deg, #f1efe9, #dcd8ce)', 'Custom'],
  ])('%s', (value, name) => expect(wallpaperName(value)).toBe(name));
});

describe('the saved list', () => {
  test('one of your own from before joins it, once', () => {
    const joined = withCurrent(list, '#223344');
    expect(joined).toEqual([...list, { name: '#223344', value: '#223344' }]);
    expect(withCurrent(joined, '#223344')).toBe(joined);
    expect(withCurrent(list, 'dusk')).toBe(list);
  });

  test('removing the one in use goes to its neighbour', () => {
    expect(without(list, 'ocean', 'ocean').current).toBe('forest');
    expect(without(list, 'paper', 'paper').current).toBe('shader:tides');
    expect(without(list, 'shader:lights', 'shader:lights').current).toBe('shader:tides');
    expect(without(list, 'aurora', 'dusk').current).toBe('aurora');
    expect(without(list, 'aurora', 'dusk').list).toHaveLength(list.length - 1);
  });

  test('the last one stays', () => {
    expect(without([list[0]], 'aurora', 'aurora')).toEqual({ list: [list[0]], current: 'aurora' });
  });
});

test('animated ones have a plain picture too', () => {
  expect(shaderOf('shader:tides')).toBe('tides');
  expect(wallpaperCss('shader:tides')).toContain('gradient');
  expect(shaderOf('shader:file/My waves.glsl')).toBe('file/My waves.glsl');
  expect(wallpaperName('shader:file/My waves.glsl')).toBe('My waves');
  expect(wallpaperName('shader:file/Silk/Silk.glsl')).toBe('Silk');
  for (const other of ['dusk', 'shader:', 'shader:unknown', 'shader:toString', 'shader:file/']) expect(shaderOf(other)).toBeNull();
  expect(wallpaperCss('shader:unknown')).toBe(WALLPAPERS.aurora);
});

test('as CSS', () => {
  expect(wallpaperCss('dusk')).toBe(WALLPAPERS.dusk);
  expect(wallpaperCss('')).toBe(WALLPAPERS.aurora);
  expect(wallpaperCss('teal')).toBe('teal');
  expect(wallpaperCss('https://example.org/a"b.png')).toContain('url("https://example.org/a%22b.png")');
  expect(wallpaperCss(wallpaperUrl('/a b.png'), true)).toContain('url("/api/wallpaper?path=%2Fa%20b.png&size=480")');
  // The whole one over the small one, which is there sooner.
  expect(wallpaperCss(wallpaperUrl('/a.png')).match(/size=\d+/g)).toEqual([expect.not.stringMatching(/=480$/), 'size=480']);
});

test('how fast one moves', () => {
  const list = [{ name: 'a', value: 'a', speed: 0.5 }, { name: 'b', value: 'b' }, { name: 'c', value: 'c', speed: 99 }, { name: 'd', value: 'd', speed: -1 }];
  expect(['a', 'b', 'c', 'd', 'gone'].map((v) => speedOf(list, v))).toEqual([0.5, 1, 2, 1, 1]);
});
