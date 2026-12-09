// Small shared pieces: icons, popovers, context menus, dialogs, toasts.

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { iconUrl, manager, Emitter, returnFocusToApp, toasts, type Choice } from '@webde/client';
import { useEmitter } from '@webde/client/react';

/** An app icon by theme name / app id, or a letter if there is none. */
export function AppIcon({ name, src, label, size = 20 }: { name?: string; src?: string; label?: string; size?: number }) {
  const [failed, setFailed] = useState(false);
  const url = src || (name ? iconUrl(name) : '');
  useEffect(() => setFailed(false), [url]);
  if (!url || failed) {
    const letter = (label || name || '?').trim().charAt(0).toUpperCase() || '?';
    return <span className="icon-fallback" style={{ width: size, height: size, fontSize: size * 0.55 }}>{letter}</span>;
  }
  return <img className="app-icon" src={url} width={size} height={size} alt="" draggable={false} onError={() => setFailed(true)} />;
}

// ------------------------------------------------------------ popovers

export interface Anchor { x: number; y: number; w: number; h: number }

/** A panel next to an anchor rectangle (a bar button), kept on screen. */
export function Popover({ anchor, onClose, children, className = '' }: { anchor: Anchor; onClose: () => void; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const place = () => {
      const r = el.getBoundingClientRect();
      const vw = window.innerWidth, vh = window.innerHeight;
      // Below/above or beside the anchor, whichever side has room.
      let left = anchor.x, top = anchor.y + anchor.h + 6;
      if (top + r.height > vh - 6) top = anchor.y - r.height - 6;
      if (top < 6) { top = Math.min(vh - r.height - 6, Math.max(6, anchor.y)); left = anchor.x + anchor.w + 6; if (left + r.width > vw - 6) left = anchor.x - r.width - 6; }
      left = Math.max(6, Math.min(left, vw - r.width - 6));
      setPos({ left, top: Math.max(6, top) });
    };
    place();
    // Content that arrives later (lists loading) changes the size.
    const ro = new ResizeObserver(place);
    ro.observe(el);
    return () => ro.disconnect();
  }, [anchor.x, anchor.y, anchor.w, anchor.h]);
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node) && !(e.target as Element).closest?.('[data-popover-anchor]')) onClose();
    };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      window.removeEventListener('keydown', key, true);
    };
  }, [onClose]);
  // Closed: the keyboard goes back to the app (the focus rule, kit/overlays.tsx).
  useEffect(() => { const el = ref.current; return () => { setTimeout(() => returnFocusToApp(el), 0); }; }, []);
  return createPortal(
    <div ref={ref} className={`popover panel ${className}`} style={pos ? pos : { left: -9999, top: -9999 }}>{children}</div>,
    document.body,
  );
}

export function anchorOf(el: Element): Anchor {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
}

/** A bar button with a popover. */
export function usePopover(): [Anchor | null, (e: React.MouseEvent) => void, () => void] {
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const toggle = (e: React.MouseEvent) => {
    // Measured now: React clears currentTarget before the updater runs.
    const at = anchorOf(e.currentTarget);
    setAnchor((a) => (a ? null : at));
  };
  return [anchor, toggle, () => setAnchor(null)];
}

// ------------------------------------------------------------ context menus

export interface MenuItem {
  label?: string;
  icon?: ReactNode;
  action?: () => void;
  disabled?: boolean;
  danger?: boolean;
  separator?: boolean;
  /** Opens in place of this menu (with a way back). */
  submenu?: MenuItem[];
}

const menuState = new (class extends Emitter {
  menu: { x: number; y: number; items: MenuItem[]; stack?: MenuItem[][] } | null = null;
})();

export function openMenu(e: { clientX: number; clientY: number; preventDefault(): void; stopPropagation(): void }, items: MenuItem[]) {
  e.preventDefault();
  e.stopPropagation();
  menuState.menu = { x: e.clientX, y: e.clientY, items };
  menuState.changed();
}

function closeMenu() {
  menuState.menu = null;
  menuState.changed();
  setTimeout(() => returnFocusToApp(), 0);
}

export function ContextMenuHost() {
  useEmitter(menuState);
  const m = menuState.menu;
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: 0, top: 0 });
  useLayoutEffect(() => {
    if (!m || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    setPos({ left: Math.min(m.x, window.innerWidth - r.width - 4), top: Math.min(m.y, window.innerHeight - r.height - 4) });
  }, [m]);
  useEffect(() => {
    if (!m) return;
    const down = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) closeMenu(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') closeMenu(); };
    document.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key, true);
    window.addEventListener('blur', closeMenu);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('blur', closeMenu);
    };
  }, [m]);
  if (!m) return null;
  return createPortal(
    <div ref={ref} className="context-menu panel" style={pos} onContextMenu={(e) => e.preventDefault()}>
      {m.stack && m.stack.length > 0 && <>
        <button className="menu-item" onClick={() => { menuState.menu = { ...m, items: m.stack!.at(-1)!, stack: m.stack!.slice(0, -1) }; menuState.changed(); }}>
          <span className="menu-icon">‹</span>Back
        </button>
        <div className="menu-sep" />
      </>}
      {m.items.map((it, i) => it.separator ? <div key={i} className="menu-sep" /> : (
        <button key={i} className={`menu-item${it.danger ? ' danger' : ''}`} disabled={it.disabled}
          onClick={() => {
            if (it.submenu) {
              menuState.menu = { ...m, items: it.submenu, stack: [...(m.stack || []), m.items] };
              menuState.changed();
              return;
            }
            closeMenu();
            it.action?.();
          }}>
          <span className="menu-icon">{it.icon}</span>{it.label}{it.submenu && <span className="menu-arrow">›</span>}
        </button>
      ))}
    </div>,
    document.body,
  );
}

