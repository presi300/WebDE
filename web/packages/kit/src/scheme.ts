// A colour scheme: sixteen colours, as in base16. The first eight go from the
// background to the text (window, panel, selection, comments, weak text, text,
// two brighter), the others are red, orange, yellow, green, cyan, blue, purple
// and brown.

import { luminance, parseHex } from './colors';

export interface Scheme {
  name: string;
  /** Sixteen, as #rrggbb; none: WebDE's own, dark or light by the theme's `mode`. */
  colors: string[];
}

/** One of the sixteen, by what it's for. */
export const BASE = { window: 0, panel: 1, selection: 2, comment: 3, weak: 4, text: 5, red: 8, orange: 9, yellow: 10, green: 11, cyan: 12, blue: 13, purple: 14 } as const;

/** Dark or light: a scheme says so by its colours, WebDE's own by `mode`. */
export function isDark(t: { mode: 'dark' | 'light'; scheme: Scheme }): boolean {
  const c = t.scheme.colors;
  if (!c.length) return t.mode !== 'light';
  return luminance(parseHex(c[BASE.window])!) < luminance(parseHex(c[BASE.text])!);
}
