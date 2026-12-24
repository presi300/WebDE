// Choosing by eye: cards (with pictures), colours, and real components
// drawn small for the pictures (Miniature). Apart from fields.tsx, so the
// main script doesn't carry them (Settings does).

import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Check, Pencil, X } from 'lucide-react';
import { cls, Icon, IconButton, type LucideIcon } from './Button';

/** The default text size (px, tokens.css): cards are as wide as asked at it. */
const BASE_FONT = 13;

export interface CardOption<T extends string> {
  value: T;
  label: string;
  description?: string;
  icon?: LucideIcon;
  /** A picture of the choice: real components drawn small (Miniature), a
   * wallpaper, a sample of text. */
  preview?: ReactNode;
  disabled?: boolean;
  /** It can be changed (`onEdit`). */
  editable?: boolean;
  /** It can't be taken away (`onRemove`). */
  fixed?: boolean;
}

/** One of a few choices, as cards (a radio group): 'card' puts each one's
 * picture (or its icon) over its name and a line about it; 'compact' its
 * icon and words in a row. The chosen one has the accent's ring and a
 * check. The arrows move between them, past disabled ones. With `onRemove`
 * each can be taken away, but for the last and `fixed` ones: a button on it, or Delete. */
export function OptionCards<T extends string>({ value, options, onChange, onRemove, onEdit, label, columns, minWidth, look = 'card' }: {
  value: T;
  options: readonly CardOption<T>[];
  onChange: (v: T) => void;
  onRemove?: (v: T) => void;
  /** For the options that are `editable`: a pencil, and F2. */
  onEdit?: (v: T) => void;
  label: string;
  /** Cards side by side (otherwise as many as fit, `minWidth` wide or more: px at the default
   * text size, and wider with larger text). */
  columns?: number;
  minWidth?: number;
  look?: 'card' | 'compact';
}) {
  const group = useRef<HTMLDivElement>(null);
  const focus = (v: T) => group.current?.querySelector<HTMLElement>(`[data-value="${CSS.escape(v)}"]`)?.focus();
  const open = options.filter((o) => !o.disabled);
  const move = (e: KeyboardEvent, by: number) => {
    e.preventDefault();
    if (!open.length) return;
    const i = open.findIndex((o) => o.value === value);
    const next = open[i < 0 ? 0 : (i + by + open.length) % open.length];
    onChange(next.value);
    focus(next.value);
  };
  const removable = (o: CardOption<T>) => !!onRemove && !o.fixed && options.length > 1;
  const remove = (v: T) => {
    // The keyboard goes to the next card, or the one before the last.
    const i = open.findIndex((o) => o.value === v), next = open[i + 1] ?? open[i - 1];
    if (next) focus(next.value);
    onRemove?.(v);
  };
  const chosen = open.some((o) => o.value === value);
  const grid = columns ? `repeat(${columns}, minmax(0, 1fr))` : minWidth ? `repeat(auto-fill, minmax(min(100%, calc(var(--font-size) * ${minWidth / BASE_FONT})), 1fr))` : undefined;
  return (
    <div ref={group} className={cls('k-cards', look === 'compact' && 'k-compact')} role="radiogroup" aria-label={label} style={grid ? { gridTemplateColumns: grid } : undefined}>
      {options.map((o) => {
        const on = o.value === value;
        const card = (
          <button key={o.value} type="button" role="radio" data-value={o.value} aria-checked={on} disabled={o.disabled}
            aria-keyshortcuts={[removable(o) && 'Delete', onEdit && o.editable && 'F2'].filter(Boolean).join(' ') || undefined} tabIndex={on || (!chosen && o === open[0]) ? 0 : -1}
            className={cls('k-card', on && 'k-on', o.preview !== undefined && 'k-has-preview')} onClick={() => onChange(o.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight' || e.key === 'ArrowDown') move(e, 1);
              else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') move(e, -1);
              else if (e.key === 'Delete' && removable(o)) { e.preventDefault(); remove(o.value); }
              else if (e.key === 'F2' && onEdit && o.editable) { e.preventDefault(); onEdit(o.value); }
            }}>
            {o.preview !== undefined && <span className="k-card-preview">{o.preview}</span>}
            <span className="k-card-head">
              {o.icon && o.preview === undefined && <Icon icon={o.icon} size={look === 'compact' ? 'md' : 'sm'} />}
              <span className="k-card-words">
                <b title={o.preview !== undefined ? o.label : undefined}>{o.label}</b>
                {o.description && <span className="k-card-text">{o.description}</span>}
              </span>
              <span className="k-card-check">{on && <Icon icon={Check} size="sm" />}</span>
            </span>
          </button>
        );
        return onRemove || onEdit ? (
          <div key={o.value} className="k-card-slot">
            {card}
            {onEdit && o.editable && <IconButton icon={Pencil} size="sm" label={`Edit ${o.label}`} className="k-card-remove k-card-edit" tabIndex={-1} onClick={() => onEdit(o.value)} />}
            {removable(o) && <IconButton icon={X} size="sm" label={`Remove ${o.label}`} className="k-card-remove" tabIndex={-1} onClick={() => remove(o.value)} />}
          </div>
        ) : card;
      })}
    </div>
  );
}

