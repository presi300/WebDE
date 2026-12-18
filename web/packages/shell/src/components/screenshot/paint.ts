// Draws parts of the page onto a canvas: browsers give a page no picture of
// itself. It knows what windows are made of (app canvases, title bars, the
// shell's own windows): backgrounds, borders, shadows, text, images, icons
// and fields. Gradients, blur and CSS content (::before) are left out, so a
// shell window is close, not exact; app windows are exact.

/** Draw `el` and what's in it. The canvas's unit must be CSS pixels, with
 * the viewport's point `origin` at its top left; `scale`: canvas pixels per
 * CSS pixel. */
export function paint(g: CanvasRenderingContext2D, el: Element, origin: { x: number; y: number }, scale: number) {
  const cs = getComputedStyle(el);
  if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return;
  const box = el.getBoundingClientRect();
  const r = { x: box.left - origin.x, y: box.top - origin.y, w: box.width, h: box.height };
  // Shown at another size (a preview, a window made to fit): its text too.
  const zoom = el instanceof HTMLElement && el.offsetWidth ? box.width / el.offsetWidth : 1;
  g.save();
  g.globalAlpha *= Number(cs.opacity) || 1;
  if (r.w && r.h) {
    shadows(g, r, cs, scale);
    frame(g, r, cs);
  }
  if (el instanceof HTMLCanvasElement) canvas(g, el, r, scale);
  else if (el instanceof HTMLImageElement) { if (el.complete && el.naturalWidth) g.drawImage(el, r.x, r.y, r.w, r.h); }
  else if (el instanceof SVGSVGElement) svg(g, el, r, cs);
  else if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) field(g, el, r, cs, zoom);
  else {
    if (/hidden|clip|auto|scroll/.test(cs.overflow)) {
      outline(g, r, cs);
      g.clip();
    }
    const kids = [...el.childNodes].map((node) => ({ node, z: node instanceof Element ? stack(node) : 0 }));
    for (const { node } of kids.sort((a, b) => a.z - b.z)) {
      if (node instanceof Element) paint(g, node, origin, scale);
      else if (node instanceof Text) text(g, node, origin, cs, zoom);
    }
  }
  g.restore();
}

const stack = (el: Element) => {
  const cs = getComputedStyle(el);
  return cs.position === 'static' ? 0 : Number(cs.zIndex) || 0;
};

interface Box { x: number; y: number; w: number; h: number }

const px = (v: string) => parseFloat(v) || 0;

/** The element's outline as a path, with its corners. */
function outline(g: CanvasRenderingContext2D, r: Box, cs: CSSStyleDeclaration, grow = 0) {
  const radius = (v: string) => Math.min(v.includes('%') ? (px(v) / 100) * Math.min(r.w, r.h) : px(v), r.w / 2, r.h / 2);
  const radii = [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius].map(radius).map((v) => (v ? v + grow : 0));
  g.beginPath();
  g.roundRect(r.x - grow, r.y - grow, r.w + 2 * grow, r.h + 2 * grow, radii);
}

const seen = (color: string) => !!color && color !== 'transparent' && !/^rgba\(.*, 0\)$/.test(color);

/** Background and border. */
function frame(g: CanvasRenderingContext2D, r: Box, cs: CSSStyleDeclaration) {
  if (seen(cs.backgroundColor)) {
    outline(g, r, cs);
    g.fillStyle = cs.backgroundColor;
    g.fill();
  }
  const sides = [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth].map(px);
  if (sides.every((w) => w === sides[0]) && sides[0] && cs.borderTopStyle !== 'none' && seen(cs.borderTopColor)) {
    outline(g, r, cs, -sides[0] / 2);
    g.strokeStyle = cs.borderTopColor;
    g.lineWidth = sides[0];
    g.stroke();
    return;
  }
  const [t, right, b, l] = sides;
  const edge = (w: number, color: string, x: number, y: number, ew: number, eh: number) => { if (w && seen(color)) { g.fillStyle = color; g.fillRect(x, y, ew, eh); } };
  edge(t, cs.borderTopColor, r.x, r.y, r.w, t);
  edge(b, cs.borderBottomColor, r.x, r.y + r.h - b, r.w, b);
  edge(l, cs.borderLeftColor, r.x, r.y, l, r.h);
  edge(right, cs.borderRightColor, r.x + r.w - right, r.y, right, r.h);
}

/** Outer shadows (a window's, and the thin line around it). */
function shadows(g: CanvasRenderingContext2D, r: Box, cs: CSSStyleDeclaration, scale: number) {
  // "rgba(0, 0, 0, 0.5) 0px 10px 40px 0px, rgb(…) …"
  for (const m of cs.boxShadow.matchAll(/((?:rgba?|color)\([^)]*\)) (-?[\d.]+)px (-?[\d.]+)px ([\d.]+)px (-?[\d.]+)px( inset)?/g)) {
    const [, color, dx, dy, blur, spread, inset] = m;
    if (inset || !seen(color)) continue;
    g.save();
    // Only outside the element: it may be see-through.
    outline(g, r, cs);
    const all = new Path2D();
    all.rect(-1e4, -1e4, 3e4, 3e4);
    all.roundRect(r.x, r.y, r.w, r.h, px(cs.borderTopLeftRadius));
    g.clip(all, 'evenodd');
    outline(g, r, cs, Number(spread));
    if (Number(blur)) {
      // (A canvas's shadow ignores its scale.)
      g.shadowColor = color;
      g.shadowBlur = Number(blur) * scale;
      g.shadowOffsetX = Number(dx) * scale;
      g.shadowOffsetY = Number(dy) * scale;
      g.fillStyle = '#000';
    } else g.fillStyle = color;
    g.fill();
    g.restore();
  }
}

