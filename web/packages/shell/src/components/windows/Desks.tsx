// Virtual desktops in the shell: the bar's pager, and the window menu's
// "Move to desktop". (The overview shows them too, with its own strip.)

import { Monitor as MonitorIcon, MoveRight, Plus, Trash2 } from 'lucide-react';
import { type Session, type Win } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { cls } from '@webde/kit';
import type { ModuleProps } from '../bar/modules';
import { overview } from '../overview/state';
import { openMenu, type MenuItem } from '../ui';

export const deskName = (i: number) => `Desktop ${i + 1}`;

/** The window menu's "Move to desktop" (a submenu). */
export function deskMenu(s: Session, w: Win): MenuItem {
  const n = s.desks.count;
  return {
    label: 'Move to desktop', icon: MoveRight, submenu: [
      ...Array.from({ length: n }, (_, i): MenuItem => ({ label: deskName(i), checked: w.desk === i, action: () => s.moveToDesk(w, i) })),
      { label: 'On every desktop', checked: w.desk === -1, action: () => s.moveToDesk(w, w.desk === -1 ? s.desks.current : -1) },
      { separator: true },
      { label: 'A new desktop', icon: Plus, action: () => s.moveToDesk(w, n, true) },
    ],
  };
}

/** Menu for a desktop (the pager's, the overview's). */
export function deskActions(s: Session, i: number): MenuItem[] {
  return [
    { label: `Show ${deskName(i)}`, icon: MonitorIcon, disabled: i === s.desks.current, action: () => s.switchDesk(i) },
    { label: 'Add a desktop', icon: Plus, action: () => s.addDesk() },
    { separator: true },
    { label: `Remove ${deskName(i)}`, icon: Trash2, danger: true, disabled: s.desks.count <= 1, description: 'Its windows move to the previous desktop', action: () => s.removeDesk(i) },
  ];
}

/** Bar widget: a button per desktop (hidden while there's just one).
 * Scroll on it to move along. */
export function DesksModule({ s, vertical }: ModuleProps) {
  useEmitter(s);
  if (!s || s.mobile || s.desks.count <= 1) return null;
  const { count, current } = s.desks;
  return (
    <div className={cls('desks', vertical && 'vertical')} role="group" aria-label="Desktops"
      onWheel={(e) => s.switchDesk(current + (e.deltaY > 0 || e.deltaX > 0 ? 1 : -1))}>
      {Array.from({ length: count }, (_, i) => {
        const n = s.appWindows.filter((w) => w.desk === i).length;
        return (
          <button key={i} type="button" className={cls('bar-btn', 'desk-btn', i === current && 'active')} aria-pressed={i === current}
            title={`${deskName(i)}${n ? `, ${n} window${n > 1 ? 's' : ''}` : ''}`}
            onClick={() => (i === current ? overview.toggle() : s.switchDesk(i))}
            onContextMenu={(e) => openMenu(e, deskActions(s, i))}>
            {i + 1}
          </button>
        );
      })}
    </div>
  );
}
