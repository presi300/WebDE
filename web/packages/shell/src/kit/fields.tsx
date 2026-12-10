// Inputs: text, search, choices (cards, colours), switches, sliders and
// slider rows, tabs, keys.

import { useEffect, useRef, useState, type InputHTMLAttributes, type KeyboardEvent, type ReactNode } from 'react';
import { Check, ChevronDown, Search, Volume2, VolumeX, X } from 'lucide-react';
import { comboOf, keyNames } from '@webde/client';
import { cls, Icon, IconButton, Kbd, type LucideIcon } from './Button';

type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'size'>;

export interface TextFieldProps extends InputProps {
  value: string;
  /** Every change, as it's typed. */
  onChange?: (v: string) => void;
  /** The value once it's done: Enter, or leaving the field (for settings
   * that shouldn't apply half-typed). */
  onCommit?: (v: string) => void;
  icon?: LucideIcon;
  invalid?: boolean;
  size?: 'sm' | 'md';
  ref?: React.Ref<HTMLInputElement>;
}

/** A line of text. With only `onCommit`, it keeps its own draft until
 * Enter or blur. */
export function TextField({ value, onChange, onCommit, icon, invalid, size = 'md', className, onKeyDown, onBlur, ref, ...rest }: TextFieldProps) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => { if (onCommit && draft !== value) onCommit(draft); };
  return (
    <span className={cls('k-field', size === 'sm' && 'k-sm', invalid && 'k-invalid', className)}>
      {icon && <Icon icon={icon} size="sm" className="k-field-icon" />}
      <input ref={ref} value={draft} aria-invalid={invalid || undefined} spellCheck={false}
        onChange={(e) => { setDraft(e.target.value); onChange?.(e.target.value); }}
        onKeyDown={(e) => { if (e.key === 'Enter') commit(); onKeyDown?.(e); }}
        onBlur={(e) => { commit(); onBlur?.(e); }}
        {...rest} />
    </span>
  );
}

/** Several lines of text (commands, lists). It keeps its own draft and
 * commits when it's left. */
export function TextArea({ value, onCommit, rows = 3, placeholder, disabled, label }: {
  value: string;
  onCommit: (v: string) => void;
  rows?: number;
  placeholder?: string;
  disabled?: boolean;
  label?: string;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <span className={cls('k-field', 'k-textarea')}>
      <textarea rows={rows} value={draft} placeholder={placeholder} disabled={disabled} aria-label={label} spellCheck={false}
        onChange={(e) => setDraft(e.target.value)} onBlur={() => { if (draft !== value) onCommit(draft); }} />
    </span>
  );
}

export interface SearchFieldProps extends Omit<InputProps, 'onKeyDown'> {
  value: string;
  onChange: (v: string) => void;
  /** Enter: usually "open the first result". */
  onEnter?: () => void;
  /** Escape on an empty field: usually "close". (With text, Escape
   * clears it first.) */
  onEscape?: () => void;
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void;
  ref?: React.Ref<HTMLInputElement>;
}

/** A search box: a magnifier, and a button that clears it. */
export function SearchField({ value, onChange, onEnter, onEscape, onKeyDown, className, placeholder = 'Search', ref, ...rest }: SearchFieldProps) {
  const own = useRef<HTMLInputElement>(null);
  const setRef = (el: HTMLInputElement | null) => {
    own.current = el;
    if (typeof ref === 'function') ref(el);
    else if (ref) (ref as React.RefObject<HTMLInputElement | null>).current = el;
  };
  return (
    <span className={cls('k-field', 'k-search', className)}>
      <Icon icon={Search} size="sm" className="k-field-icon" />
      <input ref={setRef} type="search" role="searchbox" value={value} placeholder={placeholder} spellCheck={false} autoComplete="off"
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); onEnter?.(); }
          else if (e.key === 'Escape' && (value || onEscape)) {
            // (Empty, with nothing of its own to do: what holds it closes.)
            e.preventDefault();
            e.stopPropagation();
            if (value) onChange('');
            else onEscape?.();
          }
          onKeyDown?.(e);
        }}
        {...rest} />
      {value && (
        <button type="button" className="k-field-clear" title="Clear" aria-label="Clear" tabIndex={-1}
          onClick={() => { onChange(''); own.current?.focus(); }}>
          <Icon icon={X} size="sm" />
        </button>
      )}
    </span>
  );
}

/** One of a few choices, in a drop-down. */
export function Select<T extends string>({ value, options, onChange, disabled, label, size = 'md' }: {
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (v: T) => void;
  disabled?: boolean;
  /** For screen readers, when there's no visible label next to it. */
  label?: string;
  size?: 'sm' | 'md';
}) {
  return (
    <span className={cls('k-field', 'k-select', size === 'sm' && 'k-sm')}>
      <select value={value} disabled={disabled} aria-label={label} onChange={(e) => onChange(e.target.value as T)}>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
      <Icon icon={ChevronDown} size="sm" className="k-select-arrow" />
    </span>
  );
}

