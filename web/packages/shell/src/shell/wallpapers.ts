// Wallpapers: the built-in ones, the saved list, and a wallpaper as CSS.
//
// A wallpaper is one string: a built-in one's id, a colour, a picture's URL
// (on the server: wallpaperUrl in the client library) or any other CSS
// background.

import { WALLPAPER_URL } from '@webde/client';

/** One in the saved list (Settings → Appearance). */
export interface SavedWallpaper { name: string; value: string }

export const WALLPAPERS: Record<string, string> = {
  aurora: 'radial-gradient(circle at 20% 25%, #3a2d6b 0, transparent 45%), radial-gradient(circle at 80% 70%, #1d4d63 0, transparent 50%), #16161d',
  dusk: 'linear-gradient(160deg, #2b1a3d 0%, #5b2a4a 45%, #c76b4b 100%)',
  ocean: 'radial-gradient(ellipse at 30% 110%, #0f6e8c 0, transparent 60%), linear-gradient(180deg, #071a2b, #0b2f45)',
  forest: 'radial-gradient(circle at 70% 20%, #3f6b3a 0, transparent 45%), linear-gradient(200deg, #0f1f14, #1d3524)',
  slate: 'linear-gradient(135deg, #23262e, #343946)',
  paper: 'linear-gradient(160deg, #f1efe9, #dcd8ce)',
};

/** The built-in ones, as the saved list starts. */
export const BUILT_IN: readonly SavedWallpaper[] = Object.keys(WALLPAPERS).map((id) => ({ name: id[0].toUpperCase() + id.slice(1), value: id }));

/** The longest side a picture from the server is asked for at: a few steps,
 * so the browser's cache serves most screens and zoom levels again. */
const SCREEN_STEPS = [1920, 2560, 3840];
const PREVIEW_SIZE = 480;

/** How big a wide (16:9) picture has to be to cover this screen. */
function screenSize(): number {
  const wide = Math.max(screen.width, screen.height * 16 / 9) * devicePixelRatio;
  return SCREEN_STEPS.find((s) => s >= wide) ?? SCREEN_STEPS[SCREEN_STEPS.length - 1];
}

/** The wallpaper as a CSS background; `preview`: for a small picture of it. */
export function wallpaperCss(w: string, preview = false): string {
  if (Object.hasOwn(WALLPAPERS, w)) return WALLPAPERS[w];
  if (/^(https?:|data:|\/)/.test(w)) {
    const url = w.startsWith(WALLPAPER_URL) ? `${w}&size=${preview ? PREVIEW_SIZE : screenSize()}` : w;
    return `center / cover no-repeat url("${url.replace(/"/g, '%22')}"), #111`;
  }
  return w || WALLPAPERS.aurora;
}

/** What to call a wallpaper of one's own: its file's name, or the colour. */
export function wallpaperName(value: string): string {
  if (value.startsWith('data:')) return 'Picture';
  if (/^(https?:|\/)/.test(value)) {
    try {
      const url = new URL(value, 'http://server');
      const file = (value.startsWith(WALLPAPER_URL) ? url.searchParams.get('path')! : decodeURIComponent(url.pathname)).split('/').pop()!;
      const name = file.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/[-_]+/g, ' ').trim();
      return name ? name[0].toUpperCase() + name.slice(1) : url.host;
    } catch { return 'Picture'; }
  }
  return value.length <= 24 ? value : 'Custom';
}

/** The list with the wallpaper in use in it: one set before there was a
 * list, or by the system's defaults, joins it. */
export function withCurrent(list: SavedWallpaper[], current: string): SavedWallpaper[] {
  return !current || list.some((w) => w.value === current) ? list : [...list, { name: wallpaperName(current), value: current }];
}

/** Without one of them, and which is in use then: the one after it (or
 * before), if it was the one removed. The last can't be removed. */
export function without(list: SavedWallpaper[], current: string, value: string): { list: SavedWallpaper[]; current: string } {
  const left = list.filter((w) => w.value !== value);
  if (!left.length) return { list, current };
  const at = Math.min(list.findIndex((w) => w.value === value), left.length - 1);
  return { list: left, current: current === value ? left[at].value : current };
}
