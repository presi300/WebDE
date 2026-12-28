// A still of a window, from the last frame it drew (the switcher's cards,
// the task manager's previews), and a window's icon.

import { useLayoutEffect, useRef, useState } from 'react';
import { AppWindow } from 'lucide-react';
import type { Win } from '@webde/client';
import { Icon } from '@webde/kit';
import { AppIcon } from '../ui';
import { WEB_ICONS } from './Windows';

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

/** What stands in for a shell window's icon that the icon theme lacks. */
export const fallbackIcon = (w?: Win) => (w?.kind === 'web' ? WEB_ICONS[w.web?.app ?? ''] : undefined);

/** A window's icon: its app's, or (the shell's own windows) the page's. */
export function WindowIcon({ w, size }: { w: Win; size: number }) {
  if (w.kind === 'web') return <Icon icon={WEB_ICONS[w.web?.app ?? ''] ?? AppWindow} size={size} />;
  return <AppIcon src={w.icon} name={w.icon ? undefined : w.appId} label={w.title} size={size} />;
}

/** `w`'s still, at most `width` CSS pixels wide, redrawn every `refresh`
 * ms; its icon until it has drawn (and always for the shell's own
 * windows, which aren't drawn on a canvas). */
export function WindowStill({ w, width, refresh = 1000 }: { w: Win; width: number; refresh?: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState(false);
  useLayoutEffect(() => {
    if (w.kind === 'web') return;
    const draw = () => { if (canvas.current) setDrawn(drawThumbnail(w, canvas.current, width * devicePixelRatio)); };
    draw();
    const t = setInterval(draw, refresh);
    return () => clearInterval(t);
  }, [w, width, refresh]);
  return <>
    {w.kind !== 'web' && <canvas ref={canvas} style={{ display: drawn ? undefined : 'none' }} />}
    {(w.kind === 'web' || !drawn) && <WindowIcon w={w} size={40} />}
  </>;
}
