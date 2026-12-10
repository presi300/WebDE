// Showing numbers: a graph of values over time, and the header cell of a
// sortable table (the table itself is `.k-table` in kit.css).

import { ArrowDown, ArrowUp } from 'lucide-react';
import { cls, Icon } from './Button';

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
