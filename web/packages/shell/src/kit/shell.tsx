// Pieces of a shell: things that stand for a window or an app.

import type { MouseEventHandler, ReactNode } from 'react';
import { Minus, X } from 'lucide-react';
import { cls, Icon, IconButton } from './Button';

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
