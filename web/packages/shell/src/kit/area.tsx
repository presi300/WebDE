// Choosing a rectangle over a picture or the screen: drag to draw one, drag
// it to move it, its handles to resize it; everything outside it is dimmed.

import { useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { cls } from './Button';

/** In CSS pixels, from the top left of the element it's chosen in. */
export interface Area { x: number; y: number; w: number; h: number }

/** A press that moves less than this (px) isn't a drag: it draws nothing. */
const DRAG_FROM = 4;
/** An arrow key moves or resizes by this much (px); with Ctrl, by one. */
const KEY_STEP = 10;

/** The handles: which edges each one moves (-1: left or top, 1: right or
 * bottom). */
const HANDLES: [string, number, number][] = [['nw', -1, -1], ['n', 0, -1], ['ne', 1, -1], ['e', 1, 0], ['se', 1, 1], ['s', 0, 1], ['sw', -1, 1], ['w', -1, 0]];

const clamp = (v: number, max: number) => Math.max(0, Math.min(max, v));

/** The rectangle between two points, kept inside `w`×`h`. */
const between = (ax: number, ay: number, bx: number, by: number, w: number, h: number): Area => {
  const [x1, x2] = [clamp(ax, w), clamp(bx, w)].sort((a, b) => a - b), [y1, y2] = [clamp(ay, h), clamp(by, h)].sort((a, b) => a - b);
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
};

/** Fills its parent (which needs a position). `describe` is the text at the
 * rectangle's corner (its size, usually). `onDrag` tells when a drag starts
 * and ends: what floats over it can get out of the way. With the keyboard:
 * arrows move it, Shift and the arrows resize it. */
export function AreaSelect({ value, onChange, label, describe, onDrag, className }: {
  value: Area | null;
  onChange: (area: Area | null) => void;
  label: string;
  describe?: (area: Area) => string;
  onDrag?: (dragging: boolean) => void;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const size = () => ({ W: ref.current!.clientWidth, H: ref.current!.clientHeight });

  const press = (e: PointerEvent) => {
    if (e.button !== 0 || !e.isPrimary) return;
    const box = ref.current!.getBoundingClientRect(), { W, H } = size();
    const at = (ev: { clientX: number; clientY: number }) => ({ x: ev.clientX - box.left, y: ev.clientY - box.top });
    const from = at(e), was = value;
    const handle = HANDLES.find(([name]) => name === (e.target as HTMLElement).dataset.handle);
    const inside = was && (e.target as HTMLElement).closest('.k-area-box');
    let drawing = !!handle || !!inside;
    const move = (ev: globalThis.PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      const p = at(ev), dx = p.x - from.x, dy = p.y - from.y;
      if (!drawing && Math.hypot(dx, dy) < DRAG_FROM) return;
      drawing = true;
      if (handle && was) {
        const [, hx, hy] = handle;
        // Past the other side, it turns over.
        const ax = hx < 0 ? was.x + was.w : was.x, bx = hx < 0 ? was.x + dx : hx > 0 ? was.x + was.w + dx : was.x + was.w;
        const ay = hy < 0 ? was.y + was.h : was.y, by = hy < 0 ? was.y + dy : hy > 0 ? was.y + was.h + dy : was.y + was.h;
        onChange(between(ax, ay, bx, by, W, H));
      } else if (inside && was) {
        onChange({ ...was, x: clamp(was.x + dx, W - was.w), y: clamp(was.y + dy, H - was.h) });
      } else onChange(between(from.x, from.y, p.x, p.y, W, H));
    };
    const up = (ev: globalThis.PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      onDrag?.(false);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    onDrag?.(true);
  };

  const key = (e: KeyboardEvent) => {
    const dir = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[e.key];
    if (!dir) return;
    e.preventDefault();
    e.stopPropagation();
    const { W, H } = size(), step = e.ctrlKey ? 1 : KEY_STEP;
    // The first arrow draws one, in the middle.
    if (!value) onChange({ x: Math.round(W / 4), y: Math.round(H / 4), w: Math.round(W / 2), h: Math.round(H / 2) });
    else if (e.shiftKey) onChange({ ...value, w: Math.max(1, clamp(value.w + dir[0] * step, W - value.x)), h: Math.max(1, clamp(value.h + dir[1] * step, H - value.y)) });
    else onChange({ ...value, x: clamp(value.x + dir[0] * step, W - value.w), y: clamp(value.y + dir[1] * step, H - value.h) });
  };

  return (
    <div ref={ref} className={cls('k-area', !value && 'k-area-none', className)} role="group" aria-label={label}
      aria-description="Arrow keys move it, Shift and the arrow keys resize it." tabIndex={0} onPointerDown={press} onKeyDown={key}>
      {value && (
        <div className="k-area-box" style={{ left: value.x, top: value.y, width: value.w, height: value.h }}>
          {HANDLES.map(([name]) => <span key={name} className="k-area-handle" data-handle={name} />)}
          {describe && <span className={cls('k-area-size', value.y < 32 && 'k-inside')} aria-live="polite">{describe(value)}</span>}
        </div>
      )}
    </div>
  );
}
