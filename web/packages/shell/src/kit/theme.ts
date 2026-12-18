// The theme settings on the page: the tokens they set (tokens.css), and
// the colours worked out from the accent so any accent reads well: text
// on it (--on-accent), and the accent as text, links and focus rings
// (--accent-text, at least 4.5:1 against the panels, as WCAG asks of
// text).

import type { Theme } from '../shell/config';

type Rgb = [number, number, number];

/** #rgb or #rrggbb; null for anything else. */
export function parseHex(c: string): Rgb | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c.trim());
  if (!m) return null;
  const h = m[1].length === 3 ? [...m[1]].map((x) => x + x).join('') : m[1];
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
}

const hex = (c: Rgb) => '#' + c.map((x) => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, '0')).join('');

/** WCAG relative luminance. */
function luminance([r, g, b]: Rgb) {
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

const mix = (a: Rgb, b: Rgb, t: number): Rgb => [0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * t) as Rgb;

/** The panels' solid colour in each mode (tokens.css --surface-solid). */
const SURFACE: Record<'dark' | 'light', Rgb> = { dark: [0x1d, 0x1d, 0x26], light: [0xfa, 0xfa, 0xfc] };
const BLACK: Rgb = [0, 0, 0];
const WHITE: Rgb = [255, 255, 255];
const FALLBACK = '#8ca0ff';

export interface AccentColors {
  accent: string;
  /** Text and icons on the accent. */
  onAccent: string;
  /** The accent as text on the panels: the accent itself if it's readable,
   * else moved towards white (dark mode) or black (light) until it is. */
  accentText: string;
  /** A faint accent behind selected things. */
  accentWeak: string;
}

export function accentColors(accent: string, dark: boolean): AccentColors {
  const a = parseHex(accent) ?? parseHex(FALLBACK)!;
  const onAccent = contrast(a, BLACK) >= contrast(a, WHITE) ? '#000000' : '#ffffff';
  const surface = SURFACE[dark ? 'dark' : 'light'];
  const towards = dark ? WHITE : BLACK;
  let text = a;
  for (let t = 0.1; contrast(text, surface) < 4.5 && t <= 1; t += 0.1) text = mix(a, towards, t);
  return { accent: hex(a), onAccent, accentText: hex(text), accentWeak: `rgba(${a.join(', ')}, ${dark ? 0.22 : 0.16})` };
}

/** Put the theme settings on the page. */
export function applyTheme(t: Theme) {
  const root = document.documentElement;
  const dark = t.mode !== 'light';
  root.classList.toggle('light', !dark);
  root.classList.toggle('no-blur', !t.blur);
  root.classList.toggle('no-anim', t.animations === false);
  if (t.fontFamily) root.style.setProperty('--font-family', `${t.fontFamily}, system-ui, sans-serif`);
  else root.style.removeProperty('--font-family');
  // The title bar of WebDE's own window (installed as an app), and phones' status bar.
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', hex(SURFACE[dark ? 'dark' : 'light']));
  const c = accentColors(t.accent, dark);
  root.style.setProperty('--accent', c.accent);
  root.style.setProperty('--on-accent', c.onAccent);
  root.style.setProperty('--accent-text', c.accentText);
  root.style.setProperty('--accent-weak', c.accentWeak);
  root.style.setProperty('--radius', `${t.radius}px`);
  root.style.setProperty('--font-size', `${t.fontSize}px`);
}
