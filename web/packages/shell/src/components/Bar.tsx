// Bars (panels) on the screen edges, and their widgets.

import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type App, manager, type RunningApp, type Session, type TrayItem, type TrayMenuItem, elsewhere, launch as launchApp } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { logOut } from '../shell/logout';
import { shell, timeFormat, uid, useShell, type Bar as BarT, type BarWidget, type Launcher } from '../shell/config';
import { AppIcon, Popover, ask, confirmDialog, openMenu, usePopover, type MenuItem } from './ui';
import { windowMenu } from './Windows';
import { openMonitor, openSettings } from './WebApps';
import { MediaWidget } from './Media';
import { SoundWidget } from './Sound';

export function Bar({ bar }: { bar: BarT }) {
  const vertical = bar.edge === 'left' || bar.edge === 'right';
  useEmitter(manager);
  const s = manager.active;
  useEmitter(s);
  return (
    <div className={`bar panel edge-${bar.edge}${vertical ? ' vertical' : ''}`}
      style={vertical ? { width: bar.size } : { height: bar.size }}
      onContextMenu={(e) => {
        if ((e.target as Element).closest('button, input')) return;
        openMenu(e, [
          { label: 'Edit bars and widgets…', icon: '✎', action: () => openSettings(undefined, 'bars') },
          { label: 'Add a bar', icon: '+', action: () => addBar() },
        ]);
      }}>
      {bar.widgets.map((w) => <Widget key={w.id} w={w} s={s} vertical={vertical} size={bar.size} />)}
    </div>
  );
}

export function addBar() {
  shell.update((c) => {
    const used = new Set(c.bars.map((b) => b.edge));
    const edge = (['top', 'bottom', 'left', 'right'] as const).find((e) => !used.has(e)) || 'top';
    c.bars.push({ id: uid(), edge, size: edge === 'left' || edge === 'right' ? 52 : 36, widgets: [{ id: uid(), type: 'spacer' }, { id: uid(), type: 'clock', props: { date: true } }] });
    return c;
  });
}

function Widget({ w, s, vertical, size }: { w: BarWidget; s: Session | null; vertical: boolean; size: number }) {
  const p = w.props || {};
  switch (w.type) {
    case 'menu': return <MenuWidget s={s} label={!!p.label && !vertical} />;
    case 'pinned': return <PinnedWidget s={s} />;
    case 'tasks': return <TasksWidget s={s} labels={p.labels !== false && !vertical} vertical={vertical} />;
    case 'run': return vertical ? null : <RunWidget s={s} />;
    case 'spacer': return <div className="spacer" />;
    case 'separator': return <div className="separator" />;
    case 'clock': return <ClockWidget seconds={!!p.seconds} date={!!p.date} vertical={vertical} size={size} />;
    case 'sessions': return <SessionsWidget s={s} vertical={vertical} />;
    case 'sound': return <SoundWidget s={s} />;
    case 'clipboard': return (
      <button className="bar-btn icon" disabled={!s} title="Sync the browser clipboard to apps now (asks for clipboard permission once; afterwards it syncs whenever this tab regains focus)"
        onClick={() => s?.syncClipboardFromBrowser(true)}>📋</button>
    );
    case 'status': return <StatusWidget s={s} stats={p.stats !== false && !vertical} />;
    case 'tray': return <TrayWidget s={s} vertical={vertical} />;
    case 'settings': return <button className="bar-btn icon" title="Settings" onClick={() => openSettings()}>⚙</button>;
    case 'keyboard': return s && hasTouch() ? <KeyboardButton s={s} /> : null;
    case 'media': return <MediaWidget s={s} vertical={vertical} />;
    default: return null;
  }
}

/** A mark on a launcher whose app runs in another session. */
export function Elsewhere({ cmd, icon, dot }: { cmd: string; icon?: string; dot?: boolean }) {
  useEmitter(manager);
  const other = elsewhere(cmd, icon);
  if (!other.length) return null;
  const names = other.map((x) => `“${x.name}”`).join(', ');
  return dot
    ? <span className="elsewhere-dot" title={`Open in ${names}`} />
    : <span className="elsewhere" title={`Open in ${names}`}>⧉ {other[0].name}{other.length > 1 ? ` +${other.length - 1}` : ''}</span>;
}

/** The device has a touch screen (so maybe no physical keyboard). */
export const hasTouch = () => navigator.maxTouchPoints > 0;

