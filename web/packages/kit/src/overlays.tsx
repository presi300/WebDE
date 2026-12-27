// Things that float over the desktop: popovers, menus, dialogs, tooltips.
//
// The focus rule: an overlay takes the keyboard while it's open (keys go
// to it, not to apps: the library's isTyping() sees [data-overlay]), and
// gives it back to what had it when it closes, unless the user has moved on
// to another field. What to do when that's gone: onOverlayClosed.

import { cloneElement, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactElement, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { cls, Icon, IconButton, Kbd, type LucideIcon } from './Button';

let closed: (overlay: Element | null) => void = () => {};

/** What happens when an overlay closes and what had the keyboard before is
 * gone, or was nothing on the page: WebDE's shell gives the keyboard back to
 * the app window in front. Without it, nothing does. */
export function onOverlayClosed(fn: (overlay: Element | null) => void) { closed = fn; }

/** A screen rectangle an overlay is placed next to. */
export interface Anchor {
  x: number; y: number; w: number; h: number;
  /** The button it was measured from, which closes what it opened. */
  el?: Element;
}

export function anchorOf(el: Element): Anchor {
  const r = el.getBoundingClientRect();
  // A button on a bar (`data-panel`): measured from the bar's edge across
  // it, so what opens from it never covers the bar.
  const p = el.closest('[data-panel]')?.getBoundingClientRect();
  if (p && p.width >= p.height) return { x: r.left, y: p.top, w: r.width, h: p.height, el };
  if (p) return { x: p.left, y: r.top, w: p.width, h: r.height, el };
  return { x: r.left, y: r.top, w: r.width, h: r.height, el };
}

/** An overlay's own size, without the transforms of its opening animation
 * (which `getBoundingClientRect` would include, placing it off by them). */
const sizeOf = (el: HTMLElement) => ({ width: el.offsetWidth, height: el.offsetHeight });

const MARGIN = 6;

/** Where a box of `size` goes next to `a`: below, else above, else beside;
 * always on screen. */
export function placeNear(a: Anchor, size: { width: number; height: number }) {
  const vw = window.innerWidth, vh = window.innerHeight;
  let left = a.x, top = a.y + a.h + MARGIN;
  if (top + size.height > vh - MARGIN) top = a.y - size.height - MARGIN;
  if (top < MARGIN) {
    top = Math.min(vh - size.height - MARGIN, Math.max(MARGIN, a.y));
    left = a.x + a.w + MARGIN;
    if (left + size.width > vw - MARGIN) left = a.x - size.width - MARGIN;
  }
  return { left: Math.max(MARGIN, Math.min(left, vw - size.width - MARGIN)), top: Math.max(MARGIN, top) };
}

/** Closes on Escape and on a press outside `ref`. Not on one on `opener`,
 * the button that opened it: its click closes it. */
export function useDismiss(ref: React.RefObject<HTMLElement | null>, onClose: () => void, { escape = true, outside = true, opener }: { escape?: boolean; outside?: boolean; opener?: Element } = {}) {
  useEffect(() => {
    const down = (e: PointerEvent) => {
      const t = e.target as Element;
      if (ref.current && !ref.current.contains(t) && !opener?.contains(t)) onClose();
    };
    // After what's inside had its turn (a field clearing itself, a dialog
    // on top): those stop the key. Escape in another overlay is its own.
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const t = e.target as Element;
      if (t.closest?.('[data-overlay]') && !ref.current?.contains(t)) return;
      e.stopPropagation();
      onClose();
    };
    if (outside) document.addEventListener('pointerdown', down, true);
    if (escape) window.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      window.removeEventListener('keydown', key);
    };
  }, [ref, onClose, escape, outside, opener]);
}

/** Takes the keyboard on open (the first field marked autoFocus, else the
 * overlay itself); on close gives it back to the app, or to the overlay it
 * was opened from. While it's open it
 * keeps it when the part that had it goes (a list's item with a button that
 * removed it): otherwise the next key would go to the app behind. */
export function useOverlayFocus(ref: React.RefObject<HTMLElement | null>, enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    const el = ref.current, before = document.activeElement as HTMLElement | null;
    // Opened from another overlay: that has the keyboard next, not the app.
    const from = before?.closest<HTMLElement>('[data-overlay]');
    if (el && !el.contains(before)) {
      (el.querySelector<HTMLElement>('[autofocus], [data-autofocus]') ?? el).focus({ preventScroll: true });
    }
    const removals = new MutationObserver(() => {
      if (document.activeElement === document.body) el?.focus({ preventScroll: true });
    });
    if (el) removals.observe(el, { childList: true, subtree: true });
    return () => {
      removals.disconnect();
      setTimeout(() => {
        const now = document.activeElement;
        if (!from?.isConnected || (now && now !== document.body && !el?.contains(now))) closed(el);
        else (before!.isConnected ? before! : from).focus({ preventScroll: true });
      }, 0);
    };
  }, [ref, enabled]);
}

