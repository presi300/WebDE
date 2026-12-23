// The launcher (the bar's app menu): installed apps by category, the ones
// used most, search, running a command; all of it by keyboard too.

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  Activity, Bot, Camera, Clock, Layers, LayoutGrid, LogOut, Monitor as MonitorIcon, Pin as PinIcon, Play as PlayIcon, Settings as SettingsIcon,
  Terminal, type LucideIcon,
} from 'lucide-react';
import { type App, chat, manager, type Session, launch as launchApp } from '@webde/client';
import { anchorOf, Button, cls, Highlight, Icon, Popover, scrollToShow, SearchField, Tile, type Anchor } from '../../kit';
import { logOut } from '../../shell/logout';
import { AppIcon, openMenu, type MenuItem } from '../ui';
import { askAssistant, openChat, openMonitor, openSettings } from '../WebApps';
import { screenshot } from '../screenshot/state';
import { addToDesktop, appActions, Elsewhere, launcherOf, loadApps, pin } from './apps';
import { CATEGORIES, categoryOf, frequentApps, isSentence, onLauncherKey, recordLaunch, searchApps } from './launcher';
import type { ModuleProps } from './modules';

/** At most this many apps in the Frequent row. */
const FREQUENT_N = 6;
/** PageUp/PageDown move this many apps. */
const PAGE = 8;

export function MenuModule({ s, vertical, props }: ModuleProps) {
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const label = !!props.label && !vertical;
  // Super or Alt+F1 opens it (the first app menu on the bars).
  useEffect(() => onLauncherKey(() => setAnchor((a) => (a || !button.current ? null : anchorOf(button.current)))), []);
  return (
    <>
      <button ref={button} className={cls('bar-btn', 'menu-btn', !label && 'icon', anchor && 'open')}
        onClick={(e) => { const at = anchorOf(e.currentTarget); setAnchor((a) => (a ? null : at)); }} title="Apps (Super, Alt+F1)">
        <Icon icon={LayoutGrid} />
        {label && <span>Apps</span>}
      </button>
      {anchor && <Popover anchor={anchor} onClose={() => setAnchor(null)} className="app-menu" label="Apps"><Launcher s={s} close={() => setAnchor(null)} /></Popover>}
    </>
  );
}

/** WebDE's own windows, found by the search too. */
interface ShellEntry { name: string; about: string; words: string; icon: LucideIcon; open: () => void; when?: () => boolean }
const SHELL_ENTRIES: ShellEntry[] = [
  { name: 'Settings', about: 'WebDE: appearance, bars, sound, sessions, devices…', words: 'preferences options configure control panel webde',
    icon: SettingsIcon, open: () => openSettings() },
  { name: 'System monitor', about: 'WebDE: load, memory, sessions and their apps', words: 'task manager processes cpu memory usage webde',
    icon: Activity, open: () => openMonitor() },
  { name: 'Assistant', about: 'WebDE: ask an AI assistant to do something', words: 'chat ai talk bot webde',
    icon: Bot, open: () => openChat(), when: () => chat.on },
  { name: 'Screenshot', about: 'WebDE: capture an area, a window or the whole screen', words: 'screen capture picture image print grab snip',
    icon: Camera, open: () => screenshot.start() },
];
const shellMatches = (q: string) => {
  const ws = q.toLowerCase().split(/\s+/).filter(Boolean);
  return SHELL_ENTRIES.filter((e) => e.when?.() !== false && ws.every((w) => `${e.name} ${e.words}`.toLowerCase().split(/\s+/).some((p) => p.startsWith(w))));
};

type Entry = { app: App } | { run: string } | { ask: string } | { shell: ShellEntry };

