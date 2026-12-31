// Takes the picture. A window, or an area of the desktop, is put together
// from what the page has: apps' canvases (a covered window is whole in its
// own) and, for the shell's parts, paint.ts. The kiosk can have the server
// photograph its real screen instead; other browsers can ask to share the
// tab.

import { api, type Session, type Win } from '@webde/client';
import type { Area } from '@webde/kit';
import { paint } from './paint';
import type { Shot } from './state';

/** After the capture screen goes, before the kiosk's screen is photographed
 * (ms): the browser's next frame has to reach the compositor and be shown.
 * Two frames would do; a busy machine drops some. */
const SCREEN_SETTLES = 80;
/** After the tab starts being shared (ms): the browser's question fades
 * out, and its "sharing this tab" bar moves the page. */
const SHARE_SETTLES = 400;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const frame = () => new Promise((r) => requestAnimationFrame(r));

/** A canvas of `w`×`h` CSS pixels at the screen's own sharpness, whose unit
 * is the CSS pixel. */
function sheet(w: number, h: number) {
  const scale = devicePixelRatio || 1;
  const image = document.createElement('canvas');
  image.width = Math.max(1, Math.round(w * scale));
  image.height = Math.max(1, Math.round(h * scale));
  const g = image.getContext('2d')!;
  g.imageSmoothingQuality = 'high';
  g.scale(scale, scale);
  return { image, g, scale };
}

const frameOf = (s: Session, w: Win) => s.desktopElement?.querySelector<HTMLElement>(`:scope > .window[data-id="${w.id}"]`) ?? null;

/** Windows grow and fade as they open: straight to the end of that, or the
 * picture is of one that's small and see-through. */
const settle = (el: Element) => { for (const a of el.getAnimations()) if (a.effect?.getComputedTiming().endTime !== Infinity) a.finish(); };

/** Where a window is on the page. */
export function windowBox(s: Session, w: Win): DOMRect | null {
  const r = frameOf(s, w)?.getBoundingClientRect();
  return r?.width && r.height ? r : null;
}

/** One window, with its title bar, whatever covers it. */
export function grabWindow(s: Session, w: Win): Shot {
  const el = frameOf(s, w);
  if (el) settle(el);
  const box = windowBox(s, w);
  if (!el || !box || w.minimized || !s.onDesk(w)) throw new Error('that window isn’t on the screen.');
  const { image, g, scale } = sheet(box.width, box.height);
  paint(g, el, { x: box.left, y: box.top }, scale);
  return { image, scale, taken: new Date() };
}

/** Part of the desktop (viewport coordinates): the wallpaper, what's on it
 * and the windows. */
export async function grabArea(s: Session, area: Area): Promise<Shot> {
  const { image, g, scale } = sheet(area.w, area.h);
  const back = document.querySelector<HTMLElement>('.desktop-bg');
  if (back) {
    await wallpaper(g, back, area);
    for (const el of back.children) paint(g, el, area, scale);
  }
  for (const el of s.desktopElement?.querySelectorAll(':scope > .window') ?? []) settle(el);
  if (s.desktopElement) paint(g, s.desktopElement, area, scale);
  return { image, scale, taken: new Date() };
}

const load = (src: string) => new Promise<HTMLImageElement>((resolve, reject) => {
  const i = new Image();
  // So that a picture from another site can be read back, if that site
  // allows it; if not, it fails to load, rather than spoil the screenshot.
  i.crossOrigin = 'anonymous';
  i.onload = () => resolve(i);
  i.onerror = reject;
  i.src = src;
});