/** A panel next to an anchor (a bar button), kept on screen. A `passive`
 * one (shown on hover: previews, tips) leaves the keyboard with the app:
 * it doesn't take focus or Escape. */
export function Popover({ anchor, onClose, children, className, label, passive, onPointerEnter, onPointerLeave }: {
  anchor: Anchor; onClose: () => void; children: ReactNode; className?: string; label?: string; passive?: boolean;
  onPointerEnter?: (e: React.PointerEvent) => void; onPointerLeave?: (e: React.PointerEvent) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const place = () => setPos(placeNear(anchor, sizeOf(el)));
    place();
    // Content arriving later (lists loading) changes the size.
    const ro = new ResizeObserver(place);
    ro.observe(el);
    return () => ro.disconnect();
  }, [anchor.x, anchor.y, anchor.w, anchor.h]);
  useDismiss(ref, onClose, { escape: !passive, opener: anchor.el });
  useOverlayFocus(ref, !passive);
  return createPortal(
    <div ref={ref} className={cls('k-popover', passive && 'k-passive', className)} data-overlay={passive ? undefined : ''} role={passive ? 'tooltip' : 'dialog'}
      aria-label={label} tabIndex={-1} style={pos ?? { left: -9999, top: -9999 }} onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave}>{children}</div>,
    document.body,
  );
}

/** A bar button's popover: [anchor (null when closed), toggle, close]. */
export function usePopover(): [Anchor | null, (e: React.MouseEvent) => void, () => void] {
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const toggle = (e: React.MouseEvent) => {
    // Measured now: React clears currentTarget before the updater runs.
    const at = anchorOf(e.currentTarget);
    setAnchor((a) => (a ? null : at));
  };
  return [anchor, toggle, () => setAnchor(null)];
}

// ------------------------------------------------------------ menus

export interface MenuItem {
  label?: string;
  icon?: LucideIcon;
  action?: () => void;
  disabled?: boolean;
  danger?: boolean;
  /** Shown with a check mark (an option that's on). */
  checked?: boolean;
  /** A key that does the same, shown at the end: one key, or keys pressed
   * together ("Ctrl+W"). */
  shortcut?: string;
  /** A second line under the label. */
  description?: string;
  /** A group title (not an action): the items under it belong together. */
  heading?: string;
  separator?: boolean;
  /** Opens in place of this menu, with a way back. */
  submenu?: MenuItem[];
}

const focusables = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('[data-menu-item]:not(:disabled)')];

/** Moves focus between a container's items with the arrow keys, Home and
 * End. For menus and lists. */
export function arrowNav(e: KeyboardEvent<HTMLElement>, root: HTMLElement | null, vertical = true) {
  if (!root) return;
  const keys = vertical ? ['ArrowDown', 'ArrowUp'] : ['ArrowRight', 'ArrowLeft'];
  const items = focusables(root);
  if (!items.length) return;
  const i = items.indexOf(document.activeElement as HTMLElement);
  let next = -1;
  if (e.key === keys[0]) next = i < 0 ? 0 : (i + 1) % items.length;
  else if (e.key === keys[1]) next = i < 0 ? items.length - 1 : (i - 1 + items.length) % items.length;
  else if (e.key === 'Home') next = 0;
  else if (e.key === 'End') next = items.length - 1;
  if (next < 0) return;
  e.preventDefault();
  items[next].focus();
}

/** A list of actions. `onDone` runs after one is chosen (to close what
 * holds the menu). */
