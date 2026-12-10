// Pieces of a shell: things that stand for a window or an app.

import type { HTMLAttributes, MouseEvent, MouseEventHandler, ReactNode } from 'react';
import { Copy, Minus, Square, X } from 'lucide-react';
import { cls, Icon, IconButton } from './Button';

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
export function TitleBar({ title, icon, focused, buttons, maximized, align = 'start', onMinimize, onMaximize, onClose, className, ...rest }: {
  title: string;
  icon?: ReactNode;
  focused: boolean;
  buttons: WindowButtons;
  maximized?: boolean;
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
  const min = button('min', 'Minimize', <Icon icon={Minus} size={14} />, onMinimize);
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
 * say so. The close button shows on hover or when active. */
export function WindowCard({ title, icon, still, active, minimized, option, onOpen, onClose, onContextMenu, className }: {
  title: string;
  icon?: ReactNode;
  still: ReactNode;
  active?: boolean;
  minimized?: boolean;
  option?: boolean;
  onOpen: () => void;
  onClose?: () => void;
  onContextMenu?: MouseEventHandler;
  className?: string;
}) {
  const name = title || 'Window';
  return (
    <div className={cls('k-wcard', active && 'k-active', minimized && 'k-minimized', className)}>
      <button type="button" className="k-wcard-main" title={name} onClick={onOpen} onContextMenu={onContextMenu}
        {...(option ? { role: 'option', 'aria-selected': !!active } : { 'data-menu-item': '' })}>
        <span className="k-wcard-head">
          {icon}
          <span className="k-wcard-title">{name}</span>
        </span>
        <span className="k-wcard-still">
          {still}
          {minimized && <span className="k-wcard-tag"><Icon icon={Minus} size={12} />Minimized</span>}
        </span>
      </button>
      {onClose && <IconButton className="k-wcard-close" icon={X} size="sm" label={`Close “${name}”`} onClick={onClose} />}
    </div>
  );
}