/** On or off. */
export function Toggle({ value, onChange, disabled, label }: { value: boolean; onChange: (v: boolean) => void; disabled?: boolean; label?: string }) {
  return (
    <button type="button" role="switch" aria-checked={value} aria-label={label} disabled={disabled}
      className={cls('k-toggle', value && 'k-on')} onClick={() => onChange(!value)}>
      <span className="k-toggle-knob" />
    </button>
  );
}

/** A number in a range. `format` shows the value next to it. */
export function Slider({ value, min = 0, max = 100, step = 1, onChange, onCommit, label, format, disabled }: {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onChange: (v: number) => void;
  /** When it's let go (for settings that are costly to apply). */
  onCommit?: (v: number) => void;
  label: string;
  format?: (v: number) => string;
  disabled?: boolean;
}) {
  const fill = max > min ? ((value - min) / (max - min)) * 100 : 0;
  return (
    <span className="k-slider">
      <input type="range" min={min} max={max} step={step} value={value} aria-label={label} disabled={disabled}
        style={{ '--k-fill': `${fill}%` } as React.CSSProperties}
        onChange={(e) => onChange(Number(e.target.value))}
        onPointerUp={(e) => onCommit?.(Number((e.target as HTMLInputElement).value))}
        onKeyUp={(e) => onCommit?.(Number((e.target as HTMLInputElement).value))} />
      {format && <span className="k-slider-value">{format(value)}</span>}
    </span>
  );
}

/** The segmented control: one of two to five short choices, side by side.
 * Arrow keys move and choose, Home and End go to the ends. `full`
 * stretches it to the width. */
export function Tabs<T extends string>({ value, options, onChange, label, size = 'md', full }: {
  value: T;
  options: readonly { value: T; label: string; icon?: LucideIcon }[];
  onChange: (v: T) => void;
  label: string;
  size?: 'sm' | 'md';
  full?: boolean;
}) {
  const move = (e: KeyboardEvent, by: number | 'first' | 'last') => {
    e.preventDefault();
    const i = options.findIndex((o) => o.value === value);
    const next = by === 'first' ? options[0] : by === 'last' ? options[options.length - 1] : options[(i + by + options.length) % options.length];
    onChange(next.value);
    (e.currentTarget.parentElement?.querySelector(`[data-value="${CSS.escape(next.value)}"]`) as HTMLElement | null)?.focus();
  };
  return (
    <div className={cls('k-tabs', size === 'sm' && 'k-sm', full && 'k-full')} role="tablist" aria-label={label}>
      {options.map((o, i) => (
        <button key={o.value} type="button" role="tab" data-value={o.value} aria-selected={o.value === value} tabIndex={o.value === value || (i === 0 && !options.some((x) => x.value === value)) ? 0 : -1}
          className={cls('k-tab', o.value === value && 'k-on')} onClick={() => onChange(o.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight') move(e, 1);
            else if (e.key === 'ArrowLeft') move(e, -1);
            else if (e.key === 'Home') move(e, 'first');
            else if (e.key === 'End') move(e, 'last');
          }}>
          {o.icon && <Icon icon={o.icon} size="sm" />}{o.label}
        </button>
      ))}
    </div>
  );
}

export interface CardOption<T extends string> {
  value: T;
  label: string;
  description?: string;
  icon?: LucideIcon;
  /** A picture of the choice: real components drawn small (Miniature), a
   * wallpaper, a sample of text. */
  preview?: ReactNode;
  disabled?: boolean;
}

/** One of a few choices, as cards (a radio group): 'card' puts each one's
 * picture (or its icon) over its name and a line about it; 'compact' its
 * icon and words in a row. The chosen one has the accent's ring and a
 * check. The arrows move between them, past disabled ones. */