export function Menu({ items, onDone, label }: { items: MenuItem[]; onDone: () => void; label?: string }) {
  const [stack, setStack] = useState<MenuItem[][]>([]);
  const shown = stack.length ? stack[stack.length - 1] : items;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { focusables(ref.current!)[0]?.focus({ preventScroll: true }); }, [shown]);
  useEffect(() => setStack([]), [items]);
  return (
    <div ref={ref} className="k-menu" role="menu" aria-label={label} onKeyDown={(e) => {
      arrowNav(e, ref.current);
      if ((e.key === 'ArrowLeft' || e.key === 'Backspace') && stack.length) { e.preventDefault(); setStack(stack.slice(0, -1)); }
    }}>
      {stack.length > 0 && <>
        <button type="button" data-menu-item role="menuitem" className="k-menu-item" onClick={() => setStack(stack.slice(0, -1))}>
          <Icon icon={ChevronLeft} size="sm" className="k-menu-icon" /><span className="k-menu-label">Back</span>
        </button>
        <div className="k-menu-sep" role="separator" />
      </>}
      {shown.map((it, i) => it.separator ? <div key={i} className="k-menu-sep" role="separator" /> : it.heading !== undefined ? (
        <div key={i} className="k-menu-heading" role="presentation">{it.heading}</div>
      ) : (
        <button key={i} type="button" data-menu-item role={it.checked === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={it.checked}
          className={cls('k-menu-item', it.danger && 'k-danger', it.description && 'k-has-desc')} disabled={it.disabled}
          onKeyDown={(e) => { if (e.key === 'ArrowRight' && it.submenu) { e.preventDefault(); setStack([...stack, it.submenu]); } }}
          onClick={() => {
            if (it.submenu) { setStack([...stack, it.submenu]); return; }
            onDone();
            it.action?.();
          }}>
          <span className="k-menu-icon">{it.checked ? <Icon icon={Check} size="sm" /> : it.icon && <Icon icon={it.icon} size="sm" />}</span>
          {it.description
            ? <span className="k-menu-text"><span className="k-menu-label">{it.label}</span><span className="k-menu-desc">{it.description}</span></span>
            : <span className="k-menu-label">{it.label}</span>}
          {it.shortcut && <span className="k-menu-shortcut"><Kbd keys={it.shortcut.split('+')} /></span>}
          {it.submenu && <Icon icon={ChevronRight} size="sm" className="k-menu-arrow" />}
        </button>
      ))}
    </div>
  );
}

/** A menu at a point (a right click), kept on screen. */
export function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const r = sizeOf(ref.current!);
    setPos({ left: Math.max(MARGIN, Math.min(x, window.innerWidth - r.width - MARGIN)), top: Math.max(MARGIN, Math.min(y, window.innerHeight - r.height - MARGIN)) });
  }, [x, y, items]);
  useDismiss(ref, onClose);
  useOverlayFocus(ref);
  useEffect(() => {
    window.addEventListener('blur', onClose);
    return () => window.removeEventListener('blur', onClose);
  }, [onClose]);
  return createPortal(
    <div ref={ref} className="k-popover k-context-menu" data-overlay tabIndex={-1} style={pos} onContextMenu={(e) => e.preventDefault()}>
      <Menu items={items} onDone={onClose} />
    </div>,
    document.body,
  );
}

// ------------------------------------------------------------ dialogs

/** A window over everything that needs an answer. Escape or a click
 * outside cancels (`onClose`); Tab stays inside it. */