/** Colours to pick from, each with its name, and with `custom` one more,
 * "Other…", that opens the browser's colour picker (a colour that isn't
 * one of them shows there). A radio group: the arrows move and choose. */
export function Swatches({ value, colors, onChange, label, custom }: {
  value: string;
  colors: readonly { color: string; name: string }[];
  onChange: (color: string) => void;
  label: string;
  custom?: boolean;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const known = colors.some((c) => same(c.color, value));
  const move = (e: KeyboardEvent, by: number) => {
    e.preventDefault();
    const i = colors.findIndex((c) => same(c.color, value));
    const next = colors[i < 0 ? (by > 0 ? 0 : colors.length - 1) : (i + by + colors.length) % colors.length];
    onChange(next.color);
    (e.currentTarget.parentElement?.querySelector(`[data-value="${CSS.escape(next.color)}"]`) as HTMLElement | null)?.focus();
  };
  const keys = (e: KeyboardEvent) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') move(e, 1);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') move(e, -1);
  };
  const pick = () => { const p = picker.current; if (!p) return; try { p.showPicker(); } catch { p.click(); } };
  return (
    <span className="k-swatches" role="radiogroup" aria-label={label}>
      {colors.map((c, i) => {
        const on = same(c.color, value);
        return (
          <button key={c.color} type="button" role="radio" data-value={c.color} aria-checked={on} aria-label={c.name} title={c.name}
            tabIndex={on || (!known && !custom && i === 0) ? 0 : -1}
            className={cls('k-swatch', on && 'k-on')} style={{ background: c.color }} onClick={() => onChange(c.color)} onKeyDown={keys} />
        );
      })}
      {custom && (
        <button type="button" role="radio" aria-checked={!known} tabIndex={known ? -1 : 0} className={cls('k-swatch-other', !known && 'k-on')}
          title={known ? 'Another colour' : `Another colour: ${value}`} onClick={pick} onKeyDown={keys}>
          <span className="k-swatch-dot" style={known ? undefined : { background: value }} />Other…
          <input ref={picker} type="color" tabIndex={-1} aria-hidden value={/^#[0-9a-f]{6}$/i.test(value) ? value : '#000000'}
            onChange={(e) => onChange(e.target.value)} />
        </button>
      )}
    </span>
  );
}

/** Real components drawn small, for a picture of a choice: `children` are
 * laid out at `width` × `height` and scaled by `scale`, or with `fit` to
 * the width there is. Nothing inside can be clicked or focused; to a
 * screen reader it's a picture, `label`. */
export function Miniature({ width, height, scale = 0.5, fit, label, children, className }: {
  width: number;
  height: number;
  scale?: number;
  fit?: boolean;
  label: string;
  children: ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [fitted, setFitted] = useState(scale);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!fit || !el) return;
    const measure = () => { if (el.clientWidth) setFitted(el.clientWidth / width); };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [fit, width]);
  const k = fit ? fitted : scale;
  return (
    <span ref={ref} className={cls('k-mini', className)} role="img" aria-label={label}
      style={fit ? { width: '100%', height: height * k } : { width: width * k, height: height * k }}>
      <span className="k-mini-inner" inert aria-hidden style={{ width, height, transform: `scale(${k})` }}>{children}</span>
    </span>
  );
}
