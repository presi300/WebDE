// The tray: apps' status icons, and the session's running apps (including
// those without windows).

import { useEffect } from 'react';
import { AppWindow, CircleStop as CircleStopIcon, MoreHorizontal, TriangleAlert as TriangleAlertIcon, X as XIcon } from 'lucide-react';
import { type RunningApp, type Session, type TrayItem, type TrayMenuItem } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, cls, Icon, IconButton, Popover, usePopover } from '../../kit';
import { AppIcon, confirmDialog, openMenu, type MenuItem } from '../ui';
import type { ModuleProps } from './modules';

export function TrayModule({ s, vertical }: ModuleProps) {
  return <TrayWidget s={s} vertical={vertical} />;
}

export function TrayWidget({ s, vertical }: { s: Session | null; vertical: boolean }) {
  useEmitter(s);
  if (!s) return null;
  // Passive items are idle by their own account; they stay out of the bar.
  const items = s.tray.filter((i) => i.status !== 'Passive');
  return (
    <div className={cls('tray', vertical && 'vertical')}>
      {items.map((i) => <TrayIcon key={i.id} s={s} item={i} />)}
      <RunningAppsButton s={s} />
    </div>
  );
}

function trayMenuItems(s: Session, id: string, items: TrayMenuItem[]): MenuItem[] {
  return items.map((m) => m.separator ? { separator: true } : {
    label: m.label,
    disabled: !m.enabled,
    checked: m.toggle ? m.checked : undefined,
    submenu: m.children.length ? trayMenuItems(s, id, m.children) : undefined,
    action: () => s.trayMenuEvent(id, m.id),
  });
}

function TrayIcon({ s, item }: { s: Session; item: TrayItem }) {
  const showMenu = async (x: number, y: number) => {
    const items = await s.trayMenu(item.id);
    if (!items.length) { s.trayActivate(item.id, 'context', x, y); return; }
    openMenu({ clientX: x, clientY: y, preventDefault() {}, stopPropagation() {} }, trayMenuItems(s, item.id, items));
  };
  return (
    <button className={cls('bar-btn', 'icon', 'tray-item', item.status === 'NeedsAttention' && 'attention')}
      title={item.tooltip || item.title}
      onClick={(e) => {
        if (item.item_is_menu && item.menu) showMenu(e.clientX, e.clientY);
        else s.trayActivate(item.id, 'primary', e.screenX, e.screenY);
      }}
      onAuxClick={(e) => { if (e.button === 1) s.trayActivate(item.id, 'secondary', e.screenX, e.screenY); }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (item.menu) showMenu(e.clientX, e.clientY);
        else s.trayActivate(item.id, 'context', e.screenX, e.screenY);
      }}
      onWheel={(e) => {
        const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY);
        const d = horizontal ? e.deltaX : e.deltaY;
        if (d) s.trayScroll(item.id, -Math.sign(d) * 120, horizontal);
      }}>
      {item.icon ? <img src={item.icon} width={18} height={18} alt="" draggable={false} /> : <AppIcon name={item.app || undefined} label={item.title} size={18} />}
    </button>
  );
}

function RunningAppsButton({ s }: { s: Session }) {
  const [anchor, toggle, close] = usePopover();
  return (
    <>
      <button className={cls('bar-btn', 'icon', anchor && 'open')} data-popover-anchor onClick={toggle} title="Running apps">
        <Icon icon={AppWindow} />
      </button>
      {anchor && <Popover anchor={anchor} onClose={close} className="apps-panel" label="Running apps"><RunningApps s={s} close={close} /></Popover>}
    </>
  );
}

function mem(kb: number) {
  return kb >= 1024 * 1024 ? `${(kb / 1024 / 1024).toFixed(1)} GiB` : `${Math.round(kb / 1024)} MiB`;
}

/** The session's apps, including those without windows. */
export function RunningApps({ s, close }: { s: Session; close?: () => void }) {
  useEmitter(s);
  useEffect(() => s.watchApps(), [s]);
  const apps = s.apps;
  if (!apps) return <div className="k-weak pad">Looking…</div>;
  const background = apps.filter((a) => !a.windows.length);
  const windowed = apps.filter((a) => a.windows.length);
  const row = (a: RunningApp) => {
    const menu: MenuItem[] = [
      ...(a.windows.length ? [
        { label: 'Show', icon: AppWindow, action: () => { const w = s.wins.get(a.windows[0].id); if (w) { s.minimize(w, false); s.focus(w.id); close?.(); } } },
        { label: a.windows.length > 1 ? 'Close windows' : 'Close window', icon: XIcon, action: () => a.windows.forEach((x) => { const w = s.wins.get(x.id); if (w) s.close(w); }) },
        { separator: true },
      ] : []),
      { label: 'End', icon: CircleStopIcon, action: () => s.endApp(a.pid) },
      { label: 'Force quit…', icon: TriangleAlertIcon, danger: true, action: async () => {
        if (await confirmDialog(`Force quit ${a.name}?`, 'Unsaved work in it will be lost.', 'Force quit', true)) s.endApp(a.pid, true);
      } },
    ];
    return (
      <div key={a.pid} className="app-row" onContextMenu={(e) => openMenu(e, menu)}>
        <AppIcon name={a.icon} label={a.name} size={24} />
        <span className="app-text">
          <b>{a.name}</b>
          <small>
            {a.windows.length ? `${a.windows.length} window${a.windows.length > 1 ? 's' : ''} · ` : ''}
            {a.processes} process{a.processes > 1 ? 'es' : ''} · {mem(a.memory_kb)}
          </small>
        </span>
        <Button size="sm" title={`End ${a.name}`} onClick={() => s.endApp(a.pid)}>End</Button>
        <IconButton size="sm" icon={MoreHorizontal} label="More" onClick={(e) => openMenu(e, menu)} />
      </div>
    );
  };
  return (
    <div className="running-apps">
      <h4>Running in the background</h4>
      {background.length ? background.map(row) : <div className="k-weak pad">Nothing</div>}
      <h4>With windows</h4>
      {windowed.length ? windowed.map(row) : <div className="k-weak pad">No windows open</div>}
      {!s.trayAvailable && <div className="k-weak pad small">No tray: this session has no private D-Bus bus (session.dbus is off), so tray icons go to this computer's desktop.</div>}
    </div>
  );
}
