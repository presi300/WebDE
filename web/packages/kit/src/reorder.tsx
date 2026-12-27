// ReorderList: items you put in order, by dragging or with the keyboard.

import { useId, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { GripVertical } from 'lucide-react';
import { cls, Icon, type LucideIcon } from './Button';

export interface ReorderItem {
  id: string;
  label: string;
  icon?: LucideIcon;
  /** Instead of an icon: an app icon. */
  media?: ReactNode;
  /** Under the label. */
  detail?: ReactNode;
  /** Controls at the end (its options, a remove button). */
  end?: ReactNode;
  /** Takes the room left (a spacer in a row). */
  grow?: boolean;
}

export interface ReorderListProps {
  items: readonly ReorderItem[];
  onReorder: (ids: string[]) => void;
  selected?: string;
  onSelect?: (id: string) => void;
  direction?: 'row' | 'column';
  label: string;
  /** Lists items can be dragged between share a group… */
  group?: string;
  /** …and each has its own name, given to `onMoveOut` of the list an item
   * left. */
  name?: string;
  onMoveOut?: (id: string, toList: string, index: number) => void;
  /** Delete on the selected one. */
  onRemove?: (id: string) => void;
  className?: string;
}

/** Where a dragged item would land among `rects`, by its centre. */
const landing = (rects: DOMRect[], at: number, row: boolean, skip = -1) =>
  rects.filter((r, i) => i !== skip && (row ? r.left + r.width / 2 : r.top + r.height / 2) < at).length;

interface Drag { id: string; from: number; x: number; y: number; rects: DOMRect[]; started: boolean; dx: number; dy: number; to: number; over: { list: string; index: number; el: HTMLElement } | null }

/** Items in an order you set. Drag one (by its grip, or anywhere but its
 * controls), or use the keyboard: the arrows select, Alt with an arrow
 * moves the one selected, Delete removes it. Pointer events, not the HTML
 * drag API, so touch and WebDE's key capture work. */
export function ReorderList({ items, onReorder, selected, onSelect, direction = 'column', label, group, name, onMoveOut, onRemove, className }: ReorderListProps) {
  const id = useId();
  const row = direction === 'row';
  const root = useRef<HTMLDivElement>(null);
  const [own, setOwn] = useState<string | undefined>(undefined);
  const sel = selected ?? own;
  const select = (to: string) => { setOwn(to); onSelect?.(to); };
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const [said, setSaid] = useState('');
  const swallowClick = useRef(false);

  const ids = items.map((i) => i.id);
  const move = (what: string, to: number) => {
    const from = ids.indexOf(what);
    if (from < 0 || to === from || to < 0 || to >= ids.length) return;
    const next = ids.filter((x) => x !== what);
    next.splice(to, 0, what);
    onReorder(next);
    setSaid(`${items[from].label} moved to ${to + 1} of ${ids.length}`);
  };
  const update = (d: Drag | null) => { dragRef.current = d; setDrag(d); };

  const down = (e: PointerEvent<HTMLDivElement>, item: ReorderItem, index: number) => {
    if (e.button !== 0) return;
    const t = e.target as HTMLElement;
    if (!t.closest('.k-reorder-grip') && t.closest('button, input, select, textarea, a, label')) return;
    select(item.id);
    const rects = [...root.current!.querySelectorAll<HTMLElement>(':scope > .k-reorder-item')].map((el) => el.getBoundingClientRect());
    dragRef.current = { id: item.id, from: index, x: e.clientX, y: e.clientY, rects, started: false, dx: 0, dy: 0, to: index, over: null };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const moved = (e: PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (!d.started && Math.hypot(dx, dy) < 5) return;
    d.over?.el.classList.remove('k-drop-target');
    let over: Drag['over'] = null;
    if (group && onMoveOut) {
      const el = document.elementsFromPoint(e.clientX, e.clientY).map((x) => x.closest<HTMLElement>(`[data-reorder-group="${CSS.escape(group)}"]`)).find((x) => x && x !== root.current);
      if (el?.dataset.reorderName) {
        const theirs = [...el.querySelectorAll<HTMLElement>(':scope > .k-reorder-item')].map((x) => x.getBoundingClientRect());
        const theirRow = el.dataset.reorderDirection === 'row';
        over = { list: el.dataset.reorderName, index: landing(theirs, theirRow ? e.clientX : e.clientY, theirRow), el };
        el.classList.add('k-drop-target');
      }
    }
    const r = d.rects[d.from];
    const to = over ? d.from : landing(d.rects, row ? r.left + r.width / 2 + dx : r.top + r.height / 2 + dy, row, d.from);
    update({ ...d, started: true, dx: group ? dx : row ? dx : 0, dy: group ? dy : row ? 0 : dy, to, over });
  };
  const up = () => {
    const d = dragRef.current;
    if (!d) return;
    d.over?.el.classList.remove('k-drop-target');
    update(null);
    if (!d.started) return;
    swallowClick.current = true;
    setTimeout(() => { swallowClick.current = false; }, 0);
    if (d.over) onMoveOut?.(d.id, d.over.list, d.over.index);
    else move(d.id, d.to);
  };

  /** How far an item steps aside for the one dragged. */
  const shift = (i: number) => {
    if (!drag?.started || drag.over || i === drag.from) return 0;
    const r = drag.rects, n = r.length;
    const step = n > 1 ? (row ? r[1].left - r[0].left : r[1].top - r[0].top) : 0;
    const size = row ? r[drag.from].width : r[drag.from].height;
    const gap = n > 1 ? step - (row ? r[0].width : r[0].height) : 0;
    if (drag.from < drag.to && i > drag.from && i <= drag.to) return -(size + gap);
    if (drag.to < drag.from && i >= drag.to && i < drag.from) return size + gap;
    return 0;
  };

  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    const i = sel ? ids.indexOf(sel) : -1;
    const back = e.key === 'ArrowUp' || e.key === 'ArrowLeft', fwd = e.key === 'ArrowDown' || e.key === 'ArrowRight';
    if (back || fwd || e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      if (!ids.length) return;
      const to = e.key === 'Home' ? 0 : e.key === 'End' ? ids.length - 1 : i < 0 ? 0 : Math.max(0, Math.min(ids.length - 1, i + (fwd ? 1 : -1)));
      if (e.altKey && sel) move(sel, to);
      else select(ids[to]);
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && sel && onRemove) {
      e.preventDefault();
      const next = ids[i + 1] ?? ids[i - 1];
      onRemove(sel);
      if (next) select(next);
    }
  };

  return (
    <div ref={root} className={cls('k-reorder', row && 'k-row', drag?.started && 'k-dragging', className)} role="listbox" aria-label={label}
      aria-orientation={row ? 'horizontal' : 'vertical'} tabIndex={0} onKeyDown={keys}
      aria-activedescendant={sel && ids.includes(sel) ? `${id}-${sel}` : undefined}
      aria-describedby={`${id}-how`}
      data-reorder-group={group} data-reorder-name={name} data-reorder-direction={direction}
      onClickCapture={(e) => { if (swallowClick.current) { e.stopPropagation(); e.preventDefault(); } }}>
      {items.map((item, i) => {
        const lifted = drag?.started && drag.id === item.id;
        const s = shift(i);
        const style = lifted ? { transform: `translate(${drag.dx}px, ${drag.dy}px)` } : s ? { transform: row ? `translateX(${s}px)` : `translateY(${s}px)` } : undefined;
        return (
          <div key={item.id} id={`${id}-${item.id}`} role="option" aria-selected={item.id === sel}
            className={cls('k-reorder-item', item.id === sel && 'k-on', lifted && 'k-lifted', item.grow && 'k-grow')} style={style}
            onPointerDown={(e) => down(e, item, i)} onPointerMove={moved} onPointerUp={up} onPointerCancel={up}>
            <span className="k-reorder-grip" aria-hidden><Icon icon={GripVertical} size="sm" /></span>
            {(item.icon || item.media) && <span className="k-reorder-media">{item.icon ? <Icon icon={item.icon} /> : item.media}</span>}
            <span className="k-reorder-text">
              <span className="k-reorder-label">{item.label}</span>
              {item.detail && <span className="k-reorder-detail">{item.detail}</span>}
            </span>
            {item.end && <span className="k-reorder-end">{item.end}</span>}
          </div>
        );
      })}
      <span id={`${id}-how`} hidden>Alt with an arrow key moves the one selected.</span>
      <span className="k-sr" aria-live="polite">{said}</span>
    </div>
  );
}
