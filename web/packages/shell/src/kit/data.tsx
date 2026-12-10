// Showing data: a graph of values over time, a sortable table's header
// cell, and a month's calendar. (Tables are in table.tsx, meters in
// meter.tsx: apart, so the main script doesn't carry them.)

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight } from 'lucide-react';
import { cls, Icon, IconButton } from './Button';

export interface Series {
  values: number[];
  /** The second series of a pair (sent / received) is drawn in the warning colour. */
  tone?: 'accent' | 'second';
  /** Filled under the line. */
  fill?: boolean;
}

/** Values over time, newest at the right: `length` points fill the width,
 * scaled to `max` (or the peak). `grid` draws quarter lines. */
export function Graph({ series, length, max, height = 60, grid = false, label, className }: {
  series: Series[];
  length: number;
  max?: number;
  height?: number;
  grid?: boolean;
  label: string;
  className?: string;
}) {
  const top = max ?? Math.max(1e-9, ...series.flatMap((s) => s.values));
  const step = 100 / Math.max(1, length - 1);
  const y = (v: number) => (height - (Math.min(Math.max(v, 0), top) / top) * (height - 2) - 1).toFixed(2);
  const line = (v: number[]) => {
    const x0 = 100 - (v.length - 1) * step;
    return v.map((p, i) => `${i ? 'L' : 'M'}${(x0 + i * step).toFixed(2)},${y(p)}`).join('');
  };
  return (
    <svg className={cls('k-graph', className)} viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" style={{ height }} role="img" aria-label={label}>
      {grid && [1, 2, 3].map((q) => <line key={q} x1="0" x2="100" y1={(height * q) / 4} y2={(height * q) / 4} className="k-graph-grid" vectorEffect="non-scaling-stroke" />)}
      {series.map((s, i) => {
        if (s.values.length < 2) return null;
        const d = line(s.values);
        const x0 = 100 - (s.values.length - 1) * step;
        return (
          <g key={i} className={s.tone === 'second' ? 'k-second' : undefined}>
            {s.fill !== false && <path d={`${d}L100,${height}L${x0.toFixed(2)},${height}Z`} className="k-graph-fill" />}
            <path d={d} className="k-graph-line" vectorEffect="non-scaling-stroke" />
          </g>
        );
      })}
    </svg>
  );
}

/** A table column's header: a button that sorts by it, and an arrow when
 * it does. `sub` is a second line (a total, say). */
export function SortHeader({ label, sub, sorted, onSort, align = 'start', className }: {
  label: string;
  sub?: string;
  /** How the table is sorted by this column now, if it is. */
  sorted?: 'asc' | 'desc' | null;
  onSort: () => void;
  align?: 'start' | 'end';
  className?: string;
}) {
  return (
    <th className={cls(align === 'end' && 'k-end', className)} aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : 'none'}>
      <button type="button" className="k-sort" onClick={onSort}>
        <span className="k-sort-text">
          {sub !== undefined && <span className="k-sort-sub">{sub}</span>}
          <span className="k-sort-label">{label}{sorted && <Icon icon={sorted === 'asc' ? ArrowUp : ArrowDown} size="sm" />}</span>
        </span>
      </button>
    </th>
  );
}

const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const monthOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), 1);

/** A month's days, today marked, with the previous and next months and
 * (away from it) back to this one. A grid: the arrows move by a day or a
 * week, PageUp and PageDown by a month, Home and End to the week's ends;
 * Enter or a click picks a day (with `onPick`). Names of days and months
 * are the browser's language's; weeks start on Monday unless `weekStart`
 * says otherwise. */
