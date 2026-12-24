// Pieces of a shell: things that stand for a window or an app, tiles,
// notifications, the bar of pending changes, and the card in the middle of
// the screen.

import type { HTMLAttributes, MouseEvent, MouseEventHandler, ReactNode } from 'react';
import { Copy, Minus, Square, SquareArrowOutUpRight, X } from 'lucide-react';
import { Button, cls, Icon, IconButton, type LucideIcon } from './Button';

/** How a title bar's buttons look and which end they're at. */
export interface WindowButtons {
  /** 'icons': plain symbols; 'circles': coloured circles, their symbols
   * showing while the pointer is over them. */
  style: 'icons' | 'circles';
  placement: 'left' | 'right';
}

/** A window's title bar: the title, the app's icon at one end and
 * minimize, maximize and close at the other (on the left: close,
 * maximize, minimize; on the right: minimize, maximize, close). Pressing
 * a button doesn't take the keyboard from the app. The rest of the props
 * go to the bar (dragging, double clicks, its menu). */
export function TitleBar({ title, icon, focused, buttons, maximized, canMinimize = true, align = 'start', onMinimize, onMaximize, onClose, className, ...rest }: {
  title: string;
  icon?: ReactNode;
  focused: boolean;
  buttons: WindowButtons;
  maximized?: boolean;
  /** Whether there's a minimize button: not where a window has nowhere to
   * go. */
  canMinimize?: boolean;
  /** The title at the start, or centred. With the buttons on the left
   * it's always centred. */
  align?: 'start' | 'center';
  onMinimize?: () => void;
  onMaximize?: () => void;
  onClose?: () => void;
} & HTMLAttributes<HTMLDivElement>) {
  const keep = (e: MouseEvent) => e.preventDefault();
  const button = (kind: string, label: string, glyph: ReactNode, onClick?: () => void) => (
    <button key={kind} type="button" className={cls('k-wbtn', `k-${kind}`)} title={label} aria-label={label} onMouseDown={keep} onClick={onClick}>{glyph}</button>
  );
  const min = canMinimize && button('min', 'Minimize', <Icon icon={Minus} size={14} />, onMinimize);
  const max = button('max', maximized ? 'Restore' : 'Maximize', <Icon icon={maximized ? Copy : Square} size={12} />, onMaximize);
  const close = button('close', 'Close', <Icon icon={X} size={14} />, onClose);
  const left = buttons.placement === 'left';
  const group = <div className={cls('k-wbtns', buttons.style === 'circles' && 'k-circles')}>{left ? [close, max, min] : [min, max, close]}</div>;
  const mark = <span className="k-wicon">{icon}</span>;
  return (
    <div className={cls('k-titlebar', left ? 'k-left' : 'k-right', focused && 'k-focused', maximized && 'k-maximized', (align === 'center' || left) && 'k-center', className)} {...rest}>
      {left ? group : mark}
      <span className="k-titlebar-title">{title}</span>
      {left ? mark : group}
    </div>
  );
}

/** A window: its icon and title over a still of it. `active`: the window
 * in front (task previews) or the one picked (the window switcher, where
 * `option` makes it a listbox's option). Minimized windows are dimmed and
 * say so, as do windows in a browser tab of their own (`ownTab`). The close button shows on hover or when active. */
export function WindowCard({ title, icon, still, active, minimized, ownTab, option, onOpen, onClose, onContextMenu, className }: {
  title: string;
  icon?: ReactNode;
  still: ReactNode;
  active?: boolean;
  minimized?: boolean;
  ownTab?: boolean;
  option?: boolean;
  onOpen: () => void;
  onClose?: () => void;
  onContextMenu?: MouseEventHandler;
  className?: string;
}) {
  const name = title || 'Window';
  return (
    <div className={cls('k-wcard', active && 'k-active', (minimized || ownTab) && 'k-minimized', className)}>
      <button type="button" className="k-wcard-main" title={name} onClick={onOpen} onContextMenu={onContextMenu}
        {...(option ? { role: 'option', 'aria-selected': !!active } : { 'data-menu-item': '' })}>
        <span className="k-wcard-head">
          {icon}
          <span className="k-wcard-title">{name}</span>
        </span>
        <span className="k-wcard-still">
          {still}
          {ownTab ? <span className="k-wcard-tag"><Icon icon={SquareArrowOutUpRight} size={12} />Open in its own tab</span>
            : minimized && <span className="k-wcard-tag"><Icon icon={Minus} size={12} />Minimized</span>}
        </span>
      </button>
      {onClose && <IconButton className="k-wcard-close" icon={X} size="sm" label={`Close “${name}”`} onClick={onClose} />}
    </div>
  );
}

/** An app or a place: its icon over its name (two lines, then "…").
 * `running` draws a mark per window, as the bar does. */