export function OptionCards<T extends string>({ value, options, onChange, label, columns, minWidth, look = 'card' }: {
  value: T;
  options: readonly CardOption<T>[];
  onChange: (v: T) => void;
  label: string;
  /** Cards side by side (otherwise as many as fit, `minWidth` wide or more). */
  columns?: number;
  minWidth?: number;
  look?: 'card' | 'compact';
}) {
  const open = options.filter((o) => !o.disabled);
  const move = (e: KeyboardEvent, by: number) => {
    e.preventDefault();
    if (!open.length) return;
    const i = open.findIndex((o) => o.value === value);
    const next = open[i < 0 ? 0 : (i + by + open.length) % open.length];
    onChange(next.value);
    (e.currentTarget.parentElement?.querySelector(`[data-value="${CSS.escape(next.value)}"]`) as HTMLElement | null)?.focus();
  };
  const chosen = open.some((o) => o.value === value);
  const grid = columns ? `repeat(${columns}, minmax(0, 1fr))` : minWidth ? `repeat(auto-fill, minmax(${minWidth}px, 1fr))` : undefined;
  return (
    <div className={cls('k-cards', look === 'compact' && 'k-compact')} role="radiogroup" aria-label={label} style={grid ? { gridTemplateColumns: grid } : undefined}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button key={o.value} type="button" role="radio" data-value={o.value} aria-checked={on} disabled={o.disabled}
            tabIndex={on || (!chosen && o === open[0]) ? 0 : -1}
            className={cls('k-card', on && 'k-on', o.preview !== undefined && 'k-has-preview')} onClick={() => onChange(o.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight' || e.key === 'ArrowDown') move(e, 1);
              else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') move(e, -1);
            }}>
            {o.preview !== undefined && <span className="k-card-preview">{o.preview}</span>}
            <span className="k-card-head">
              {o.icon && o.preview === undefined && <Icon icon={o.icon} size={look === 'compact' ? 'md' : 'sm'} />}
              <span className="k-card-words">
                <b>{o.label}</b>
                {o.description && <span className="k-card-text">{o.description}</span>}
              </span>
              <span className="k-card-check">{on && <Icon icon={Check} size="sm" />}</span>
            </span>
          </button>
        );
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

/** A volume or a level: its name and value on one line, the slider under
 * it, and with `onMute` a mute button at the start ("Mute Firefox").
 * Scrolling over the slider changes the value by `wheelStep`. `warnAbove`
 * marks values past it (sound louder than 100 %). */
export function SliderRow({ media, label, detail, value, onChange, min = 0, max = 100, step = 1, wheelStep = 5, muted, onMute, muteIcon = Volume2, mutedIcon = VolumeX, format = String, warnAbove, disabled, className }: {
  media?: ReactNode;
  label: string;
  detail?: ReactNode;
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  wheelStep?: number;
  muted?: boolean;
  onMute?: (muted: boolean) => void;
  muteIcon?: LucideIcon;
  mutedIcon?: LucideIcon;
  format?: (v: number) => string;
  warnAbove?: number;
  disabled?: boolean;
  className?: string;
}) {
  const track = useRef<HTMLSpanElement>(null);
  const now = useRef({ value, onChange, min, max, wheelStep, disabled });
  now.current = { value, onChange, min, max, wheelStep, disabled };
  // A listener of its own: React's wheel listeners can't keep the page
  // from scrolling.
  useEffect(() => {
    const el = track.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      const n = now.current;
      if (n.disabled || !e.deltaY) return;
      e.preventDefault();
      const v = Math.max(n.min, Math.min(n.max, Math.round((n.value + (e.deltaY < 0 ? n.wheelStep : -n.wheelStep)) / n.wheelStep) * n.wheelStep));
      if (v !== n.value) n.onChange(v);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, []);
  const clamped = Math.max(min, Math.min(max, value));
  return (
    <div className={cls('k-slider-row', muted && 'k-muted', className)}>
      {media && <span className="k-slider-row-media">{media}</span>}
      <div className="k-slider-row-main">
        <div className="k-slider-row-head">
          <span className="k-slider-row-label">{label}{detail && <span className="k-slider-row-detail">{detail}</span>}</span>
          <span className={cls('k-slider-row-value', warnAbove !== undefined && value > warnAbove && 'k-warn')}>{muted ? 'Muted' : format(value)}</span>
        </div>
        <div className="k-slider-row-controls">
          {onMute && <IconButton icon={muted ? mutedIcon : muteIcon} size="sm" label={muted ? `Unmute ${label}` : `Mute ${label}`} disabled={disabled}
            onClick={() => onMute(!muted)} />}
          <span ref={track} className="k-slider-row-track"><Slider value={clamped} min={min} max={max} step={step} label={label} disabled={disabled} onChange={onChange} /></span>
        </div>
      </div>
    </div>
  );
}

/** Records a key combination: click (or Enter), then press the keys. A
 * modifier on its own counts once it's let go ("Super"); Escape cancels;
 * Backspace or Delete alone clears. Its keys never reach shortcuts or apps
 * (`data-key-capture`). */
export function KeyField({ value, onChange, label, placeholder = 'Click to set', className }: {
  value: string; onChange: (keys: string) => void; label: string; placeholder?: string; className?: string;
}) {
  const [listening, setListening] = useState(false);
  const [pending, setPending] = useState('');
  const stop = (keys?: string) => {
    setListening(false);
    setPending('');
    if (keys !== undefined) onChange(keys);
  };
  return (
    <button type="button" className={cls('k-field', 'k-keyfield', listening && 'k-listening', className)} data-key-capture
      aria-label={`${label}: ${value ? keyNames(value).join(' + ') : 'none'}`} aria-pressed={listening}
      onClick={() => setListening(!listening)} onBlur={() => stop()}
      onKeyDown={(e) => {
        if (!listening) return;
        e.preventDefault();
        e.stopPropagation();
        const plain = !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey;
        if (e.code === 'Escape' && plain) { stop(); return; }
        if ((e.code === 'Backspace' || e.code === 'Delete') && plain) { stop(''); return; }
        const keys = comboOf(e.nativeEvent);
        if (/^(Control|Alt|Shift|Meta|OS)(Left|Right)$/.test(e.code)) setPending(keys);
        else stop(keys);
      }}
      onKeyUp={(e) => {
        if (!listening || !pending) return;
        e.preventDefault();
        stop(pending);
      }}>
      {listening ? (pending ? <Kbd keys={keyNames(pending)} /> : <span className="k-weak">Press the keys…</span>)
        : value ? <Kbd keys={keyNames(value)} /> : <span className="k-weak">{placeholder}</span>}
    </button>
  );
}
