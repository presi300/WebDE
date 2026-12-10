// Small shared pieces: app icons, and the hosts for right-click menus,
// dialogs, toasts and apps' notifications (all built from the kit).

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { iconUrl, manager, Emitter, returnFocusToApp, toasts, type Choice } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, ContextMenu, Dialog, IconButton, TextField, Toast, type MenuItem } from '../kit';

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

// (Popovers: Popover and usePopover in the kit.)

// ------------------------------------------------------------ right-click menus

export type { MenuItem };

const menuState = new (class extends Emitter {
  menu: { x: number; y: number; items: MenuItem[]; n: number } | null = null;
  n = 0;
})();

/** Opens a menu where the pointer is (a right click, or a point given). */
export function openMenu(e: { clientX: number; clientY: number; preventDefault(): void; stopPropagation(): void }, items: MenuItem[]) {
  e.preventDefault();
  e.stopPropagation();
  menuState.menu = { x: e.clientX, y: e.clientY, items, n: ++menuState.n };
  menuState.changed();
}

const closeMenu = () => {
  if (!menuState.menu) return;
  menuState.menu = null;
  menuState.changed();
};

export function ContextMenuHost() {
  useEmitter(menuState);
  const m = menuState.menu;
  // A new menu (another right click) is a new element: it takes the focus.
  return m && <ContextMenu key={m.n} x={m.x} y={m.y} items={m.items} onClose={closeMenu} />;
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
  /** Counts requests (each is a new dialog). */
  n = 0;
  show(d: DialogReq) {
    this.current = d;
    this.n++;
    this.changed();
  }
})();

/** Ask for a line of text. Resolves to null when cancelled. */
export function ask(title: string, initial = '', ok = 'OK'): Promise<string | null> {
  return new Promise((resolve) => {
    dialogState.show({ title, input: initial, ok, resolve });
  });
}

export function confirmDialog(title: string, message: string, ok = 'OK', danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    dialogState.show({ title, message, ok, danger, resolve: (v) => resolve(v !== null) });
  });
}

/** Ask to pick one of several actions. Resolves to its value, or null. */
export function choose(title: string, message: string, choices: Choice[]): Promise<string | null> {
  return new Promise((resolve) => {
    dialogState.show({ title, message, ok: '', choices, resolve });
  });
}

export function DialogHost() {
  useEmitter(dialogState);
  const d = dialogState.current;
  return d && <AskDialog key={dialogState.n} d={d} />;
}

function AskDialog({ d }: { d: DialogReq }) {
  const [value, setValue] = useState(d.input ?? '');
  const done = (v: string | null) => {
    dialogState.current = null;
    dialogState.changed();
    d.resolve(v);
  };
  const submit = () => done(d.input !== undefined ? value : '');
  const actions = d.choices ? (
    <>
      <Button onClick={() => done(null)}>Cancel</Button>
      {d.choices.map((c) => (
        <Button key={c.value} variant={c.danger ? 'danger' : c.primary ? 'primary' : 'secondary'} data-autofocus={c.primary || undefined}
          onClick={() => done(c.value)}>{c.label}</Button>
      ))}
    </>
  ) : (
    <>
      <Button onClick={() => done(null)}>Cancel</Button>
      <Button variant={d.danger ? 'danger' : 'primary'} data-autofocus={d.input === undefined || undefined} onClick={submit}>{d.ok}</Button>
    </>
  );
  return (
    <Dialog title={d.title} size={d.choices && d.choices.length > 2 ? 'md' : 'sm'} onClose={() => done(null)} actions={actions} className="ask-dialog">
      {d.message && <p className="k-weak">{d.message}</p>}
      {d.input !== undefined && (
        <form onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <TextField value={value} onChange={setValue} aria-label={d.title} data-autofocus spellCheck={false} />
        </form>
      )}
    </Dialog>
  );
}

// ------------------------------------------------------------ toasts

export function Toasts() {
  useEmitter(toasts);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.items.map((t) => <Toast key={t.id} tone={t.tone} onClose={() => toasts.dismiss(t.id)}>{t.text}</Toast>)}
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
    <div className="notifications" aria-live="polite">
      {s.notifications.map((n) => {
        const def = n.actions.find((a) => a.key === 'default');
        const buttons = n.actions.filter((a) => a.key !== 'default' && a.label);
        return (
          <div key={n.id} role="status" className={`notification${n.urgency >= 2 ? ' critical' : ''}${def ? ' clickable' : ''}`}
            onClick={(e) => {
              if ((e.target as Element).closest('button')) return;
              if (def) { s.notificationAction(n, def.key); returnFocusToApp(); }
            }}>
            {n.image ? <img className="notification-icon" src={n.image} alt="" /> : <AppIcon name={n.app.toLowerCase()} label={n.app} size={32} />}
            <div className="notification-text">
              <div className="notification-head"><small>{n.app}</small></div>
              <b className="notification-summary">{n.summary}</b>
              {n.body && <div className="notification-body">{n.body}</div>}
              {buttons.length > 0 && <div className="notification-actions">
                {buttons.map((a) => <Button key={a.key} size="sm" onClick={() => s.notificationAction(n, a.key)}>{a.label}</Button>)}
              </div>}
            </div>
            <IconButton className="notification-close" icon={X} size="sm" label="Dismiss" onClick={() => s.closeNotification(n.id, 2)} />
          </div>
        );
      })}
    </div>,
    document.body,
  );
}