/** Shows or hides the on-screen keyboard (for typing into apps). */
export function KeyboardButton({ s, className = 'bar-btn icon' }: { s: Session; className?: string }) {
  return (
    <button className={`${className}${s.vkbd ? ' open' : ''}`} title={s.vkbd ? 'Hide the keyboard' : 'Show the keyboard'}
      // Keep focus (and the keyboard) where it is: on the hidden textarea.
      onPointerDown={(e) => e.preventDefault()}
      onClick={() => s.showKeyboard(!s.vkbd)}>
      <svg viewBox="0 0 20 16" width="18" height="15"><path d="M1.5 2.5h17v11h-17zM4 5.5h1M7 5.5h1M10 5.5h1M13 5.5h1M16 5.5h1M4 8.5h1M7 8.5h1M10 8.5h1M13 8.5h1M6 11h8" /></svg>
    </button>
  );
}

// ------------------------------------------------------------ app menu

let appsCache: Promise<App[]> | null = null;
export function loadApps(refresh = false) {
  if (!appsCache || refresh) appsCache = api.apps().catch(() => []);
  return appsCache;
}

export function launcherOf(a: App): Launcher {
  return { id: uid(), name: a.name, cmd: a.terminal ? `foot ${a.exec}` : a.exec, icon: a.icon || a.id };
}

export function pin(l: Launcher) {
  shell.update((c) => { c.pinned.push({ ...l, id: uid() }); return c; });
}

export function addToDesktop(l: Launcher) {
  shell.update((c) => {
    // First free grid cell, top to bottom, left to right.
    const step = c.desktop.iconSize + 44;
    const taken = new Set(c.desktop.icons.map((i) => `${Math.round(i.x / step)},${Math.round(i.y / step)}`));
    let col = 0, row = 0;
    while (taken.has(`${col},${row}`)) { row++; if (row > 6) { row = 0; col++; } }
    c.desktop.icons.push({ ...l, id: uid(), x: 16 + col * step, y: 16 + row * step });
    c.desktop.showIcons = true;
    return c;
  });
}

function MenuWidget({ s, label }: { s: Session | null; label: boolean }) {
  const [anchor, toggle, close] = usePopover();
  return (
    <>
      <button className={`bar-btn menu-btn${anchor ? ' open' : ''}`} data-popover-anchor onClick={toggle} title="Apps">
        <svg viewBox="0 0 16 16" width="16" height="16"><path d="M2 2h5v5H2zM9 2h5v5H9zM2 9h5v5H2zM9 9h5v5H9z" /></svg>
        {label && <span>Apps</span>}
      </button>
      {anchor && <Popover anchor={anchor} onClose={close} className="app-menu"><AppMenu s={s} close={close} /></Popover>}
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
  const run = () => {
    const a = list[sel];
    if (a) open(a);
    else if (q.trim()) launch(q.trim());
  };
  const itemMenu = (a: App): MenuItem[] => [
    { label: 'Open', icon: '▶', action: () => open(a) },
    { label: 'Pin to bar', icon: '📌', action: () => pin(launcherOf(a)) },
    { label: 'Add to desktop', icon: '🖥', action: () => addToDesktop(launcherOf(a)) },
  ];
  return (
    <div className="app-menu-inner">
      <input className="search" autoFocus placeholder="Search apps or type a command…" value={q} spellCheck={false}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); run(); }
          else if (e.key === 'ArrowDown') { e.preventDefault(); setSel((i) => Math.min(i + 1, list.length - 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((i) => Math.max(i - 1, 0)); }
        }} />
      <div className="app-list">
        {!apps && <div className="muted pad">Loading apps…</div>}
        {apps && !list.length && q.trim() && (
          <button className="app-item selected" onClick={() => launch(q.trim())}>
            <span className="icon-fallback" style={{ width: 28, height: 28 }}>❯</span>
            <span className="app-text"><b>Run “{q.trim()}”</b><small>as a shell command</small></span>
          </button>
        )}
        {list.slice(0, 200).map((a, i) => (
          <button key={a.id} className={`app-item${i === sel ? ' selected' : ''}`} title={a.comment || a.exec}
            onMouseEnter={() => setSel(i)} onClick={() => open(a)} onContextMenu={(e) => openMenu(e, itemMenu(a))}>
            <AppIcon name={a.icon || a.id} label={a.name} size={28} />
            <span className="app-text"><b>{a.name}</b><small>{a.comment || a.exec}</small></span>
            <Elsewhere cmd={launcherOf(a).cmd} icon={a.icon || a.id} />
          </button>
        ))}
      </div>
      <div className="app-menu-footer">
        {q.trim() && list.length > 0 && <button onClick={() => launch(q.trim())}>Run “{q.trim()}”</button>}
        <span className="spacer" />
        <button onClick={() => { close(); openMonitor(); }}>System monitor</button>
        <button onClick={() => { close(); openSettings('sessions'); }}>Sessions</button>
        <button onClick={() => { close(); openSettings(); }}>Settings</button>
        {manager.canLogout && <button onClick={() => { close(); logOut(); }}>Log out</button>}
      </div>
    </div>
  );
}

