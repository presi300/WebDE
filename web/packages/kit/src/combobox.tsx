// Text with suggestions under it: Combobox, and PathField built on it.

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Folder } from 'lucide-react';
import { cls, Icon, type LucideIcon } from './Button';

export interface Suggestion { value: string; label: ReactNode; detail?: string; icon?: LucideIcon }

export interface ComboboxProps {
  value: string;
  onChange: (v: string) => void;
  suggestions: readonly Suggestion[];
  /** One was taken: Enter on the highlighted one, or a click. */
  onPick: (s: Suggestion) => void;
  /** Enter with none highlighted. */
  onEnter?: () => void;
  loading?: boolean;
  /** A line above the suggestions ("Folders in ~/Downloads starting with “we”"). */
  heading?: string;
  footer?: ReactNode;
  label: string;
  icon?: LucideIcon;
  /** Highlight the first suggestion as they change, so Enter takes it. */
  highlightFirst?: boolean;
  /** Keys before the field's own; `active` is the highlighted one. Call
   * preventDefault to stop them. */
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement>, active: Suggestion | undefined) => void;
  /** Escape with the list closed. Without it, Escape goes to what holds
   * the field. */
  onEscape?: () => void;
  placeholder?: string;
  className?: string;
  ref?: React.Ref<HTMLInputElement>;
}

/** The longest start all of `values` share. */
const common = (values: string[]) => values.reduce((a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return a.slice(0, i); });

/** A text field with suggestions under it. The list opens as the value
 * changes while the field has the keyboard, and it never takes the
 * keyboard itself: ↑ and ↓ move the highlight, Enter takes it, Tab
 * completes what they all start with, Escape closes it. The caller works
 * out the suggestions. */
export function Combobox({ value, onChange, suggestions, onPick, onEnter, loading, heading, footer, label, icon, highlightFirst, onKeyDown, onEscape, placeholder, className, ref }: ComboboxProps) {
  const id = useId();
  const input = useRef<HTMLInputElement | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const setRef = (el: HTMLInputElement | null) => {
    input.current = el;
    if (typeof ref === 'function') ref(el);
    else if (ref) (ref as React.RefObject<HTMLInputElement | null>).current = el;
  };
  // A new value, typed or set while the field has the keyboard, opens it.
  useEffect(() => { if (document.activeElement === input.current) setOpen(true); }, [value]);
  const keyOf = suggestions.map((s) => s.value).join('\n');
  useEffect(() => setActive(highlightFirst && suggestions.length ? 0 : -1), [keyOf, highlightFirst]);
  useEffect(() => { list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }); }, [active]);
  const shown = open && (suggestions.length > 0 || loading);
  const current = shown ? suggestions[active] : undefined;

  const keys = (e: KeyboardEvent<HTMLInputElement>) => {
    onKeyDown?.(e, current);
    if (e.defaultPrevented) return;
    const n = suggestions.length;
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && n) {
      e.preventDefault();
      if (!shown) { setOpen(true); return; }
      setActive((i) => (e.key === 'ArrowDown' ? (i + 1) % n : i <= 0 ? n - 1 : i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (current) { setOpen(false); onPick(current); } else { setOpen(false); onEnter?.(); }
    } else if (e.key === 'Tab' && !e.shiftKey && shown && n) {
      const start = common(suggestions.map((s) => s.value));
      if (start.length > value.length) { e.preventDefault(); onChange(start); }
    } else if (e.key === 'Escape' && (shown || onEscape)) {
      e.preventDefault();
      e.stopPropagation();
      if (shown) setOpen(false); else onEscape?.();
    }
  };

  return (
    <span className={cls('k-field', 'k-combobox', className)}>
      {icon && <Icon icon={icon} size="sm" className="k-field-icon" />}
      <input ref={setRef} value={value} placeholder={placeholder} spellCheck={false} autoComplete="off" aria-label={label}
        role="combobox" aria-expanded={!!shown} aria-controls={`${id}-list`} aria-autocomplete="list"
        aria-activedescendant={current ? `${id}-${active}` : undefined}
        onChange={(e) => onChange(e.target.value)} onKeyDown={keys} onBlur={() => setOpen(false)} />
      {shown && (
        <div ref={list} id={`${id}-list`} className="k-combobox-list" role="listbox" aria-label={heading || label}
          onPointerDown={(e) => e.preventDefault()}>
          {heading && <div className="k-combobox-head" aria-hidden>{heading}</div>}
          {suggestions.map((s, i) => (
            <div key={s.value} id={`${id}-${i}`} role="option" aria-selected={i === active} className={cls('k-combobox-option', i === active && 'k-on')}
              onPointerEnter={() => setActive(i)} onClick={() => { setOpen(false); onPick(s); }}>
              {s.icon && <Icon icon={s.icon} size="sm" className="k-combobox-icon" />}
              <span className="k-combobox-label">{s.label}</span>
              {s.detail && <span className="k-combobox-detail">{s.detail}</span>}
            </div>
          ))}
          {loading && !suggestions.length && <div className="k-combobox-head">Looking…</div>}
          {footer && <div className="k-combobox-foot">{footer}</div>}
        </div>
      )}
    </span>
  );
}

