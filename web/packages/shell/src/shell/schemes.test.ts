import { describe, expect, it } from 'vitest';
import { contrast, parseHex } from '@webde/kit/colors';
import { colorTokens } from '@webde/kit/theme';
import { BASE, BUILT_IN_SCHEMES, cleanScheme, colorsOf, isDark, parseScheme, WEBDE_SCHEME, withScheme } from './schemes';

const HEX = Array.from({ length: 16 }, (_, i) => `${i.toString(16)}${i.toString(16)}`.repeat(3));
const lines = (key = (i: number) => `base0${i.toString(16).toUpperCase()}`) => HEX.map((c, i) => `${key(i)}: "${c}"`).join('\n');

describe('a scheme file', () => {
  it('in the old style, the new one, and as JSON', () => {
    const colors = HEX.map((c) => `#${c}`);
    expect(parseScheme(`scheme: "Greys"\nauthor: "x"\n${lines()}`)).toEqual({ name: 'Greys', colors });
    expect(parseScheme(`system: "base16"\nname: 'Greys two'\nvariant: dark\npalette:\n${HEX.map((c, i) => `  base0${i.toString(16)}: "#${c}" # a note`).join('\n')}`)).toEqual({ name: 'Greys two', colors });
    expect(parseScheme(JSON.stringify({ name: 'G', ...Object.fromEntries(HEX.map((c, i) => [`base0${i.toString(16).toUpperCase()}`, c])) }))).toEqual({ name: 'G', colors });
  });
  it('with base24’s extra colours', () => expect(parseScheme(`${lines()}\nbase10: "123456"\nbase17: "123456"`).colors).toHaveLength(16));
  it('says what’s wrong', () => {
    expect(() => parseScheme('hello')).toThrow('No colours');
    expect(() => parseScheme(lines().replace(/base0A.*\n/, ''))).toThrow('base0A');
    expect(() => parseScheme(lines().replace('555555', '000001'))).toThrow('read');
  });
});

it('a stored scheme that isn’t one is WebDE’s own', () => {
  for (const bad of [null, 'nord', {}, { colors: ['#fff'] }, { colors: Array(16).fill('red') }]) expect(cleanScheme(bad)).toEqual(WEBDE_SCHEME);
  expect(cleanScheme({ name: 'X', colors: HEX }).colors[1]).toBe('#111111');
});

it('dark or light by its colours, not the mode', () => {
  expect(isDark({ mode: 'light', scheme: BUILT_IN_SCHEMES.nord })).toBe(true);
  expect(isDark({ mode: 'dark', scheme: BUILT_IN_SCHEMES.latte })).toBe(false);
  expect(isDark({ mode: 'light', scheme: WEBDE_SCHEME })).toBe(false);
  expect(colorsOf({ mode: 'light', scheme: WEBDE_SCHEME })[0]).toBe('#f0f0f3');
});

it('one added twice is there once, and names stay apart', () => {
  const a = { name: 'A', colors: HEX }, b = { name: 'A', colors: [...HEX].reverse() };
  const two = withScheme(withScheme([], a).list, b);
  expect(two.list.map((s) => s.name)).toEqual(['A', 'A 2']);
  expect(withScheme(two.list, a).list).toHaveLength(2);
});

it('text is readable in every scheme, with every accent of it', () => {
  // (The last: greys with little between them, as a picture may give Stylix.)
  const schemes = [...Object.values(BUILT_IN_SCHEMES), { name: 'Close', colors: '#303030 #3c3c3c #505050 #606060 #808080 #a0a0a0 #b0b0b0 #c0c0c0 #804040 #805040 #807040 #408040 #408080 #404080 #704080 #604030'.split(' ') }];
  for (const scheme of schemes) for (const accent of [...scheme.colors.slice(BASE.red), '#ffffaa', '#101040']) {
    const t = colorTokens({ mode: 'dark', scheme, accent });
    const on = (text: string, surface: string) => contrast(parseHex(t[text])!, parseHex(t[surface])!);
    for (const text of ['--text', '--text-weak', '--critical', '--ok', '--warning', '--accent-text', '--code-keyword']) for (const surface of ['--window-bg', '--surface-solid', '--surface-raised']) {
      expect(on(text, surface), `${scheme.name} ${accent}: ${text} on ${surface}`).toBeGreaterThanOrEqual(4.4);
    }
    for (const bar of ['--titlebar', '--titlebar-focused']) expect(on('--text', bar), `${scheme.name} ${accent}: ${bar}`).toBeGreaterThanOrEqual(4.4);
    expect(on('--on-accent', '--accent')).toBeGreaterThanOrEqual(4.4);
  }
});
