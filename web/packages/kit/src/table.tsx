// A table of rows, or of groups of rows: sortable headers, one row
// selected, the keyboard.

import { useEffect, useRef, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { cls, Icon } from './Button';
import { SortHeader } from './data';
import { scrollToShow } from './layout';

/** A table's column. `value` draws its cell; `heat` (0–1) tints it (busy
 * values); `summary` is a total over the label (the monitor's "41%" over
 * CPU). With `sortable` its header sorts (the table's `onSort`). */
export interface Column<R> {
  id: string;
  label: string;
  value: (r: R) => ReactNode;
  align?: 'start' | 'end';
  /** A CSS width (the rest share what's left). */
  width?: string;
  summary?: string;
  sortable?: boolean;
  heat?: (r: R) => number;
  /** Classes for its cells. */
  cellClass?: (r: R) => string | undefined;
}

/** Rows under a heading across the table; with `onToggle` the heading
 * folds them. */
export interface RowGroup<R> {
  key: string;
  title: string;
  rows: readonly R[];
  /** Shown after the title, in brackets (otherwise the number of rows). */
  count?: number;
  open?: boolean;
  onToggle?: (open: boolean) => void;
}

/** Where a context menu opens: the pointer's place, or (from the keyboard)
 * under the row. */
export interface MenuPoint { clientX: number; clientY: number; preventDefault(): void; stopPropagation(): void }

/** A table of rows (or of groups of rows), sorted by the caller: the
 * header stays put while the rows scroll. One row is selected: ↑ and ↓
 * move it (Home, End), Enter calls `onOpen`, the menu key or Shift+F10
 * `onContextMenu`; other keys go to `onKeyDown` first. */
export function DataTable<R>({ columns, rows, groups, rowKey, rowTitle, rowClass, sort, onSort, selected, onSelect, onOpen, onContextMenu, onKeyDown, empty, label, className, layout = 'fixed' }: {
  columns: readonly Column<R>[];
  rows?: readonly R[];
  groups?: readonly RowGroup<R>[];
  rowKey: (r: R) => string;
  /** Shown on hover. */
  rowTitle?: (r: R) => string | undefined;
  rowClass?: (r: R) => string | undefined;
  sort?: { column: string; dir: 'asc' | 'desc' };
  onSort?: (column: string) => void;
  selected?: string | null;
  onSelect?: (key: string) => void;
  onOpen?: (key: string) => void;
  onContextMenu?: (key: string, at: MenuPoint) => void;
  onKeyDown?: (e: KeyboardEvent) => void;
  /** In place of the rows when there are none. */
  empty?: ReactNode;
  label: string;
  className?: string;
  /** 'fixed': the columns' widths; 'auto': as wide as their contents. */
  layout?: 'fixed' | 'auto';
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const parts: RowGroup<R>[] = groups ? [...groups] : [{ key: '', title: '', rows: rows || [] }];
  const shown = parts.flatMap((g) => (g.open === false ? [] : g.rows));
  const keys = shown.map(rowKey);

  useEffect(() => {
    if (selected != null) scrollToShow(wrap.current, wrap.current?.querySelector(`tr[data-key="${CSS.escape(selected)}"]`));
  }, [selected]);

  const keyDown = (e: KeyboardEvent) => {
    onKeyDown?.(e);
    if (e.defaultPrevented) return;
    const i = selected == null ? -1 : keys.indexOf(selected);
    const go = (n: number) => { e.preventDefault(); const k = keys[Math.max(0, Math.min(keys.length - 1, n))]; if (k !== undefined) onSelect?.(k); };
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i < 0 ? 0 : i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(keys.length - 1);
    else if (e.key === 'Enter' && i >= 0 && onOpen) { e.preventDefault(); onOpen(keys[i]); }
    else if ((e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) && i >= 0 && onContextMenu) {
      const row = wrap.current?.querySelector(`tr[data-key="${CSS.escape(keys[i])}"]`)?.getBoundingClientRect();
      onContextMenu(keys[i], { clientX: (row?.left ?? 0) + 24, clientY: row?.bottom ?? 0, preventDefault: () => e.preventDefault(), stopPropagation: () => e.stopPropagation() });
    }
  };

  const sorted = (c: Column<R>) => (sort?.column === c.id ? sort.dir : null);
  const n = columns.length;
  return (
    <div ref={wrap} className={cls('k-table-wrap', className)} tabIndex={0} role="region" aria-label={label} onKeyDown={keyDown}>
      <table className={cls('k-table', layout === 'fixed' && 'k-fixed')}>
        <colgroup>{columns.map((c) => <col key={c.id} style={c.width ? { width: c.width } : undefined} />)}</colgroup>
        <thead><tr>
          {columns.map((c) => (c.sortable && onSort
            ? <SortHeader key={c.id} label={c.label} sub={c.summary} align={c.align} sorted={sorted(c)} onSort={() => onSort(c.id)} />
            : <th key={c.id} className={cls(c.align === 'end' && 'k-end')}><span className="k-th">{c.summary !== undefined && <span className="k-sort-sub">{c.summary}</span>}<span className="k-sort-label">{c.label}</span></span></th>))}
        </tr></thead>
        {parts.map((g) => (!g.key || g.rows.length) ? (
          <tbody key={g.key || 'rows'}>
            {g.key && (
              <tr className="k-table-group">
                <th colSpan={n} scope="rowgroup">
                  {g.onToggle
                    ? <button type="button" className="k-table-group-toggle" aria-expanded={g.open !== false} tabIndex={-1} onClick={() => g.onToggle!(g.open === false)}>
                        <Icon icon={g.open === false ? ChevronRight : ChevronDown} size="sm" />{g.title} <span className="k-group-count">{g.count ?? g.rows.length}</span>
                      </button>
                    : <span className="k-table-group-title">{g.title} <span className="k-group-count">{g.count ?? g.rows.length}</span></span>}
                </th>
              </tr>
            )}
            {g.open !== false && g.rows.map((r) => {
              const k = rowKey(r);
              return (
                <tr key={k} data-key={k} className={cls(k === selected && 'k-on', rowClass?.(r))} aria-selected={k === selected} title={rowTitle?.(r)}
                  onClick={() => onSelect?.(k)} onDoubleClick={() => onOpen?.(k)}
                  onContextMenu={onContextMenu && ((e) => { onSelect?.(k); onContextMenu(k, e); })}>
                  {columns.map((c) => {
                    const h = c.heat?.(r);
                    return <td key={c.id} className={cls(c.align === 'end' && 'k-end', h !== undefined && 'k-heat', c.cellClass?.(r))}
                      style={h !== undefined ? { '--heat': Math.max(0, Math.min(1, h)) } as CSSProperties : undefined}>{c.value(r)}</td>;
                  })}
                </tr>
              );
            })}
          </tbody>
        ) : null)}
        {!shown.length && !parts.some((g) => g.key && g.rows.length) && empty !== undefined && <tbody><tr className="k-table-empty"><td colSpan={n}>{empty}</td></tr></tbody>}
      </table>
    </div>
  );
}
