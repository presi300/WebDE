// Inputs: text, search, choices, switches, sliders and slider rows, tabs,
// keys. (Cards and colours are in choosers.tsx.)

import { useEffect, useRef, useState, type InputHTMLAttributes, type KeyboardEvent, type ReactNode } from 'react';
import { ChevronDown, Search, Volume2, VolumeX, X } from 'lucide-react';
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
 * commits when it's left. With `onEnter` it's for writing a message: Enter
 * sends, Shift+Enter makes a new line, it's in the text's font and grows
 * with what's written, up to some lines. */
export function TextArea({ value, onChange, onCommit, onEnter, prose = !!onEnter, rows = 3, placeholder, disabled, label, ref }: {
  value: string;
  onChange?: (v: string) => void;
  onCommit?: (v: string) => void;
  onEnter?: () => void;
  /** Sentences, not code or a list: the page's font, and it grows. */
  prose?: boolean;
  rows?: number;
  placeholder?: string;
  disabled?: boolean;
  label?: string;
  ref?: React.Ref<HTMLTextAreaElement>;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <span className={cls('k-field', 'k-textarea', prose && 'k-writes')}>
      <textarea ref={ref} rows={rows} value={draft} placeholder={placeholder} disabled={disabled} aria-label={label} spellCheck={prose}
        onChange={(e) => { setDraft(e.target.value); onChange?.(e.target.value); }}
        // (Enter that ends a word being composed isn't for sending.)
        onKeyDown={(e) => { if (onEnter && e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); onEnter(); } }}
        onBlur={() => { if (draft !== value) onCommit?.(draft); }} />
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
      <input type="range" min={min} max={max} step={step} value={value} aria-label={label} aria-valuetext={format?.(value)} disabled={disabled}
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