export function Tile({ media, label, size = 'md', running = 0, selected, onOpen, openOn = 'click', badge, className, ...rest }: {
  media: ReactNode;
  label: string;
  size?: 'sm' | 'md' | 'lg';
  running?: number;
  selected?: boolean;
  onOpen: () => void;
  /** 'double': a double click opens it (desktop icons); Enter always does. */
  openOn?: 'click' | 'double';
  /** Over the icon's corner (open in another session). */
  badge?: ReactNode;
} & Omit<HTMLAttributes<HTMLButtonElement>, 'onClick'>) {
  return (
    <button type="button" className={cls('k-tile', `k-${size}`, selected && 'k-on', className)}
      onClick={openOn === 'click' ? onOpen : undefined} onDoubleClick={openOn === 'double' ? onOpen : undefined}
      onKeyDown={openOn === 'double' ? (e) => { if (e.key === 'Enter') { e.preventDefault(); onOpen(); } } : undefined}
      {...rest}>
      <span className="k-tile-media">{media}{badge}</span>
      <span className="k-tile-label">{label}</span>
      <span className="k-tile-marks" aria-label={running ? (running === 1 ? '1 window' : `${running} windows`) : undefined}>
        {Array.from({ length: Math.min(running, 4) }, (_, i) => <span key={i} className="k-tile-mark" />)}
      </span>
    </button>
  );
}

/** A big button with its state in words under its name: a setting that's
 * on or off (`on`), or, without `on`, an action. */
export function ToggleTile({ icon, label, state, on, onChange, disabled, className }: {
  icon: LucideIcon;
  label: string;
  /** "On", "Off", "Not available"… Always words, never colour alone. */
  state?: string;
  on?: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button type="button" className={cls('k-toggle-tile', on && 'k-on', className)} aria-pressed={on === undefined ? undefined : on} disabled={disabled}
      onPointerDown={(e) => e.preventDefault()} onClick={() => onChange(!on)}>
      <Icon icon={icon} size={20} />
      <span className="k-toggle-tile-text">
        <span className="k-toggle-tile-label">{label}</span>
        {state && <span className="k-toggle-tile-state">{state}</span>}
      </span>
    </button>
  );
}

/** An app's notification: its icon, app, title and words, its actions (the
 * first a button, the rest plain), and a close button. `onOpen`: a click on
 * the card (the app's default action). */
export function NotificationCard({ app, icon, title, body, time, actions = [], onAction, onClose, onOpen, urgent }: {
  app: string;
  icon?: ReactNode;
  title: string;
  body?: string;
  time?: string;
  actions?: readonly { id: string; label: string }[];
  onAction?: (id: string) => void;
  onClose: () => void;
  onOpen?: () => void;
  urgent?: boolean;
}) {
  return (
    <div role="status" className={cls('k-notification', urgent && 'k-critical', onOpen && 'k-clickable')}
      onClick={(e) => { if (onOpen && !(e.target as Element).closest('button')) onOpen(); }}>
      {icon && <span className="k-notification-icon">{icon}</span>}
      <div className="k-notification-text">
        <div className="k-notification-head"><span>{app}</span>{time && <span>{time}</span>}</div>
        <b className="k-notification-title">{title}</b>
        {body && <div className="k-notification-body">{body}</div>}
        {actions.length > 0 && (
          <div className="k-notification-actions">
            {actions.map((a, i) => <Button key={a.id} size="sm" variant={i ? 'plain' : 'secondary'} onClick={() => onAction?.(a.id)}>{a.label}</Button>)}
          </div>
        )}
      </div>
      <IconButton className="k-notification-close" icon={X} size="sm" label="Dismiss" onClick={onClose} />
    </div>
  );
}

/** A bar along the bottom of a view while something is pending (unsaved
 * changes, a selection). The view gives it room, so it never covers the
 * last row. */
export function ActionBar({ message, actions, tone = 'accent', label, className }: {
  message: ReactNode;
  actions: ReactNode;
  tone?: 'accent' | 'warning';
  label?: string;
  className?: string;
}) {
  return (
    <div className={cls('k-action-bar', `k-${tone}`, className)} role="status" aria-label={label}>
      <span className="k-action-bar-text">{message}</span>
      <span className="k-action-bar-actions">{actions}</span>
    </div>
  );
}

/** A card in the middle of the screen, over a dimmed one: an icon, a title,
 * words, then actions (log in, unlock, a session that stopped…). */
export function MessageCard({ icon, tone = 'neutral', title, children, actions, soft, className }: {
  icon: LucideIcon;
  tone?: 'neutral' | 'accent' | 'critical';
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
  /** A lighter backdrop (nothing went wrong). */
  soft?: boolean;
  className?: string;
}) {
  return (
    <div className={cls('k-message-backdrop', soft && 'k-soft')}>
      <div className={cls('k-panel k-message', className)} role="alertdialog" aria-label={title}>
        <MessageIcon icon={icon} tone={tone} />
        <h2>{title}</h2>
        {children}
        {actions && <div className="k-message-actions">{actions}</div>}
      </div>
    </div>
  );
}

/** A message's round icon, for cards laid out otherwise. */
export function MessageIcon({ icon, tone = 'neutral' }: { icon: LucideIcon; tone?: 'neutral' | 'accent' | 'critical' }) {
  return <span className={cls('k-message-icon', tone !== 'neutral' && `k-${tone}`)}><Icon icon={icon} size={22} /></span>;
}