export interface PathFieldProps {
  value: string;
  onChange: (v: string) => void;
  /** Enter, or a folder picked: the path with `~` filled in. */
  onOpen: (path: string) => void;
  /** The folders in a folder (the field asks for each folder once). */
  list: (folder: string) => Promise<{ name: string; detail?: string }[]>;
  /** What `~` stands for. */
  home?: string;
  label?: string;
  onEscape?: () => void;
  className?: string;
  ref?: React.Ref<HTMLInputElement>;
}

/** A path to type or paste. As you type, it lists the folders inside the
 * folder typed so far that start with the rest (hidden ones once the rest
 * starts with a dot). `/` on a highlighted one goes into it, and `~`
 * stands for `home`. */
export function PathField({ value, onChange, onOpen, list, home, label = 'Path', onEscape, className, ref }: PathFieldProps) {
  const cut = value.lastIndexOf('/') + 1;
  const folder = value.slice(0, cut), rest = value.slice(cut);
  const full = (p: string) => (home ? p.replace(/^~(?=\/|$)/, home) : p);
  const [names, setNames] = useState<{ folder: string; names: { name: string; detail?: string }[] } | null>(null);
  const asked = useRef<Record<string, Promise<{ name: string; detail?: string }[]>>>({});
  useEffect(() => {
    if (!folder) { setNames(null); return; }
    let stale = false;
    const f = full(folder);
    asked.current[f] ??= list(f).catch(() => []);
    asked.current[f].then((n) => { if (!stale) setNames({ folder, names: n }); });
    return () => { stale = true; };
  }, [folder, home]);
  const low = rest.toLowerCase();
  const matches = names?.folder === folder
    ? names.names.filter((n) => n.name.toLowerCase().startsWith(low) && (rest.startsWith('.') || !n.name.startsWith('.')))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })).slice(0, 60)
    : [];
  const suggestions = matches.map((n): Suggestion => ({
    value: `${folder}${n.name}/`, icon: Folder, detail: n.detail,
    label: <><b>{n.name.slice(0, rest.length)}</b>{n.name.slice(rest.length)}/</>,
  }));
  const open = (p: string) => onOpen(full(p.length > 1 ? p.replace(/\/+$/, '') : p));
  const here = folder.length > 1 ? folder.replace(/\/$/, '') : folder;
  return (
    <Combobox ref={ref} className={cls('k-path', className)} label={label} value={value} onChange={onChange}
      suggestions={suggestions} loading={!!folder && names?.folder !== folder} highlightFirst={!!rest}
      heading={rest ? `Folders in ${here} starting with “${rest}”` : `Folders in ${here}`}
      footer="Tab completes, / goes into the one chosen"
      onPick={(s) => open(s.value)} onEnter={() => value.trim() && open(value.trim())} onEscape={onEscape}
      onKeyDown={(e, active) => {
        if (e.key === '/' && active && rest) { e.preventDefault(); onChange(active.value); }
      }} />
  );
}