export function Calendar({ month, onMonth, today, selected, onPick, weekStart = 1 }: {
  /** The month shown (any day in it). */
  month: Date;
  onMonth: (d: Date) => void;
  today: Date;
  selected?: Date;
  onPick?: (d: Date) => void;
  /** The week's first day: 0 = Sunday, 1 = Monday (the default). */
  weekStart?: number;
}) {
  const start = weekStart;
  const first = monthOf(month);
  const [focus, setFocus] = useState<Date>(() => (selected && sameDay(monthOf(selected), first) ? selected : sameDay(monthOf(today), first) ? today : first));
  const grid = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  // The day with the keyboard stays in the month shown.
  const inMonth = focus.getMonth() === first.getMonth() && focus.getFullYear() === first.getFullYear();
  const cursor = inMonth ? focus : sameDay(monthOf(today), first) ? today : first;
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    (grid.current?.querySelector('[tabindex="0"]') as HTMLElement | null)?.focus();
  });

  const lead = (first.getDay() - start + 7) % 7;
  const days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const weeks = Math.ceil((lead + days) / 7);
  const names = [...Array(7)].map((_, i) => {
    const d = new Date(2024, 0, 7 + start + i); // 7 Jan 2024 was a Sunday
    return { short: d.toLocaleDateString([], { weekday: 'narrow' }), long: d.toLocaleDateString([], { weekday: 'long' }) };
  });
  const thisMonth = sameDay(monthOf(today), first);
  const go = (d: Date) => {
    moved.current = true;
    setFocus(d);
    if (!sameDay(monthOf(d), first)) onMonth(monthOf(d));
  };
  const keys = (e: KeyboardEvent) => {
    const by: Record<string, () => Date> = {
      ArrowLeft: () => addDays(cursor, -1), ArrowRight: () => addDays(cursor, 1), ArrowUp: () => addDays(cursor, -7), ArrowDown: () => addDays(cursor, 7),
      PageUp: () => new Date(cursor.getFullYear(), cursor.getMonth() - 1, Math.min(cursor.getDate(), 28)),
      PageDown: () => new Date(cursor.getFullYear(), cursor.getMonth() + 1, Math.min(cursor.getDate(), 28)),
      Home: () => addDays(cursor, -((cursor.getDay() - start + 7) % 7)), End: () => addDays(cursor, 6 - ((cursor.getDay() - start + 7) % 7)),
    };
    if (by[e.key]) { e.preventDefault(); go(by[e.key]()); }
    else if ((e.key === 'Enter' || e.key === ' ') && onPick) { e.preventDefault(); onPick(cursor); }
  };
  return (
    <div className="k-calendar">
      <div className="k-calendar-head">
        <IconButton size="sm" icon={ChevronLeft} label="Previous month" onClick={() => onMonth(new Date(first.getFullYear(), first.getMonth() - 1, 1))} />
        <span className="k-calendar-month" aria-live="polite">{first.toLocaleDateString([], { month: 'long', year: 'numeric' })}</span>
        <IconButton size="sm" icon={ChevronRight} label="Next month" onClick={() => onMonth(new Date(first.getFullYear(), first.getMonth() + 1, 1))} />
      </div>
      <div ref={grid} className="k-calendar-grid" role="grid" aria-label={first.toLocaleDateString([], { month: 'long', year: 'numeric' })} onKeyDown={keys}>
        <div role="row" className="k-calendar-row">
          {names.map((n) => <span key={n.long} role="columnheader" className="k-calendar-dow" aria-label={n.long} title={n.long}>{n.short}</span>)}
        </div>
        {[...Array(weeks)].map((_, w) => (
          <div key={w} role="row" className="k-calendar-row">
            {[...Array(7)].map((_, i) => {
              const n = w * 7 + i - lead + 1;
              if (n < 1 || n > days) return <span key={i} role="gridcell" className="k-calendar-pad" />;
              const d = new Date(first.getFullYear(), first.getMonth(), n);
              const isToday = sameDay(d, today), isPicked = !!selected && sameDay(d, selected);
              return (
                <span key={i} role="gridcell" tabIndex={sameDay(d, cursor) ? 0 : -1} aria-selected={onPick ? isPicked : undefined} aria-current={isToday ? 'date' : undefined}
                  aria-label={d.toLocaleDateString([], { dateStyle: 'full' })}
                  className={cls('k-calendar-day', isToday && 'k-today', isPicked && 'k-on', onPick && 'k-pickable')}
                  onClick={() => { setFocus(d); onPick?.(d); }}>{n}</span>
              );
            })}
          </div>
        ))}
      </div>
      {!thisMonth && <button type="button" className="k-calendar-back" onClick={() => { setFocus(today); onMonth(monthOf(today)); }}>Back to this month</button>}
    </div>
  );
}