export function Dialog({ title, children, actions, onClose, size = 'md', className }: {
  title: string;
  children?: ReactNode;
  /** Its buttons, the main one last. */
  actions?: ReactNode;
  onClose: () => void;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const keys = useModal(ref, onClose);
  return createPortal(
    <div className="k-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} className={cls('k-dialog', `k-dialog-${size}`, className)} data-overlay role="dialog" aria-modal aria-labelledby={titleId} tabIndex={-1} onKeyDown={keys}>
        <header className="k-dialog-head">
          <h2 id={titleId}>{title}</h2>
          <IconButton icon={X} label="Close" size="sm" onClick={onClose} />
        </header>
        {children !== undefined && <div className="k-dialog-body">{children}</div>}
        {actions && <footer className="k-dialog-actions">{actions}</footer>}
      </div>
    </div>,
    document.body,
  );
}

/** The keyboard of something modal: it stays here, even when an app's
 * window is focused behind it (a session reconnecting, a window opening).
 * Overlays over it (menus, another dialog) may take it. Answers the keys
 * of it: Tab goes round inside, Escape closes. */
function useModal(ref: React.RefObject<HTMLElement | null>, onClose: () => void) {
  useOverlayFocus(ref);
  useEffect(() => {
    const back = (e: FocusEvent) => {
      const el = ref.current, t = e.target as Element | null;
      if (!el || !t || el.contains(t) || t.closest?.('[data-overlay]')) return;
      (el.querySelector<HTMLElement>('[autofocus], [data-autofocus]') ?? el).focus({ preventScroll: true });
    };
    document.addEventListener('focusin', back);
    return () => document.removeEventListener('focusin', back);
  }, [ref]);
  return (e: KeyboardEvent) => {
    if (e.key === 'Escape') { e.stopPropagation(); onClose(); return; }
    if (e.key !== 'Tab' || !ref.current) return;
    const all = [...ref.current.querySelectorAll<HTMLElement>('button, input, select, textarea, [href], [tabindex]:not([tabindex="-1"])')].filter((el) => !(el as HTMLButtonElement).disabled);
    if (!all.length) return;
    const [first, last] = [all[0], all[all.length - 1]];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };
}

// ------------------------------------------------------------ coachmarks

/** How far the light around a coachmark's target reaches past it. */
const HALO = 3;

/** A card beside something on screen, which stays lit while the rest is
 * dimmed: a step of a tour. Without a `target` it's in the middle. The rest
 * can't be used while it's open; Escape and its close button close it. */
export function Coachmark({ target, title, children, step, actions, onClose }: {
  target: Element | null;
  title: string;
  children: ReactNode;
  /** Which of how many it is. */
  step?: { at: number; of: number };
  /** Its buttons, the main one last. */
  actions: ReactNode;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const keys = useModal(ref, onClose);
  const [place, setPlace] = useState<{ card: { left: number; top: number }; lit: CSSProperties | null } | null>(null);
  useLayoutEffect(() => {
    const card = ref.current!;
    const update = () => {
      const size = sizeOf(card), r = target?.isConnected ? target.getBoundingClientRect() : null;
      if (!r) {
        setPlace({ card: { left: Math.max(0, (window.innerWidth - size.width) / 2), top: Math.max(0, (window.innerHeight - size.height) / 2) }, lit: null });
        return;
      }
      const a = anchorOf(target!);
      setPlace({
        card: placeNear({ x: a.x - HALO, y: a.y - HALO, w: a.w + HALO * 2, h: a.h + HALO * 2 }, size),
        lit: { left: r.left - HALO, top: r.top - HALO, width: r.width + HALO * 2, height: r.height + HALO * 2 },
      });
    };
    update();
    // What's beside the target moves it by growing (a tray icon arriving).
    const ro = new ResizeObserver(update);
    for (const el of [card, document.documentElement, ...(target?.parentElement?.children ?? [])]) ro.observe(el);
    return () => ro.disconnect();
  }, [target]);
  return createPortal(
    <div className={cls('k-coach-backdrop', !place?.lit && 'k-dim')} onContextMenu={(e) => e.preventDefault()}>
      {place?.lit && <div className="k-coach-lit" style={place.lit} />}
      <div ref={ref} className="k-popover k-coach" data-overlay role="dialog" aria-modal aria-labelledby={titleId} tabIndex={-1} onKeyDown={keys} style={place?.card ?? { left: -9999, top: -9999 }}>
        <header className="k-coach-head">
          <h2 id={titleId}>{title}</h2>
          {step && <IconButton icon={X} label="Close" size="sm" onClick={onClose} />}
        </header>
        {/* (Read out as it changes: the keyboard stays on the button.) */}
        <p aria-live="polite">{children}</p>
        <footer className="k-coach-foot">
          <span className="k-weak">{step && `${step.at} of ${step.of}`}</span>
          {actions}
        </footer>
      </div>
    </div>,
    document.body,
  );
}

// ------------------------------------------------------------ tooltips

/** A short hint over its child, after a moment of hovering or on keyboard
 * focus. The child must take a ref and pointer/focus handlers (an element
 * or a kit control). */
export function Tooltip({ text, children }: { text: string; children: ReactElement<Record<string, unknown>> }) {
  const [at, setAt] = useState<Anchor | null>(null);
  const timer = useRef(0);
  const tip = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    if (!at || !tip.current) { setPos(null); return; }
    const r = sizeOf(tip.current);
    // Above, else below.
    let top = at.y - r.height - MARGIN;
    if (top < MARGIN) top = at.y + at.h + MARGIN;
    setPos({ left: Math.max(MARGIN, Math.min(at.x + at.w / 2 - r.width / 2, window.innerWidth - r.width - MARGIN)), top });
  }, [at]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const show = (e: { currentTarget: EventTarget }, delay: number) => {
    const el = e.currentTarget as Element;
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setAt(anchorOf(el)), delay);
  };
  const hide = () => { clearTimeout(timer.current); setAt(null); };
  const p = children.props as Record<string, ((e: unknown) => void) | undefined>;
  const chain = (name: string, f: (e: { currentTarget: EventTarget }) => void) => (e: { currentTarget: EventTarget }) => { f(e); p[name]?.(e); };
  return <>
    {cloneElement(children, {
      onPointerEnter: chain('onPointerEnter', (e) => show(e, 600)),
      onPointerLeave: chain('onPointerLeave', hide),
      onPointerDown: chain('onPointerDown', hide),
      onFocus: chain('onFocus', (e) => { if ((e.currentTarget as Element).matches(':focus-visible')) show(e, 0); }),
      onBlur: chain('onBlur', hide),
    })}
    {at && createPortal(<div ref={tip} className="k-tooltip" role="tooltip" style={pos ?? { left: -9999, top: -9999 }}>{text}</div>, document.body)}
  </>;
}
