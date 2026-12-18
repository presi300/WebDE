// Stills of sessions, for the Sessions list's preview: drawn from this
// tab's window canvases where the windows are on the page, and sent to the
// server while a session is shown here (now and then, and when it stops
// being shown: another session, the tab hidden or closed). A session no tab
// shows keeps the last one.

import { manager, sendPreview, type Session } from '@webde/client';

/** Width of a still (pixels): sharp enough for the card beside the list,
 *  small enough to send often (some 10–40 KB as WebP). */
const STILL_W = 480;
/** How often the shown session's still is renewed while the tab is seen. */
const EVERY_MS = 30_000;
/** After a session comes to be shown, its first still: once its windows
 *  have drawn. */
const FIRST_MS = 3000;
/** WebP quality: a still is looked at small. */
const QUALITY = 0.7;

/** Session `s`'s windows as they're on the page now, without the wallpaper
 *  (the card draws it): null when it isn't laid out (not shown here). */
export function drawStill(s: Session): HTMLCanvasElement | null {
  const root = s.desktopElement;
  const box = root?.getBoundingClientRect();
  if (!root || !box || !box.width || !box.height) return null;
  const k = STILL_W / box.width;
  const c = document.createElement('canvas');
  c.width = STILL_W;
  c.height = Math.max(1, Math.round(box.height * k));
  const g = c.getContext('2d');
  if (!g) return null;
  g.scale(k, k);
  const frames = [...root.querySelectorAll<HTMLElement>(':scope > .window')]
    .filter((f) => !f.classList.contains('minimized') && !f.classList.contains('off-desk'))
    .sort((a, b) => (Number(a.style.zIndex) || 0) - (Number(b.style.zIndex) || 0));
  const fill = (el: Element | null) => {
    if (!el) return;
    const r = el.getBoundingClientRect(), color = getComputedStyle(el).backgroundColor;
    if (!r.width || !color || color === 'transparent' || color === 'rgba(0, 0, 0, 0)') return;
    g.fillStyle = color;
    g.fillRect(r.left - box.left, r.top - box.top, r.width, r.height);
  };
  for (const f of frames) {
    // The title bar the page draws, and a shell window's own page (not a
    // canvas: its background stands for it).
    for (const part of f.children) if (!part.classList.contains('resize')) fill(part);
    const canvas = f.querySelector<HTMLCanvasElement>('.content canvas');
    if (canvas?.width && canvas.height) {
      const r = canvas.getBoundingClientRect();
      if (r.width) g.drawImage(canvas, r.left - box.left, r.top - box.top, r.width, r.height);
    }
  }
  return c;
}

/** A canvas as an image file, at once (the page may be closing). */
function imageNow(c: HTMLCanvasElement): Blob {
  const url = c.toDataURL('image/webp', QUALITY);
  const [head, data] = url.split(',');
  const bytes = Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0));
  return new Blob([bytes], { type: head.slice(5, head.indexOf(';')) });
}

function send(s: Session | null, leaving = false) {
  if (!s || s.status !== 'open') return;
  const c = drawStill(s);
  if (!c) return;
  if (leaving) {
    sendPreview(s.id, imageNow(c), true).catch(() => {});
    return;
  }
  c.toBlob((b) => { if (b) sendPreview(s.id, b).catch(() => {}); }, 'image/webp', QUALITY);
}

/** Keep the server's stills of the sessions shown in this tab current. */
export function keepStills() {
  manager.onLeave = (s) => send(s, true);
  let shown: string | null = null, first = 0;
  manager.subscribe(() => {
    if (manager.activeId === shown) return;
    shown = manager.activeId;
    clearTimeout(first);
    first = window.setTimeout(() => send(manager.active), FIRST_MS);
  });
  setInterval(() => { if (document.visibilityState === 'visible') send(manager.active); }, EVERY_MS);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') send(manager.active, true); });
  window.addEventListener('pagehide', () => send(manager.active, true));
}
