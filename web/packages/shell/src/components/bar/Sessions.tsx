// Sessions: the bar button and the list of sessions (also in Settings and
// the mobile shell).

import { useEffect } from 'react';
import {
  Layers, LogOut as LogOutIcon, MoreHorizontal, Pencil as PencilIcon, Plus, Power as PowerIcon, RotateCcw as RotateCcwIcon, Smartphone,
  Trash2 as Trash2Icon,
} from 'lucide-react';
import { describeBuild, manager } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, cls, EmptyState, Icon, IconButton, Popover, usePopover } from '../../kit';
import { ask, confirmDialog, openMenu, type MenuItem } from '../ui';
import type { ModuleProps } from './modules';

export function SessionsModule({ s, vertical }: ModuleProps) {
  const [anchor, toggle, close] = usePopover();
  useEffect(() => { if (anchor) manager.refresh(); }, [anchor]);
  return (
    <>
      <button className={cls('bar-btn', 'sessions-btn', vertical && 'icon', anchor && 'open')} onClick={toggle} title="Sessions">
        <Icon icon={Layers} />
        {!vertical && <span>{s ? s.name : 'No session'}</span>}
      </button>
      {anchor && <Popover anchor={anchor} onClose={close} className="sessions-menu" label="Sessions"><SessionList close={close} /></Popover>}
    </>
  );
}

const Phone = () => <span className="phone-badge" title="Mobile session"><Icon icon={Smartphone} size="sm" /></span>;

/** All sessions, with what can be done with each. */
export function SessionList({ close, big }: { close?: () => void; big?: boolean }) {
  useEmitter(manager);
  return (
    <div className={cls('session-list', big && 'big')}>
      {manager.list.map((info) => {
        const where = manager.whereIs(info.id);
        const isActive = manager.activeId === info.id && where === 'here';
        const menu: MenuItem[] = [
          { label: 'Rename…', icon: PencilIcon, action: async () => {
            const name = await ask('Rename session', info.name, 'Rename');
            if (name) manager.rename(info.id, name);
          } },
          ...(where === 'here' ? [{ label: 'Close in this tab (keeps running)', icon: LogOutIcon, action: () => manager.detach(info.id) }] : []),
          { separator: true },
          { label: 'End session…', icon: PowerIcon, danger: true, action: async () => {
            if (await confirmDialog(`End “${info.name}”?`, 'Its apps will be closed, in every tab.', 'End session', true)) manager.end(info.id);
          } },
        ];
        return (
          <div key={info.id} className={cls('session-row', isActive && 'active')} onContextMenu={(e) => openMenu(e, menu)}>
            <button className="session-main" data-menu-item onClick={() => {
              if (where === 'here') manager.activate(info.id);
              else manager.attach(info.id);
              close?.();
            }}>
              <span className={`dot ${where}`} />
              <span className="session-text">
                <b>{info.mobile && <Phone />}{info.name}</b>
                <small>
                  {isActive ? 'shown here' : where === 'here' ? 'in this tab' : where === 'elsewhere' ? 'open in another tab. Click to move it here.' : 'running in the background'}
                  {info.wayland_display ? ` · ${info.wayland_display}` : ''}
                </small>
                {info.responding === false && <small className="not-responding" title="Its windows don't update and it doesn't take input. Wait a little, or end it from its menu.">not responding</small>}
                {manager.outdated(info.id) && <small className="outdated" title={`Runs ${describeBuild(info.build!)}. WebDE is now ${describeBuild(manager.build)}. End it and start a new session to get the update.`}>older WebDE version</small>}
              </span>
            </button>
            <IconButton size="sm" icon={MoreHorizontal} label="More" onClick={(e) => openMenu(e, menu)} />
          </div>
        );
      })}
      {!manager.list.length && <EmptyState icon={Layers} title="No sessions are running">Start one below{manager.restorable.length ? ', or restore a stopped one' : ''}.</EmptyState>}
      {manager.restorable.map((r) => {
        const menu: MenuItem[] = [
          { label: 'Restore', icon: RotateCcwIcon, action: () => { manager.restore(r.id); close?.(); } },
          { separator: true },
          { label: 'Forget', icon: Trash2Icon, danger: true, action: () => manager.forget(r.id) },
        ];
        const apps = r.apps.length > 3 ? `${r.apps.slice(0, 3).join(', ')} and ${r.apps.length - 3} more` : r.apps.join(', ');
        return (
          <div key={r.id} className="session-row stopped" onContextMenu={(e) => openMenu(e, menu)}>
            <button className="session-main" data-menu-item title="Start it again, with its apps and windows" onClick={() => { manager.restore(r.id); close?.(); }}>
              <span className="dot stopped" />
              <span className="session-text">
                <b>{r.mobile && <Phone />}{r.name}</b>
                <small>stopped {new Date(r.saved * 1000).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })}. Click to restore.</small>
                {apps && <small>{apps}</small>}
              </span>
            </button>
            <IconButton size="sm" icon={MoreHorizontal} label="More" onClick={(e) => openMenu(e, menu)} />
          </div>
        );
      })}
      <div className="session-actions">
        <Button size="sm" icon={Smartphone} title="A session that works like a phone: apps fill the screen, with Back, Home and app switcher buttons"
          onClick={() => { manager.create(undefined, true); close?.(); }}>Mobile session</Button>
        <Button size="sm" variant="primary" icon={Plus} onClick={() => { manager.create(); close?.(); }}>New session</Button>
      </div>
    </div>
  );
}