/** An app's canvas: pixel for pixel where it's shown at its own size. */
function canvas(g: CanvasRenderingContext2D, c: HTMLCanvasElement, r: Box, scale: number) {
  if (!c.width || !c.height || !r.w || !r.h) return;
  const own = Math.abs(r.w * scale - c.width) < 1 && Math.abs(r.h * scale - c.height) < 1;
  if (own) g.drawImage(c, Math.round(r.x * scale) / scale, Math.round(r.y * scale) / scale, c.width / scale, c.height / scale);
  else g.drawImage(c, r.x, r.y, r.w, r.h);
}

/** An icon (Lucide's: lines in a square). */
function svg(g: CanvasRenderingContext2D, el: SVGSVGElement, r: Box, cs: CSSStyleDeclaration) {
  const view = el.viewBox.baseVal;
  if (!view?.width || !r.w) return;
  g.save();
  g.translate(r.x, r.y);
  g.scale(r.w / view.width, r.h / view.height);
  g.translate(-view.x, -view.y);
  g.lineCap = cs.strokeLinecap as CanvasLineCap;
  g.lineJoin = cs.strokeLinejoin as CanvasLineJoin;
  for (const shape of el.querySelectorAll<SVGElement>('path, circle, rect, line, polyline, polygon, ellipse')) {
    const n = (name: string) => px(shape.getAttribute(name) ?? '');
    const p = new Path2D();
    const points = (shape.getAttribute('points') ?? '').trim().split(/[\s,]+/).map(Number);
    switch (shape.tagName) {
      case 'path': p.addPath(new Path2D(shape.getAttribute('d') ?? '')); break;
      case 'circle': p.arc(n('cx'), n('cy'), n('r'), 0, Math.PI * 2); break;
      case 'ellipse': p.ellipse(n('cx'), n('cy'), n('rx'), n('ry'), 0, 0, Math.PI * 2); break;
      case 'rect': p.roundRect(n('x'), n('y'), n('width'), n('height'), n('rx')); break;
      case 'line': p.moveTo(n('x1'), n('y1')); p.lineTo(n('x2'), n('y2')); break;
      default:
        for (let i = 0; i + 1 < points.length; i += 2) p.lineTo(points[i], points[i + 1]);
        if (shape.tagName === 'polygon') p.closePath();
    }
    const own = getComputedStyle(shape);
    if (own.fill !== 'none') { g.fillStyle = own.fill; g.fill(p); }
    if (own.stroke !== 'none') { g.strokeStyle = own.stroke; g.lineWidth = px(own.strokeWidth); g.stroke(p); }
  }
  g.restore();
}

function font(g: CanvasRenderingContext2D, cs: CSSStyleDeclaration, zoom: number) {
  g.font = `${cs.fontStyle} ${cs.fontWeight} ${px(cs.fontSize) * zoom}px ${cs.fontFamily}`;
  g.fillStyle = cs.color;
  g.textBaseline = 'alphabetic';
}

/** A line of text whose line box is `top` to `top + height`. */
function line(g: CanvasRenderingContext2D, value: string, x: number, top: number, height: number) {
  const m = g.measureText(value);
  g.fillText(value, x, top + (height + m.fontBoundingBoxAscent - m.fontBoundingBoxDescent) / 2);
}

/** Text as the page wrapped it: a word at a time, where each one is. */
function text(g: CanvasRenderingContext2D, node: Text, origin: { x: number; y: number }, cs: CSSStyleDeclaration, zoom: number) {
  if (!node.data.trim()) return;
  font(g, cs, zoom);
  const range = document.createRange();
  let run = '', at: DOMRect | null = null;
  const flush = () => { if (run && at) line(g, run, at.left - origin.x, at.top - origin.y, at.height); run = ''; };
  for (const m of node.data.matchAll(/\S+\s*/g)) {
    range.setStart(node, m.index);
    range.setEnd(node, m.index + m[0].trimEnd().length);
    const r = range.getClientRects()[0];
    if (!r) continue;
    if (!at || Math.abs(r.top - at.top) > 1) { flush(); at = r; }
    run += m[0].replace(/\s+$/, ' ');
  }
  flush();
}

/** A field's text (not in the page's own text). */
function field(g: CanvasRenderingContext2D, el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, r: Box, cs: CSSStyleDeclaration, zoom: number) {
  if (el instanceof HTMLInputElement && ['checkbox', 'radio', 'range', 'color', 'file', 'password'].includes(el.type)) return;
  const value = el instanceof HTMLSelectElement ? el.selectedOptions[0]?.text ?? '' : el.value || el.placeholder;
  if (!value) return;
  g.beginPath();
  g.rect(r.x, r.y, r.w, r.h);
  g.clip();
  font(g, cs, zoom);
  if (!(el instanceof HTMLSelectElement) && !el.value) g.globalAlpha *= 0.6; // the placeholder
  const x = r.x + px(cs.borderLeftWidth) + px(cs.paddingLeft);
  if (el instanceof HTMLTextAreaElement) {
    const height = px(cs.lineHeight) || px(cs.fontSize) * 1.4;
    value.split('\n').forEach((l, i) => line(g, l, x, r.y + px(cs.paddingTop) + i * height - el.scrollTop, height));
  } else line(g, value, x, r.y, r.h);
}