// ------------------------------------------------------------ pinned apps

function PinnedWidget({ s }: { s: Session | null }) {
  const pinned = useShell().pinned;
  return (
    <div className="pinned">
      {pinned.map((p) => (
        <button key={p.id} className="bar-btn icon pinned-app" title={p.name} onClick={() => launchApp(s, p.cmd, p.name, p.icon)}
          onContextMenu={(e) => openMenu(e, [
            { label: 'Open', icon: '▶', action: () => launchApp(s, p.cmd, p.name, p.icon) },
            { label: 'Add to desktop', icon: '🖥', action: () => addToDesktop(p) },
            { label: 'Rename…', icon: '✎', action: async () => {
              const name = await ask('Rename', p.name, 'Rename');
              if (name) shell.update((c) => { c.pinned = c.pinned.map((x) => (x.id === p.id ? { ...x, name } : x)); return c; });
            } },
            { separator: true },
            { label: 'Unpin', icon: '×', danger: true, action: () => shell.update((c) => { c.pinned = c.pinned.filter((x) => x.id !== p.id); return c; }) },
          ])}>
          <AppIcon name={p.icon} label={p.name} size={20} />
          <Elsewhere cmd={p.cmd} icon={p.icon} dot />
        </button>
      ))}
    </div>
  );
}

// ------------------------------------------------------------ window list

function TasksWidget({ s, labels, vertical }: { s: Session | null; labels: boolean; vertical: boolean }) {
  if (!s) return <div className="tasks" />;
  const wins = [...s.wins.values()].filter((w) => (w.kind === 'toplevel' && !(w.parent && s.wins.has(w.parent))) || w.kind === 'web');
  return (
    <div className={`tasks${vertical ? ' vertical' : ''}`}>
      {wins.map((w) => (
        <button key={w.id} title={w.title}
          className={`task${w.id === s.focusedId && !w.minimized ? ' active' : ''}${w.minimized ? ' minimized' : ''}${labels ? '' : ' icon'}`}
          onClick={() => (w.id === s.focusedId && !w.minimized ? s.minimize(w, true) : s.focus(w.id))}
          onAuxClick={(e) => { if (e.button === 1) s.close(w); }}
          onContextMenu={(e) => openMenu(e, windowMenu(s, w))}>
          {w.kind === 'web' ? <span className="glyph">⚙</span> : <AppIcon src={w.icon} name={w.icon ? undefined : w.appId} label={w.title} size={16} />}
          {labels && <span className="task-title">{w.title}</span>}
        </button>
      ))}
    </div>
  );
}

function RunWidget({ s }: { s: Session | null }) {
  const [v, setV] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  return (
    <form className="run" onSubmit={(e) => {
      e.preventDefault();
      if (v.trim()) s?.spawn(v.trim());
      setV('');
      ref.current?.blur();
    }}>
      <input ref={ref} value={v} onChange={(e) => setV(e.target.value)} placeholder="run command…" autoComplete="off" spellCheck={false} />
    </form>
  );
}

// ------------------------------------------------------------ clock

export function useNow(intervalMs: number) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

function ClockWidget({ seconds, date, vertical, size }: { seconds: boolean; date: boolean; vertical: boolean; size: number }) {
  const now = useNow(seconds ? 1000 : 10_000);
  const fmt = timeFormat(useShell().theme);
  const time = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: seconds ? '2-digit' : undefined, ...fmt });
  const day = now.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  const [anchor, toggle, close] = usePopover();
  return (
    <>
      <button className={`bar-btn clock${vertical ? ' vertical' : ''}`} data-popover-anchor onClick={toggle} title={now.toLocaleDateString([], { dateStyle: 'full' })}>
        <span className="time">{time}</span>
        {date && (vertical || size >= 40 ? <small>{day}</small> : <span className="date">{day}</span>)}
      </button>
      {anchor && <Popover anchor={anchor} onClose={close}><Calendar now={now} /></Popover>}
    </>
  );
}

