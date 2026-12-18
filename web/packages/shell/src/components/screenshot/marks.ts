// What's drawn on a screenshot: the marks as data (in the picture's own
// pixels, from its top left, whatever it's cropped to), moving and finding
// them, and undo. No page here: draw.ts draws them, Editor.tsx makes them.

export interface Point { x: number; y: number }
export interface Box { x: number; y: number; w: number; h: number }

/** `size`: the thickness of its lines; text and highlights grow with it. */
interface Common { id: number; color: string; size: number }
export type Mark = Common & (
  | { type: 'draw' | 'highlight'; points: Point[] }
  | { type: 'arrow'; from: Point; to: Point }
  | { type: 'box' | 'hide'; box: Box }
  | { type: 'text'; at: Point; text: string }
);
export type MarkType = Mark['type'];

/** The edited picture: what's on it, bottom first, and the part kept. */
export interface Doc { marks: Mark[]; crop: Box }

/** A highlight is this many times as wide as a line. */
const HIGHLIGHT_WIDTH = 5;
export const lineWidth = (m: Mark) => (m.type === 'highlight' ? m.size * HIGHLIGHT_WIDTH : m.size);

/** A text's letters (pixels high) for a thickness: the thinnest is still
 * readable, the usual one stands out from what's in the picture. */
export const textSize = (size: number, scale: number) => 10 * scale + 2 * size;

/** The box between two points, whichever way it was dragged. */
export const boxOf = (a: Point, b: Point): Box => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });

/** The box around a mark. `measure`: how big a text is drawn. */
export function bounds(m: Mark, measure: (m: Mark & { type: 'text' }) => { w: number; h: number }): Box {
  switch (m.type) {
    case 'box': case 'hide': return m.box;
    case 'text': return { ...m.at, ...measure(m) };
    case 'arrow': return boxOf(m.from, m.to);
    default: {
      const xs = m.points.map((p) => p.x), ys = m.points.map((p) => p.y);
      // (Not Math.min(...xs): a long stroke has more points than a call may
      // have arguments.)
      const [x1, x2, y1, y2] = [xs.reduce((a, b) => Math.min(a, b)), xs.reduce((a, b) => Math.max(a, b)), ys.reduce((a, b) => Math.min(a, b)), ys.reduce((a, b) => Math.max(a, b))];
      return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
    }
  }
}

/** How far `p` is from the line between `a` and `b`. */
function distance(p: Point, a: Point, b: Point) {
  const dx = b.x - a.x, dy = b.y - a.y, len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

/** Whether `p` is on a mark, or within `slack` of it. A box is only its
 * lines: what it's around can have marks too. */
function on(m: Mark, p: Point, slack: number, measure: Parameters<typeof bounds>[1]): boolean {
  const near = lineWidth(m) / 2 + slack;
  switch (m.type) {
    case 'arrow': return distance(p, m.from, m.to) <= near;
    case 'draw': case 'highlight': return m.points.some((a, i) => distance(p, a, m.points[i + 1] ?? a) <= near);
    default: {
      const b = bounds(m, measure);
      const inside = (d: number) => p.x >= b.x - d && p.x <= b.x + b.w + d && p.y >= b.y - d && p.y <= b.y + b.h + d;
      return inside(near) && (m.type !== 'box' || !inside(-near));
    }
  }
}

/** The mark at `p`, the top one if there are more. */
export const markAt = (marks: Mark[], p: Point, slack: number, measure: Parameters<typeof bounds>[1]) => marks.findLast((m) => on(m, p, slack, measure));

/** A mark, moved. */
export function moved(m: Mark, dx: number, dy: number): Mark {
  const by = (p: Point) => ({ x: p.x + dx, y: p.y + dy });
  switch (m.type) {
    case 'box': case 'hide': return { ...m, box: { ...m.box, ...by(m.box) } };
    case 'text': return { ...m, at: by(m.at) };
    case 'arrow': return { ...m, from: by(m.from), to: by(m.to) };
    default: return { ...m, points: m.points.map(by) };
  }
}

/** `keep`, as whole pixels within `crop` (at least one). */
export function cropTo(crop: Box, keep: Box): Box {
  const x1 = Math.max(crop.x, Math.round(keep.x)), y1 = Math.max(crop.y, Math.round(keep.y));
  const x2 = Math.min(crop.x + crop.w, Math.round(keep.x + keep.w)), y2 = Math.min(crop.y + crop.h, Math.round(keep.y + keep.h));
  return { x: x1, y: y1, w: Math.max(1, x2 - x1), h: Math.max(1, y2 - y1) };
}

/** The picture now, and the steps on either side of it. */
export interface History { past: Doc[]; now: Doc; future: Doc[]; step?: string }

/** One more step. Steps in a row with the same name (`as`: dragging the
 * thickness slider) are undone together. */
export const changed = (h: History, now: Doc, as?: string): History =>
  ({ past: as && as === h.step ? h.past : [...h.past, h.now], now, future: [], step: as });
export const undone = (h: History): History =>
  (h.past.length ? { past: h.past.slice(0, -1), now: h.past[h.past.length - 1], future: [h.now, ...h.future] } : h);
export const redone = (h: History): History =>
  (h.future.length ? { past: [...h.past, h.now], now: h.future[0], future: h.future.slice(1) } : h);
