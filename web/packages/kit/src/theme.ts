// The theme settings on the page: the tokens they set (tokens.css), and
// the colours worked out from the accent so any accent reads well: text
// on it (--on-accent), and the accent as text, links and focus rings
// (--accent-text, at least 4.5:1 against the panels, as WCAG asks of
// text). A colour scheme (scheme.ts) sets the palette too.

import { BASE, isDark, type Scheme } from './scheme';
import { BLACK, contrast, hex, mix, parseHex, READABLE, readable, WHITE, type Rgb } from './colors';

/** The panels' solid colour in each mode (tokens.css --surface-solid). */
const SURFACE: Record<'dark' | 'light', Rgb> = { dark: [0x1d, 0x1d, 0x26], light: [0xfa, 0xfa, 0xfc] };
const FALLBACK = '#8ca0ff';

/** What `applyTheme` puts on the page. */
export interface KitTheme {
  /** WebDE's own colours, dark or light (a scheme is one or the other). */
  mode: 'dark' | 'light';
  /** `{ name: '', colors: [] }`: WebDE's own. */
  scheme: Scheme;
  /** As #rrggbb. */
  accent: string;
  /** Panels are see-through. */
  blur: boolean;
  animations: boolean;
  /** '' = the system's. */
  fontFamily: string;
  /** Text size and corners, in px. */
  fontSize: number;
  radius: number;
}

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

/** `surface`: the panels', if it isn't WebDE's own. */
export function accentColors(accent: string, dark: boolean, surface: Rgb = SURFACE[dark ? 'dark' : 'light']): AccentColors {
  const a = parseHex(accent) ?? parseHex(FALLBACK)!;
  const onAccent = contrast(a, BLACK) >= contrast(a, WHITE) ? '#000000' : '#ffffff';
  return { accent: hex(a), onAccent, accentText: hex(readable(a, surface, dark)), accentWeak: `rgba(${a.join(', ')}, ${dark ? 0.22 : 0.16})` };
}

/** The tokens (tokens.css) a scheme sets: its sixteen colours as surfaces,
 * text and states, moved where the text wouldn't be readable. None for
 * WebDE's own: that's tokens.css as it is. */
export function schemeTokens(scheme: Scheme, accent: string): Record<string, string> {
  if (!scheme.colors.length) return {};
  const dark = isDark({ mode: 'dark', scheme });
  const base = scheme.colors.map((c) => parseHex(c)!);
  const of = (name: keyof typeof BASE) => base[BASE[name]];
  const window = of('window'), panel = of('panel'), raised = mix(panel, of('selection'), 0.5);
  // (Readable on the panels' lightest, or in a light one darkest, is
  // readable on all of them.)
  const on = (c: Rgb) => readable(c, raised, dark);
  const text = on(of('text'));
  const faint = (alpha: number) => `rgba(${text.map(Math.round).join(', ')}, ${alpha})`;
  // Title bars: the selection's colour with some of the accent, as much as
  // the title stays readable on.
  const a = parseHex(accent) ?? of('blue');
  const titlebar = (most: number) => {
    for (let share = most; share > 0; share -= 0.04) {
      const c = mix(of('selection'), a, share);
      if (contrast(c, text) >= READABLE) return hex(c);
    }
    return hex(contrast(of('selection'), text) >= READABLE ? of('selection') : raised);
  };
  return {
    '--bg': hex(mix(window, BLACK, dark ? 0.35 : 0.05)),
    '--surface': `rgba(${panel.join(', ')}, 0.86)`,
    '--surface-solid': hex(panel),
    '--surface-raised': hex(raised),
    '--window-bg': hex(window),
    '--border': faint(0.13),
    '--border-strong': faint(0.27),
    '--text': hex(text),
    '--text-weak': hex(on(mix(text, raised, 0.36))),
    '--text-disabled': faint(0.4),
    '--hover': faint(0.07),
    '--pressed': faint(0.13),
    '--critical': hex(on(of('red'))),
    '--ok': hex(on(of('green'))),
    '--warning': hex(on(of('yellow'))),
    '--code-keyword': hex(on(of('purple'))),
    '--code-type': hex(on(of('cyan'))),
    '--code-number': hex(on(of('orange'))),
    '--code-call': hex(on(of('blue'))),
    '--code-name': hex(on(of('green'))),
    '--titlebar': titlebar(0.06),
    '--titlebar-focused': titlebar(0.26),
  };
}

/** A theme's colours, as tokens: for the page, or a part of it with the
 * class k-dark or k-light (Settings' pictures of the schemes). */
export function colorTokens(t: Pick<KitTheme, 'mode' | 'scheme' | 'accent'>): Record<string, string> {
  const tokens = schemeTokens(t.scheme, t.accent);
  const c = accentColors(t.accent, isDark(t), parseHex(tokens['--surface-raised'] ?? '') ?? undefined);
  return { ...tokens, '--accent': c.accent, '--on-accent': c.onAccent, '--accent-text': c.accentText, '--accent-weak': c.accentWeak };
}

/** The colours put on the page last, to take away what the next leaves out. */
let put: string[] = [];

/** Put the theme settings on the page. */
export function applyTheme(t: KitTheme) {
  const root = document.documentElement;
  const dark = isDark(t);
  root.classList.toggle('light', !dark);
  root.classList.toggle('no-blur', !t.blur);
  root.classList.toggle('no-anim', t.animations === false);
  if (t.fontFamily) root.style.setProperty('--font-family', `${t.fontFamily}, system-ui, sans-serif`);
  else root.style.removeProperty('--font-family');
  const tokens = colorTokens(t);
  // (A scheme's see-through one would win over tokens.css's solid one.)
  if (!t.blur) delete tokens['--surface'];
  for (const name of put) if (!(name in tokens)) root.style.removeProperty(name);
  for (const [name, value] of Object.entries(tokens)) root.style.setProperty(name, value);
  put = Object.keys(tokens);
  // The title bar of WebDE's own window (installed as an app), and phones' status bar.
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', tokens['--surface-solid'] ?? hex(SURFACE[dark ? 'dark' : 'light']));
  root.style.setProperty('--radius', `${t.radius}px`);
  root.style.setProperty('--font-size', `${t.fontSize}px`);
}
