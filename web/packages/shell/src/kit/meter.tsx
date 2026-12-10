// A resource's meter: its name and value over a graph of its history.

import { cls } from './Button';
import { Graph, type Series } from './data';

/** One resource: its name, value and a detail line, with a graph of its
 * recent history ('sm': a small graph beside the words, for a list;
 * 'md': the words over a wider graph). With `onSelect` it's an option of
 * a listbox (the caller moves between them). */
export function Meter({ label, value, detail, series, length, max, selected, onSelect, size = 'sm', className }: {
  label: string;
  value: string;
  detail?: string;
  series: Series[];
  /** Points across the graph. */
  length: number;
  max?: number;
  selected?: boolean;
  onSelect?: () => void;
  size?: 'sm' | 'md';
  className?: string;
}) {
  const body = (
    <>
      <Graph series={series} length={length} max={max} height={size === 'sm' ? 34 : 48} label={label} className="k-meter-graph" />
      <span className="k-meter-text">
        <span className="k-meter-head"><b>{label}</b>{size === 'md' && <span className="k-meter-value">{value}</span>}</span>
        {size === 'sm' && <small className="k-meter-value">{value}</small>}
        {detail && <small>{detail}</small>}
      </span>
    </>
  );
  const c = cls('k-meter', `k-meter-${size}`, selected && 'k-on', className);
  return onSelect
    ? <button type="button" role="option" aria-selected={!!selected} tabIndex={selected ? 0 : -1} className={c} onClick={onSelect}>{body}</button>
    : <div className={c}>{body}</div>;
}
