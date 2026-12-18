// Sessions: the bar button and the list of sessions (also in Settings and
// the mobile shell).

import { useEffect, useState } from 'react';
import {
  Layers, LogOut as LogOutIcon, MoreHorizontal, Pencil as PencilIcon, Plus, Power as PowerIcon, RotateCcw as RotateCcwIcon, Smartphone,
  Trash2 as Trash2Icon,
} from 'lucide-react';
import { api, describeBuild, manager, type SessionInfo, type SessionUsage, type SessionViewer } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, cls, EmptyState, Icon, IconButton, Popover, usePopover } from '../../kit';
import { ask, confirmDialog, openMenu, type MenuItem } from '../ui';
import { dur, kib } from '../monitor/data';
import { relayName } from '../Slowdown';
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

/** How often the list asks what each session uses while it's shown: often
 *  enough to follow a busy app, and the CPU figure is the average since the
 *  last time (the server reads every process for it, so not every second). */
const USAGE_EVERY = 3000;

/** What each session uses, asked for while the list is shown. */
function useUsage() {
  const [usage, setUsage] = useState<Record<string, SessionUsage>>({});
  useEffect(() => {
    let alive = true;
    const ask = () => api.sessionUsage().then((d) => { if (alive) setUsage(d.usage); }, () => {});
    ask();
    const timer = window.setInterval(ask, USAGE_EVERY);
    return () => { alive = false; clearInterval(timer); };
  }, []);
  return usage;
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** A session's quick stats in a line: its apps and windows, then what they
 *  use. Empty while it's starting (it hasn't said what runs in it yet). */
export function sessionStats(info: SessionInfo, use?: SessionUsage): string {
  if (info.state !== 'running' || !info.app_groups) return '';
  const apps = info.app_groups.length;
  const windows = info.app_groups.reduce((n, g) => n + g.windows, 0);
  const parts = [apps ? `${count(apps, 'app')}, ${count(windows, 'window')}` : 'No apps open'];
  if (use) parts.push(kib(use.rss_kb));
  if (use?.cpu != null) parts.push(`${use.cpu < 1 ? '<1' : use.cpu.toFixed(0)}% CPU`);
  return parts.join(', ');
}

/** Who a viewer is, in a few words: its device's name, and how it's
 *  connected when that's worth knowing (Tailscale, relayed is slower). */
export function viewerName(v: SessionViewer): string {
  const who = v.kind === 'kiosk' ? 'the kiosk' : v.this_device ? 'this browser' : v.name || (v.kind === 'local' ? 'a browser on the server' : 'another device');
  if (!v.tailnet) return who;
  return `${who} over Tailscale${v.tailnet.relay ? ', relayed' : ''}`;
}

/** All there is to say about a viewer: from where, since when, whose. */
export function viewerDetail(v: SessionViewer): string {
  const since = new Date(v.since * 1000).toLocaleTimeString(undefined, { timeStyle: 'short' });
  const name = v.kind === 'kiosk' ? 'The kiosk' : v.name || 'A device';
  let text = `${name}, ${v.addr ? `from ${v.addr}` : 'on the server'}, since ${since}.`;
  if (v.tailnet) text += ` It’s ${v.tailnet.user}’s ${v.tailnet.device} on the tailnet${v.tailnet.relay ? `, connected through ${relayName(v.tailnet.relay)}` : ''}.`;
  return text;
}

/** Where a session is open other than this tab, for its row. */
function openElsewhere(info: SessionInfo): string {
  // Another tab of this browser: as before. Other devices: by name.
  const others = (info.viewers || []).filter((v) => !v.this_device || v.kind === 'kiosk');
  return others.length ? `open on ${others.map(viewerName).join(' and ')}. Click to move it here.` : 'open in another tab. Click to move it here.';
}

/** When it started, for the stats' tooltip. */
const started = (info: SessionInfo) =>
  `Started ${new Date(info.created * 1000).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })}, ${dur(Date.now() / 1000 - info.created)} ago. Memory and CPU are its compositor's and its apps' together.`;

/** All sessions, with what can be done with each. */
export function SessionList({ close, big }: { close?: () => void; big?: boolean }) {
  useEmitter(manager);
  const usage = useUsage();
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
                <small title={where === 'elsewhere' ? (info.viewers || []).map(viewerDetail).join('\n') : undefined}>
                  {isActive ? 'shown here' : where === 'here' ? 'in this tab' : where === 'elsewhere' ? openElsewhere(info) : 'running in the background'}
                  {info.wayland_display ? ` · ${info.wayland_display}` : ''}
                </small>
                {sessionStats(info, usage[info.id]) && <small className="session-stats" title={started(info)}>{sessionStats(info, usage[info.id])}</small>}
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