function Launcher({ s, close }: { s: Session | null; close: () => void }) {
  const [apps, setApps] = useState<App[] | null>(null);
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('all');
  const [sel, setSel] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const navRef = useRef<HTMLDivElement>(null);
  useEffect(() => { loadApps().then(setApps); }, []);
  const asks = chat.on;

  const command = q.trim();
  const byCat = useMemo(() => {
    const m = new Map<string, App[]>();
    for (const a of apps || []) {
      const c = categoryOf(a);
      m.set(c, [...(m.get(c) || []), a]);
    }
    return m;
  }, [apps]);
  const cats = CATEGORIES.filter((c) => byCat.has(c.id));
  const frequent = useMemo(() => (apps && !command && cat === 'all' ? frequentApps(apps, FREQUENT_N) : []), [apps, command, cat]);
  const list: Entry[] = useMemo(() => {
    if (!apps) return [];
    if (command) {
      const found = searchApps(apps, command).slice(0, 100).map((app) => ({ app }));
      return [...shellMatches(command).map((shell) => ({ shell })), ...found, ...(!asks ? [{ run: command }] : isSentence(command) ? [{ ask: command }, { run: command }] : [{ run: command }, { ask: command }])];
    }
    return (cat === 'all' ? apps : byCat.get(cat) || []).map((app) => ({ app }));
  }, [apps, command, cat, byCat, asks]);
  // The Frequent row's apps come first in the order the keys move through.
  const entries: Entry[] = [...frequent.map((app) => ({ app })), ...list];
  const tiles = frequent.length;
  useEffect(() => setSel(0), [q, cat]);
  useEffect(() => { scrollToShow(listRef.current, listRef.current?.querySelector('[data-selected]')); }, [sel]);

  const start = (a: App) => {
    const l = launcherOf(a);
    recordLaunch(a.id);
    launchApp(s, l.cmd, a.name, l.icon);
    close();
  };
  const run = (cmd: string) => { launchApp(s, cmd); close(); };
  const activate = (e: Entry | undefined) => {
    if (!e) return;
    if ('app' in e) start(e.app);
    else if ('shell' in e) { close(); e.shell.open(); }
    else if ('ask' in e) { close(); askAssistant(e.ask); }
    else run(e.run);
  };
  const itemMenu = (a: App): MenuItem[] => [
    { label: 'Open', icon: PlayIcon, action: () => start(a) },
    ...(a.actions?.length ? [{ separator: true as const }, ...appActions(s, a, close), { separator: true as const }] : []),
    { label: 'Pin to the bar', icon: PinIcon, action: () => pin(launcherOf(a)) },
    { label: 'Add to the desktop', icon: MonitorIcon, action: () => addToDesktop(launcherOf(a)) },
  ];
  const menuAtSelected = () => {
    const e = entries[sel];
    const el = listRef.current?.querySelector('[data-selected]');
    if (!e || !('app' in e) || !el) return;
    const r = el.getBoundingClientRect();
    openMenu({ clientX: r.left + 40, clientY: r.bottom, preventDefault() {}, stopPropagation() {} }, itemMenu(e.app));
  };

  const keys = (e: KeyboardEvent<HTMLInputElement>) => {
    const last = entries.length - 1;
    const inTiles = sel < tiles;
    const to = (i: number) => { e.preventDefault(); setSel(Math.max(0, Math.min(last, i))); };
    switch (e.key) {
      case 'ArrowDown': return to(inTiles ? tiles : sel + 1);
      case 'ArrowUp': return to(sel === tiles && tiles ? 0 : sel - 1);
      case 'ArrowRight': if (inTiles) to(Math.min(sel + 1, tiles - 1)); return;
      case 'ArrowLeft': if (inTiles) to(sel - 1); return;
      case 'PageDown': return to(inTiles ? tiles : sel + PAGE);
      case 'PageUp': return to(inTiles ? 0 : Math.max(sel - PAGE, tiles));
      case 'Home': if (!q) to(0); return;
      case 'End': if (!q) to(last); return;
      case 'Enter': e.preventDefault(); activate(entries[sel]); return;
      case 'ContextMenu': e.preventDefault(); menuAtSelected(); return;
      case 'F10': if (e.shiftKey) { e.preventDefault(); menuAtSelected(); } return;
    }
  };

  // The categories: one stop for Tab; the arrows move through them.
  const navKeys = (e: KeyboardEvent<HTMLDivElement>) => {
    const ids = ['all', ...cats.map((c) => c.id)];
    const i = ids.indexOf(cat);
    let next = -1;
    if (e.key === 'ArrowDown') next = Math.min(i + 1, ids.length - 1);
    else if (e.key === 'ArrowUp') next = Math.max(i - 1, 0);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = ids.length - 1;
    else if (e.key === 'Enter' || e.key === 'ArrowRight') { e.preventDefault(); searchRef.current?.focus(); return; }
    else if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) { searchRef.current?.focus(); return; } // typing searches
    if (next < 0) return;
    e.preventDefault();
    choose(ids[next]);
    navRef.current?.querySelectorAll<HTMLElement>('button')[next]?.focus();
  };
  const choose = (id: string) => { setCat(id); setQ(''); };

  const row = (e: Entry, i: number) => {
    const selected = i === sel;
    const common = {
      'data-selected': selected || undefined,
      tabIndex: -1,
      onPointerMove: (ev: React.PointerEvent) => { if (ev.pointerType === 'mouse' && !selected) setSel(i); },
    };
    if ('run' in e) {
      return (
        <button key="run" className={cls('app-item', selected && 'selected')} {...common} onClick={() => run(e.run)}>
          <span className="app-run-icon"><Icon icon={Terminal} size="lg" /></span>
          <span className="app-text"><b>Run “{e.run}”</b><small>as a command</small></span>
        </button>
      );
    }
    if ('ask' in e) {
      return (
        <button key="ask" className={cls('app-item', selected && 'selected')} {...common} onClick={() => activate(e)}>
          <span className="app-run-icon"><Icon icon={Bot} size="lg" /></span>
          <span className="app-text"><b>Ask “{e.ask}”</b><small>the assistant, in a new conversation</small></span>
        </button>
      );
    }
    if ('shell' in e) {
      return (
        <button key={`shell:${e.shell.name}`} className={cls('app-item', selected && 'selected')} {...common} onClick={() => activate(e)}>
          <span className="app-run-icon"><Icon icon={e.shell.icon} size="lg" /></span>
          <span className="app-text"><b><Highlight text={e.shell.name} query={command} /></b><small>{e.shell.about}</small></span>
        </button>
      );
    }
    const a = e.app;
    const sub = a.comment || a.generic_name || a.exec;
    return (
      <button key={a.id} className={cls('app-item', selected && 'selected')} {...common} title={a.comment || a.exec}
        onClick={() => start(a)} onContextMenu={(ev) => openMenu(ev, itemMenu(a))}>
        <AppIcon name={a.icon || a.id} label={a.name} size={28} />
        <span className="app-text"><b><Highlight text={a.name} query={command} /></b><small><Highlight text={sub} query={command} /></small></span>
        <Elsewhere cmd={launcherOf(a).cmd} icon={a.icon || a.id} />
      </button>
    );
  };

  const heading = command ? null : cat === 'all' ? 'All apps' : cats.find((c) => c.id === cat)?.name;
  const found = list.length - (asks ? 2 : 1); // without "Run" and "Ask"
  return (
    <div className="app-menu-inner">
      <SearchField ref={searchRef} className="app-menu-search" data-autofocus placeholder={asks ? 'Search apps, type a command, or ask the assistant' : 'Search apps, or type a command'} value={q} onChange={setQ}
        aria-controls="launcher-list" onKeyDown={keys} />
      <div className="launcher-body">
        <div ref={navRef} className="launcher-cats" role="tablist" aria-label="Categories" aria-orientation="vertical" onKeyDown={navKeys}>
          {[{ id: 'all', name: 'All apps', icon: LayoutGrid }, ...cats].map((c) => {
            const on = !command && cat === c.id;
            return (
              <button key={c.id} type="button" role="tab" aria-selected={on} tabIndex={(command ? c.id === 'all' : on) ? 0 : -1}
                className={cls('launcher-cat', on && 'k-on')} onClick={() => choose(c.id)}>
                <Icon icon={c.icon} />
                <span>{c.name}</span>
              </button>
            );
          })}
        </div>
        <div ref={listRef} id="launcher-list" className="launcher-apps" role="listbox" aria-label={heading || 'Search results'}>
          {!apps && <div className="k-weak pad">Loading apps…</div>}
          {tiles > 0 && (
            <>
              <h4 className="launcher-heading"><Icon icon={Clock} size="sm" />Frequent</h4>
              <div className="launcher-tiles">
                {frequent.map((a, i) => (
                  <Tile key={a.id} size="sm" className={cls('launcher-tile', i === sel && 'selected')} data-selected={i === sel || undefined} tabIndex={-1}
                    title={a.comment || a.name} label={a.name} media={<AppIcon name={a.icon || a.id} label={a.name} size={36} />}
                    onOpen={() => start(a)} onContextMenu={(ev) => openMenu(ev, itemMenu(a))}
                    onPointerMove={(ev) => { if (ev.pointerType === 'mouse' && i !== sel) setSel(i); }} />
                ))}
              </div>
            </>
          )}
          {apps && heading && <h4 className="launcher-heading">{heading}</h4>}
          {apps && command && found === 0 && <div className="k-weak launcher-none">No apps match “{command}”.</div>}
          {list.map((e, i) => row(e, i + tiles))}
        </div>
      </div>
      <div className="app-menu-footer">
        <span className="spacer" />
        {chat.on && <Button size="sm" variant="plain" icon={Bot} onClick={() => { close(); openChat(); }}>Assistant</Button>}
        <Button size="sm" variant="plain" icon={Activity} onClick={() => { close(); openMonitor(); }}>System monitor</Button>
        <Button size="sm" variant="plain" icon={Layers} onClick={() => { close(); openSettings('sessions'); }}>Sessions</Button>
        <Button size="sm" variant="plain" icon={SettingsIcon} onClick={() => { close(); openSettings(); }}>Settings</Button>
        {manager.canLogout && <Button size="sm" variant="plain" icon={LogOut} onClick={() => { close(); logOut(); }}>Log out</Button>}
      </div>
    </div>
  );
}
