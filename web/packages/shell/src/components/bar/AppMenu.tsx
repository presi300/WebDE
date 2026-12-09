// The app menu: installed apps, search, and running a command.

import { useEffect, useMemo, useState } from 'react';
import { Activity, Layers, LayoutGrid, LogOut, Play, Settings as SettingsIcon, Terminal } from 'lucide-react';
import { type App, manager, type Session, launch as launchApp } from '@webde/client';
import { Button, cls, Icon, Popover, SearchField, usePopover } from '../../kit';
import { logOut } from '../../shell/logout';
import { AppIcon, openMenu, type MenuItem } from '../ui';
import { openMonitor, openSettings } from '../WebApps';
import { addToDesktop, Elsewhere, launcherOf, loadApps, pin } from './apps';
import type { ModuleProps } from './modules';

export function MenuModule({ s, vertical, props }: ModuleProps) {
  const [anchor, toggle, close] = usePopover();
  const label = !!props.label && !vertical;
  return (
    <>
      <button className={cls('bar-btn', 'menu-btn', !label && 'icon', anchor && 'open')} data-popover-anchor onClick={toggle} title="Apps">
        <Icon icon={LayoutGrid} />
        {label && <span>Apps</span>}
      </button>
      {anchor && <Popover anchor={anchor} onClose={close} className="app-menu" label="Apps"><AppMenu s={s} close={close} /></Popover>}
    </>
  );
}

function AppMenu({ s, close }: { s: Session | null; close: () => void }) {
  const [apps, setApps] = useState<App[] | null>(null);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  useEffect(() => { loadApps().then(setApps); }, []);
  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!apps) return [];
    if (!t) return apps;
    return apps
      .map((a) => {
        const n = a.name.toLowerCase();
        const score = n.startsWith(t) ? 0 : n.includes(t) ? 1 : a.exec.toLowerCase().includes(t) ? 2
          : (a.comment + ' ' + a.categories.join(' ')).toLowerCase().includes(t) ? 3 : -1;
        return { a, score };
      })
      .filter((x) => x.score >= 0)
      .sort((x, y) => x.score - y.score)
      .map((x) => x.a);
  }, [apps, q]);
  useEffect(() => setSel(0), [q]);

  const launch = (cmd: string, name?: string, icon?: string) => { launchApp(s, cmd, name, icon); close(); };
  const open = (a: App) => { const l = launcherOf(a); launch(l.cmd, a.name, l.icon); };
  const command = q.trim();
  const run = () => {
    const a = list[sel];
    if (a) open(a);
    else if (command) launch(command);
  };
  const itemMenu = (a: App): MenuItem[] => [
    { label: 'Open', icon: '▶', action: () => open(a) },
    { label: 'Pin to bar', icon: '📌', action: () => pin(launcherOf(a)) },
    { label: 'Add to desktop', icon: '🖥', action: () => addToDesktop(launcherOf(a)) },
  ];
  return (
    <div className="app-menu-inner">
      <SearchField className="app-menu-search" data-autofocus placeholder="Search apps or type a command" value={q} onChange={setQ}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); run(); }
          else if (e.key === 'ArrowDown') { e.preventDefault(); setSel((i) => Math.min(i + 1, list.length - 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((i) => Math.max(i - 1, 0)); }
        }} />
      <div className="app-list">
        {!apps && <div className="k-weak pad">Loading apps…</div>}
        {apps && !list.length && command && (
          <button className="app-item selected" data-menu-item onClick={() => launch(command)}>
            <span className="app-run-icon"><Icon icon={Terminal} size="lg" /></span>
            <span className="app-text"><b>Run “{command}”</b><small>as a shell command</small></span>
          </button>
        )}
        {list.slice(0, 200).map((a, i) => (
          <button key={a.id} className={cls('app-item', i === sel && 'selected')} data-menu-item title={a.comment || a.exec}
            onMouseEnter={() => setSel(i)} onClick={() => open(a)} onContextMenu={(e) => openMenu(e, itemMenu(a))}>
            <AppIcon name={a.icon || a.id} label={a.name} size={28} />
            <span className="app-text"><b>{a.name}</b><small>{a.comment || a.exec}</small></span>
            <Elsewhere cmd={launcherOf(a).cmd} icon={a.icon || a.id} />
          </button>
        ))}
      </div>
      <div className="app-menu-footer">
        {command && list.length > 0 && <Button size="sm" icon={Play} onClick={() => launch(command)}>Run “{command}”</Button>}
        <span className="spacer" />
        <Button size="sm" variant="plain" icon={Activity} onClick={() => { close(); openMonitor(); }}>System monitor</Button>
        <Button size="sm" variant="plain" icon={Layers} onClick={() => { close(); openSettings('sessions'); }}>Sessions</Button>
        <Button size="sm" variant="plain" icon={SettingsIcon} onClick={() => { close(); openSettings(); }}>Settings</Button>
        {manager.canLogout && <Button size="sm" variant="plain" icon={LogOut} onClick={() => { close(); logOut(); }}>Log out</Button>}
      </div>
    </div>
  );
}
