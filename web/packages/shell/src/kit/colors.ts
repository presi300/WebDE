// Sums with colours: reading, mixing, and the contrast between two.

export type Rgb = [number, number, number];

/** #rgb or #rrggbb; null for anything else. */
export function parseHex(c: string): Rgb | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c.trim());
  if (!m) return null;
  const h = m[1].length === 3 ? [...m[1]].map((x) => x + x).join('') : m[1];
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
}

export const hex = (c: Rgb) => '#' + c.map((x) => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, '0')).join('');

/** WCAG relative luminance. */
export function luminance([r, g, b]: Rgb) {
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG contrast ratio, 1 to 21. */
export function contrast(a: Rgb, b: Rgb) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

export const mix = (a: Rgb, b: Rgb, t: number): Rgb => [0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * t) as Rgb;

export const BLACK: Rgb = [0, 0, 0];
export const WHITE: Rgb = [255, 255, 255];

/** What WCAG asks of text. */
export const READABLE = 4.5;

/** `c` as text on `surface`: itself if it's readable, else moved towards
 * white (`dark`: the surface is) or black until it is. */
export function readable(c: Rgb, surface: Rgb, dark: boolean): Rgb {
  let text = c;
  for (let t = 0.1; contrast(text, surface) < READABLE && t <= 1; t += 0.1) text = mix(c, dark ? WHITE : BLACK, t);
  return text;
}
