// A still of a window, from the last frame it drew (the switcher's cards,
// the task manager's previews).

import type { Win } from '@webde/client';

/** Draws `w`'s window (without its client-side shadow) into `c`, at most
 * `maxW` pixels wide. False when it has drawn nothing yet. */
export function drawThumbnail(w: Win, c: HTMLCanvasElement, maxW: number): boolean {
  const src = w.surface?.canvas;
  if (!src || !src.width || !src.height) return false;
  const g = w.geo, k = src.width / Math.max(1, w.surf?.w || src.width);
  const sx = (g?.x || 0) * k, sy = (g?.y || 0) * k;
  const sw = g ? g.w * k : src.width, sh = g ? g.h * k : src.height;
  const scale = Math.min(1, maxW / sw);
  c.width = Math.max(1, Math.round(sw * scale));
  c.height = Math.max(1, Math.round(sh * scale));
  c.getContext('2d')?.drawImage(src, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return true;
}
