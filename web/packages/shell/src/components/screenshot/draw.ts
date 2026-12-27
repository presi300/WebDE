// Draws a screenshot's marks: on the editor's canvas, and into the picture
// that's copied or saved.

import { contrast, parseHex } from '@webde/kit';
import { lineWidth, textSize, type Doc, type Mark } from './marks';

/** What hides a part of the picture: solid, as anything that only blurs can
 * be worked back. */
const HIDDEN = '#000000';
/** A highlight's opacity: what's under it stays readable, dark or light. */
const HIGHLIGHT_ALPHA = 0.4;
/** An arrow's head, in line thicknesses. */
const HEAD = 4.5;
/** Its angle, off the line. */
const HEAD_ANGLE = Math.PI / 6;
/** Around a text, in letter heights: its colour is a label behind it, so
 * it's readable on anything. */
const PAD_X = 0.45;
const PAD_Y = 0.22;

const font = (px: number) => `600 ${px}px ${getComputedStyle(document.body).fontFamily}`;
/** Letters of a label: black or white, whichever is clearer on it. */
export const inkOn = (color: string) => {
  const c = parseHex(color);
  return c && contrast(c, [0, 0, 0]) < contrast(c, [255, 255, 255]) ? '#ffffff' : '#000000';
};

const ruler = document.createElement('canvas').getContext('2d')!;
/** How big a text's label is. */
export function measureText(m: Mark & { type: 'text' }, scale: number) {
  const px = textSize(m.size, scale);
  ruler.font = font(px);
  return { w: Math.ceil(ruler.measureText(m.text).width + 2 * PAD_X * px), h: Math.ceil(px * (1.2 + 2 * PAD_Y)) };
}

function drawMark(g: CanvasRenderingContext2D, m: Mark, scale: number) {
  g.save();
  g.strokeStyle = g.fillStyle = m.color;
  g.lineWidth = lineWidth(m);
  g.lineCap = g.lineJoin = 'round';
  g.beginPath();
  switch (m.type) {
    case 'draw': case 'highlight': {
      if (m.type === 'highlight') g.globalAlpha = HIGHLIGHT_ALPHA;
      const [first, ...rest] = m.points;
      g.moveTo(first.x, first.y);
      // Through the middles of the steps: smooth however few points the
      // mouse gave.
      rest.forEach((p, i) => { const n = rest[i + 1]; if (n) g.quadraticCurveTo(p.x, p.y, (p.x + n.x) / 2, (p.y + n.y) / 2); else g.lineTo(p.x, p.y); });
      if (!rest.length) g.lineTo(first.x, first.y);
      g.stroke();
      break;
    }
    case 'arrow': {
      const angle = Math.atan2(m.to.y - m.from.y, m.to.x - m.from.x), long = Math.hypot(m.to.x - m.from.x, m.to.y - m.from.y);
      const head = Math.min(long / 2, HEAD * m.size);
      g.moveTo(m.from.x, m.from.y);
      g.lineTo(m.to.x, m.to.y);
      for (const side of [-1, 1]) {
        g.moveTo(m.to.x, m.to.y);
        g.lineTo(m.to.x - head * Math.cos(angle + side * HEAD_ANGLE), m.to.y - head * Math.sin(angle + side * HEAD_ANGLE));
      }
      g.stroke();
      break;
    }
    case 'box': g.strokeRect(m.box.x, m.box.y, m.box.w, m.box.h); break;
    case 'hide': {
      g.fillStyle = HIDDEN;
      // Whole pixels: a part-covered edge would let some of it through.
      const x = Math.floor(m.box.x), y = Math.floor(m.box.y);
      g.fillRect(x, y, Math.ceil(m.box.x + m.box.w) - x, Math.ceil(m.box.y + m.box.h) - y);
      break;
    }
    case 'text': {
      const px = textSize(m.size, scale), size = measureText(m, scale);
      g.roundRect(m.at.x, m.at.y, size.w, size.h, px * 0.25);
      g.fill();
      g.font = font(px);
      g.fillStyle = inkOn(m.color);
      const t = g.measureText(m.text);
      g.fillText(m.text, m.at.x + PAD_X * px, m.at.y + (size.h + t.fontBoundingBoxAscent - t.fontBoundingBoxDescent) / 2);
    }
  }
  g.restore();
}

/** The picture as edited, onto `c`, which takes its size. */
export function render(c: HTMLCanvasElement, image: HTMLCanvasElement, scale: number, { marks, crop }: Doc) {
  if (c.width !== crop.w) c.width = crop.w;
  if (c.height !== crop.h) c.height = crop.h;
  const g = c.getContext('2d')!;
  g.clearRect(0, 0, crop.w, crop.h);
  g.drawImage(image, -crop.x, -crop.y);
  g.save();
  g.translate(-crop.x, -crop.y);
  for (const m of marks) drawMark(g, m, scale);
  g.restore();
}

/** The edited picture as a PNG file. */
export function png(image: HTMLCanvasElement, scale: number, doc: Doc): Promise<Blob> {
  const c = document.createElement('canvas');
  render(c, image, scale, doc);
  return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('the browser couldn’t make the image file.'))), 'image/png'));
}