/** The wallpaper: a picture, or whatever CSS the theme has (gradients). */
async function wallpaper(g: CanvasRenderingContext2D, el: HTMLElement, area: Area) {
  const box = el.getBoundingClientRect(), cs = getComputedStyle(el);
  const x = box.left - area.x, y = box.top - area.y;
  // An animated one is behind the desktop, as big as the page.
  const shader = document.querySelector<HTMLCanvasElement>('.backdrop-shader');
  if (shader && cs.backgroundImage === 'none' && cs.backgroundColor === 'rgba(0, 0, 0, 0)') {
    g.save();
    g.beginPath();
    g.rect(x, y, box.width, box.height);
    g.clip();
    g.drawImage(shader, -area.x, -area.y, innerWidth, innerHeight);
    g.restore();
    return;
  }
  g.fillStyle = cs.backgroundColor;
  g.fillRect(x, y, box.width, box.height);
  if (cs.backgroundImage === 'none') return;
  // (One of the server's has a small one of itself under it.)
  const url = /^url\("([^"]*)"\)(, url\("[^"]*"\))?$/.exec(cs.backgroundImage)?.[1];
  try {
    if (url) {
      const i = await load(url);
      const k = Math.max(box.width / i.naturalWidth, box.height / i.naturalHeight), w = i.naturalWidth * k, h = i.naturalHeight * k;
      g.save();
      g.beginPath();
      g.rect(x, y, box.width, box.height);
      g.clip();
      g.drawImage(i, x + (box.width - w) / 2, y + (box.height - h) / 2, w, h);
      g.restore();
      return;
    }
    // The browser draws CSS itself, in an SVG image.
    const div = document.createElement('div');
    Object.assign(div.style, { width: `${box.width}px`, height: `${box.height}px`, backgroundImage: cs.backgroundImage, backgroundColor: cs.backgroundColor });
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${box.width}" height="${box.height}"><foreignObject width="100%" height="100%">${new XMLSerializer().serializeToString(div)}</foreignObject></svg>`;
    const i = await load(`data:image/svg+xml,${encodeURIComponent(svg)}`);
    // Some browsers let nothing be read from a canvas with such an image:
    // find out on one that doesn't matter.
    const test = document.createElement('canvas').getContext('2d')!;
    test.drawImage(i, 0, 0);
    test.getImageData(0, 0, 1, 1);
    g.drawImage(i, x, y, box.width, box.height);
  } catch { /* its plain colour is there */ }
}

/** The kiosk's real screen, or part of it (viewport coordinates): the page
 * fills it. What isn't to be in it must be gone from the page already. */
export async function grabScreen(area: Area | null): Promise<Shot> {
  await frame();
  await frame();
  await wait(SCREEN_SETTLES);
  const taken = new Date();
  const screen = await createImageBitmap(await api.kioskScreenshot());
  const shot = cut(screen, screen.width, screen.height, area);
  screen.close();
  return { ...shot, taken };
}

/** Whether this browser can share its tab with the page. */
export const canShareTab = () => !!navigator.mediaDevices?.getDisplayMedia;

/** Ask to share this tab (from a click or key press). Null: no. */
export async function shareTab(): Promise<MediaStream | null> {
  try {
    return await navigator.mediaDevices.getDisplayMedia({
      // (Chromium's own: offer this tab, ready to accept.)
      video: { displaySurface: 'browser', cursor: 'never' } as MediaTrackConstraints, audio: false,
      preferCurrentTab: true, selfBrowserSurface: 'include', surfaceSwitching: 'exclude',
    } as DisplayMediaStreamOptions);
  } catch (e) {
    if (e instanceof DOMException && e.name === 'NotAllowedError') return null;
    throw e;
  }
}

/** A picture of what's shared, which then stops. */
export async function grabShared(stream: MediaStream): Promise<Shot> {
  const video = document.createElement('video');
  try {
    video.muted = true;
    video.srcObject = stream;
    await video.play();
    await wait(SHARE_SETTLES);
    if (!video.videoWidth) throw new Error('the browser shared an empty picture.');
    return { ...cut(video, video.videoWidth, video.videoHeight, null), taken: new Date() };
  } finally {
    for (const t of stream.getTracks()) t.stop();
    video.srcObject = null;
  }
}

/** `area` of a picture of the whole page `w`×`h` pixels big. */
function cut(src: CanvasImageSource, w: number, h: number, area: Area | null) {
  const scale = w / innerWidth;
  const r = area ?? { x: 0, y: 0, w: innerWidth, h: h / scale };
  const image = document.createElement('canvas');
  image.width = Math.max(1, Math.round(r.w * scale));
  image.height = Math.max(1, Math.round(r.h * scale));
  image.getContext('2d')!.drawImage(src, -Math.round(r.x * scale), -Math.round(r.y * scale));
  return { image, scale };
}