function Calendar({ now }: { now: Date }) {
  const [month, setMonth] = useState(() => new Date(now.getFullYear(), now.getMonth(), 1));
  const first = (month.getDay() + 6) % 7; // weeks start on Monday
  const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const cells = [...Array(first).fill(null), ...Array.from({ length: days }, (_, i) => i + 1)];
  const isToday = (d: number) => d === now.getDate() && month.getMonth() === now.getMonth() && month.getFullYear() === now.getFullYear();
  const names = [...Array(7)].map((_, i) => new Date(2024, 0, 1 + i).toLocaleDateString([], { weekday: 'narrow' }));
  return (
    <div className="calendar">
      <div className="cal-head">
        <button onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}>‹</button>
        <b>{month.toLocaleDateString([], { month: 'long', year: 'numeric' })}</b>
        <button onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}>›</button>
      </div>
      <div className="cal-grid">
        {names.map((n, i) => <span key={`h${i}`} className="cal-dow">{n}</span>)}
        {cells.map((d, i) => <span key={i} className={d && isToday(d) ? 'today' : ''}>{d ?? ''}</span>)}
      </div>
    </div>
  );
}

// ------------------------------------------------------------ sessions

function SessionsWidget({ s, vertical }: { s: Session | null; vertical: boolean }) {
  const [anchor, toggle, close] = usePopover();
  useEffect(() => { if (anchor) manager.refresh(); }, [anchor]);
  return (
    <>
      <button className={`bar-btn sessions-btn${anchor ? ' open' : ''}`} data-popover-anchor onClick={toggle} title="Sessions">
        <svg viewBox="0 0 16 16" width="15" height="15"><path d="M1.5 3.5h9v7h-9zM5.5 12.5h9v-7" /></svg>
        {!vertical && <span>{s ? s.name : 'No session'}</span>}
      </button>
      {anchor && <Popover anchor={anchor} onClose={close} className="sessions-menu"><SessionList close={close} /></Popover>}
    </>
  );
}

/** All sessions, with what can be done with each. */
export function SessionList({ close, big }: { close?: () => void; big?: boolean }) {
  useEmitter(manager);
  return (
    <div className={`session-list${big ? ' big' : ''}`}>
      {manager.list.map((info) => {
        const where = manager.whereIs(info.id);
        const isActive = manager.activeId === info.id && where === 'here';
        const menu: MenuItem[] = [
          { label: 'Rename…', icon: '✎', action: async () => {
            const name = await ask('Rename session', info.name, 'Rename');
            if (name) manager.rename(info.id, name);
          } },
          ...(where === 'here' ? [{ label: 'Close in this tab (keeps running)', icon: '⏏', action: () => manager.detach(info.id) }] : []),
          { separator: true },
          { label: 'End session…', icon: '⏻', danger: true, action: async () => {
            if (await confirmDialog(`End “${info.name}”?`, 'Its apps will be closed, in every tab.', 'End session', true)) manager.end(info.id);
          } },
        ];
        return (
          <div key={info.id} className={`session-row${isActive ? ' active' : ''}`} onContextMenu={(e) => openMenu(e, menu)}>
            <button className="session-main" onClick={() => {
              if (where === 'here') manager.activate(info.id);
              else manager.attach(info.id);
              close?.();
            }}>
              <span className={`dot ${where}`} />
              <span className="session-text">
                <b>{info.mobile && <span className="phone-badge" title="Mobile session">📱</span>}{info.name}</b>
                <small>
                  {isActive ? 'shown here' : where === 'here' ? 'in this tab' : where === 'elsewhere' ? 'open in another tab — click to move here' : 'running in the background'}
                  {info.wayland_display ? ` · ${info.wayland_display}` : ''}
                </small>
                {info.responding === false && <small className="not-responding" title="Its windows don't update and it doesn't take input. Wait a little, or end it from ⋯.">not responding</small>}
                {manager.outdated(info.id) && <small className="outdated" title="Started before WebDE was updated. End it and start a new session to get the update.">older WebDE version</small>}
              </span>
            </button>
            <button className="session-more" title="More" onClick={(e) => openMenu(e, menu)}>⋯</button>
          </div>
        );
      })}
      {!manager.list.length && <div className="muted pad">No sessions are running.</div>}
      {manager.restorable.map((r) => {
        const menu: MenuItem[] = [
          { label: 'Restore', icon: '↺', action: () => { manager.restore(r.id); close?.(); } },
          { separator: true },
          { label: 'Forget', icon: '✕', danger: true, action: () => manager.forget(r.id) },
        ];
        const apps = r.apps.length > 3 ? `${r.apps.slice(0, 3).join(', ')} and ${r.apps.length - 3} more` : r.apps.join(', ');
        return (
          <div key={r.id} className="session-row stopped" onContextMenu={(e) => openMenu(e, menu)}>
            <button className="session-main" title="Start it again, with its apps and windows" onClick={() => { manager.restore(r.id); close?.(); }}>
              <span className="dot stopped" />
              <span className="session-text">
                <b>{r.mobile && <span className="phone-badge" title="Mobile session">📱</span>}{r.name}</b>
                <small>stopped {new Date(r.saved * 1000).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })} — click to restore</small>
                {apps && <small>{apps}</small>}
              </span>
            </button>
            <button className="session-more" title="More" onClick={(e) => openMenu(e, menu)}>⋯</button>
          </div>
        );
      })}
      <div className="session-actions">
        <button className="primary" onClick={() => { manager.create(); close?.(); }}>+ New session</button>
        <button title="A session that works like a phone: apps fill the screen, with Back, Home and app switcher buttons" onClick={() => { manager.create(undefined, true); close?.(); }}>+ New mobile session</button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------ status