// ------------------------------------------------------------ dialogs

interface DialogReq {
  title: string;
  message?: string;
  input?: string;
  ok: string;
  danger?: boolean;
  /** Buttons instead of OK: each resolves to its value. */
  choices?: Choice[];
  resolve: (v: string | null) => void;
}

export type { Choice };

const dialogState = new (class extends Emitter {
  current: DialogReq | null = null;
})();

/** Ask for a line of text. Resolves to null when cancelled. */
export function ask(title: string, initial = '', ok = 'OK'): Promise<string | null> {
  return new Promise((resolve) => {
    dialogState.current = { title, input: initial, ok, resolve };
    dialogState.changed();
  });
}

export function confirmDialog(title: string, message: string, ok = 'OK', danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    dialogState.current = { title, message, ok, danger, resolve: (v) => resolve(v !== null) };
    dialogState.changed();
  });
}

/** Ask to pick one of several actions. Resolves to its value, or null. */
export function choose(title: string, message: string, choices: Choice[]): Promise<string | null> {
  return new Promise((resolve) => {
    dialogState.current = { title, message, ok: '', choices, resolve };
    dialogState.changed();
  });
}

export function DialogHost() {
  useEmitter(dialogState);
  const d = dialogState.current;
  const [value, setValue] = useState('');
  useEffect(() => { if (d) setValue(d.input ?? ''); }, [d]);
  if (!d) return null;
  const done = (v: string | null) => {
    dialogState.current = null;
    dialogState.changed();
    d.resolve(v);
    setTimeout(() => returnFocusToApp(), 0);
  };
  return createPortal(
    <div className="dialog-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) done(null); }}>
      <form className="dialog panel" onSubmit={(e) => { e.preventDefault(); done(d.input !== undefined ? value : ''); }}
        onKeyDown={(e) => { if (e.key === 'Escape') done(null); }}>
        <h3>{d.title}</h3>
        {d.message && <p>{d.message}</p>}
        {d.input !== undefined && <input autoFocus value={value} onChange={(e) => setValue(e.target.value)} spellCheck={false} />}
        {d.choices ? (
          <div className="dialog-buttons wrap">
            <button type="button" onClick={() => done(null)}>Cancel</button>
            {d.choices.map((c) => (
              <button key={c.value} type="button" className={c.danger ? 'danger' : c.primary ? 'primary' : ''} autoFocus={c.primary}
                onClick={() => done(c.value)}>{c.label}</button>
            ))}
          </div>
        ) : (
          <div className="dialog-buttons">
            <button type="button" onClick={() => done(null)}>Cancel</button>
            <button type="submit" className={d.danger ? 'danger' : 'primary'} autoFocus={d.input === undefined}>{d.ok}</button>
          </div>
        )}
      </form>
    </div>,
    document.body,
  );
}

// ------------------------------------------------------------ toasts

export function Toasts() {
  useEmitter(toasts);
  return (
    <div className="toasts">
      {toasts.items.map((t) => <div key={t.id} className="toast panel">{t.text}</div>)}
    </div>
  );
}

// ------------------------------------------------------------ app notifications

/** Notifications from the active session's apps (top right). */
export function Notifications() {
  useEmitter(manager);
  const s = manager.active;
  useEmitter(s);
  if (!s || !s.notifications.length) return null;
  return createPortal(
    <div className="notifications">
      {s.notifications.map((n) => {
        const def = n.actions.find((a) => a.key === 'default');
        const buttons = n.actions.filter((a) => a.key !== 'default' && a.label);
        return (
          <div key={n.id} className={`notification panel${n.urgency >= 2 ? ' critical' : ''}${def ? ' clickable' : ''}`}
            onClick={(e) => {
              if ((e.target as Element).closest('button')) return;
              if (def) s.notificationAction(n, def.key);
            }}>
            {n.image ? <img className="notification-icon" src={n.image} alt="" /> : <AppIcon name={n.app.toLowerCase()} label={n.app} size={32} />}
            <div className="notification-text">
              <div className="notification-head"><b>{n.summary}</b><small>{n.app}</small></div>
              {n.body && <div className="notification-body">{n.body}</div>}
              {buttons.length > 0 && <div className="notification-actions">
                {buttons.map((a) => <button key={a.key} onClick={() => s.notificationAction(n, a.key)}>{a.label}</button>)}
              </div>}
            </div>
            <button className="notification-close" title="Dismiss" onClick={() => s.closeNotification(n.id, 2)}>×</button>
          </div>
        );
      })}
    </div>,
    document.body,
  );
}
