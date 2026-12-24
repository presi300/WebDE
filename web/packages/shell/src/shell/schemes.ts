// Colour schemes: sixteen colours each, as in base16, which Stylix and many
// apps' themes use. The first eight go from the background to the text
// (window, panel, selection, comments, weak text, text, two brighter), the
// others are red, orange, yellow, green, cyan, blue, purple and brown. A
// scheme is dark or light by its background. WebDE's own two are drawn from
// kit/tokens.css; their colours here are for apps.

import type { Theme } from './config';
import { contrast, luminance, parseHex } from '../kit/colors';

export interface Scheme {
  name: string;
  /** Sixteen, as #rrggbb; none: WebDE's own, dark or light by the theme's `mode`. */
  colors: string[];
}

/** One of the sixteen, by what it's for. */
export const BASE = { window: 0, panel: 1, selection: 2, comment: 3, weak: 4, text: 5, red: 8, orange: 9, yellow: 10, green: 11, cyan: 12, blue: 13, purple: 14 } as const;
const COUNT = 16;

export const WEBDE_SCHEME: Scheme = { name: '', colors: [] };

const scheme = (name: string, colors: string): Scheme => ({ name, colors: colors.split(' ').map((c) => `#${c}`) });

/** WebDE's own, for apps (its page has tokens.css). */
const WEBDE: Record<Theme['mode'], Scheme> = {
  dark: scheme('WebDE dark', '1e1e26 272732 343442 5a5a6a a3a3ab ececf1 f4f4f8 ffffff ff5c5c f3b982 ffb547 3ccf8e 7fd3e6 8ca0ff c9a8ff b98a6a'),
  light: scheme('WebDE light', 'f0f0f3 fafafc dcdce5 b4b4c0 6b6b78 1b1b21 101014 000000 d23434 964600 a86400 17935c 0a6579 5468d8 7432b4 7a5a3a'),
};

/** The others that come with WebDE, by id. */
export const BUILT_IN_SCHEMES: Readonly<Record<string, Scheme>> = {
  nord: scheme('Nord', '2e3440 3b4252 434c5e 4c566a d8dee9 e5e9f0 eceff4 8fbcbb bf616a d08770 ebcb8b a3be8c 88c0d0 81a1c1 b48ead 5e81ac'),
  gruvbox: scheme('Gruvbox dark', '282828 3c3836 504945 665c54 bdae93 d5c4a1 ebdbb2 fbf1c7 fb4934 fe8019 fabd2f b8bb26 8ec07c 83a598 d3869b d65d0e'),
  latte: scheme('Catppuccin Latte', 'eff1f5 e6e9ef ccd0da bcc0cc acb0be 4c4f69 dc8a78 7287fd d20f39 fe640b df8e1d 40a02b 179299 1e66f5 8839ef dd7878'),
};

/** A stored scheme, checked: WebDE's own for anything that isn't one. */
export function cleanScheme(raw: unknown): Scheme {
  const s = (raw && typeof raw === 'object' ? raw : {}) as Partial<Scheme>;
  const colors = (Array.isArray(s.colors) ? s.colors : []).slice(0, COUNT).map((c) => `#${String(c).trim().replace(/^#/, '').toLowerCase()}`);
  if (colors.length < COUNT || !colors.every((c) => c.length === 7 && parseHex(c))) return WEBDE_SCHEME;
  return { name: String(s.name ?? '') || 'Custom', colors };
}

export const sameColors = (a: Scheme, b: Scheme) => a.colors.length === b.colors.length && a.colors.every((c, i) => c === b.colors[i]);

/** Dark or light: a scheme says so by its colours, WebDE's own by `mode`. */
export function isDark(t: Pick<Theme, 'mode' | 'scheme'>): boolean {
  const c = t.scheme.colors;
  if (!c.length) return t.mode !== 'light';
  return luminance(parseHex(c[BASE.window])!) < luminance(parseHex(c[BASE.text])!);
}

/** The sixteen in use, WebDE's own too. */
export const colorsOf = (t: Pick<Theme, 'mode' | 'scheme'>): string[] => (t.scheme.colors.length ? t.scheme : WEBDE[isDark(t) ? 'dark' : 'light']).colors;

/** The accents a scheme offers: its own colours. */
export const schemeAccents = (s: Scheme) => (['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple'] as const)
  .map((name) => ({ name: name[0].toUpperCase() + name.slice(1), color: s.colors[BASE[name]] }));

/** The lowest contrast of its text on its windows a scheme can be added
 * with: below it, someone has mixed the colours up. */
const LEAST_CONTRAST = 2.5;

/** A scheme from a base16 or base24 file (YAML or JSON, new or old style);
 * throws what's wrong with it. */
export function parseScheme(text: string): Scheme {
  const colors: string[] = [];
  for (const [, at, color] of text.matchAll(/\bbase0([0-9a-f])\b["']?\s*[:=]\s*["']?#?([0-9a-f]{6})\b/gi)) colors[parseInt(at, 16)] ??= `#${color.toLowerCase()}`;
  const missing = Array.from({ length: COUNT }, (_, i) => i).filter((i) => !colors[i]).map((i) => `base0${i.toString(16).toUpperCase()}`);
  if (missing.length === COUNT) throw new Error('No colours were found. A base16 scheme contains lines such as base00: "1e1e26".');
  if (missing.length) throw new Error(`Some colours are missing: ${missing.join(', ')}.`);
  if (contrast(parseHex(colors[BASE.window])!, parseHex(colors[BASE.text])!) < LEAST_CONTRAST) throw new Error('The text colour (base05) isn’t readable on the background colour (base00).');
  // (Older files call the name `scheme`; in newer ones `system` says base16.)
  const name = /^[\s{,"']*(?:name|scheme)["']?\s*:\s*(?:"([^"\n]*)"|'([^'\n]*)'|([^#,\n]*))/im.exec(text);
  return { name: (name?.[1] ?? name?.[2] ?? name?.[3] ?? '').trim() || 'My scheme', colors };
}

/** `s` in the saved list, under a name no other has. */
export function withScheme(list: Scheme[], s: Scheme): { list: Scheme[]; added: Scheme } {
  const same = list.find((x) => sameColors(x, s));
  if (same) return { list, added: same };
  let name = s.name;
  for (let n = 2; list.some((x) => x.name === name); n++) name = `${s.name} ${n}`;
  const added = { ...s, name };
  return { list: [...list, added], added };
}