function StatusWidget({ s, stats }: { s: Session | null; stats: boolean }) {
  const up = s?.status === 'open';
  const text = !s ? 'no session' : up ? 'connected' : s.status === 'replaced' ? 'in another tab' : s.status;
  return (
    <span className="status clickable" title={`${s?.socketName ? `WAYLAND_DISPLAY=${s.socketName}\n` : ''}Click for the system monitor`} onClick={() => openMonitor()}>
      {stats && up && s && <span className="stats">{s.stats.fps} fps · {s.stats.kbps.toFixed(0)} KiB/s{s.stats.video ? ' · video' : ''}</span>}
      <span className={`conn ${up ? 'up' : 'down'}`}>{stats ? text : ''}</span>
    </span>
  );
}

// ------------------------------------------------------------ tray

export function TrayWidget({ s, vertical }: { s: Session | null; vertical: boolean }) {
  if (!s) return null;
  // Passive items are idle by their own account; they stay out of the bar.
  const items = s.tray.filter((i) => i.status !== 'Passive');
  return (
    <div className={`tray${vertical ? ' vertical' : ''}`}>
      {items.map((i) => <TrayIcon key={i.id} s={s} item={i} />)}
      <RunningAppsButton s={s} />
    </div>
  );
}

function trayMenuItems(s: Session, id: string, items: TrayMenuItem[]): MenuItem[] {
  return items.map((m) => m.separator ? { separator: true } : {
    label: m.label,
    disabled: !m.enabled,
    icon: m.checked ? (m.toggle === 'radio' ? '●' : '✓') : undefined,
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
    <button className={`bar-btn icon tray-item${item.status === 'NeedsAttention' ? ' attention' : ''}`}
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
      <button className={`bar-btn icon${anchor ? ' open' : ''}`} data-popover-anchor onClick={toggle} title="Running apps">
        <svg viewBox="0 0 16 16" width="15" height="15"><path d="M2.5 2.5h4v4h-4zM9.5 2.5h4v4h-4zM2.5 9.5h4v4h-4zM9.5 9.5h4v4h-4z" /></svg>
      </button>
      {anchor && <Popover anchor={anchor} onClose={close} className="apps-panel"><RunningApps s={s} close={close} /></Popover>}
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
  if (!apps) return <div className="muted pad">Looking…</div>;
  const background = apps.filter((a) => !a.windows.length);
  const windowed = apps.filter((a) => a.windows.length);
  const row = (a: RunningApp) => {
    const menu: MenuItem[] = [
      ...(a.windows.length ? [
        { label: 'Show', icon: '▢', action: () => { const w = s.wins.get(a.windows[0].id); if (w) { s.minimize(w, false); s.focus(w.id); close?.(); } } },
        { label: a.windows.length > 1 ? 'Close windows' : 'Close window', icon: '×', action: () => a.windows.forEach((x) => { const w = s.wins.get(x.id); if (w) s.close(w); }) },
        { separator: true },
      ] : []),
      { label: 'End', icon: '⏹', action: () => s.endApp(a.pid) },
      { label: 'Force quit…', icon: '⚠', danger: true, action: async () => {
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
        <button className="app-end" title={`End ${a.name}`} onClick={() => s.endApp(a.pid)}>End</button>
        <button className="session-more" title="More" onClick={(e) => openMenu(e, menu)}>⋯</button>
      </div>
    );
  };
  return (
    <div className="running-apps">
      <h4>Running in the background</h4>
      {background.length ? background.map(row) : <div className="muted pad">Nothing</div>}
      <h4>With windows</h4>
      {windowed.length ? windowed.map(row) : <div className="muted pad">No windows open</div>}
      {!s.trayAvailable && <div className="muted pad small">No tray: this session has no private D-Bus bus (session.dbus is off), so tray icons go to this computer's desktop.</div>}
    </div>
  );
}
