// Sessions: the bar button and the list of sessions (also in Settings and
// the mobile shell).

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Layers, LogOut as LogOutIcon, MoreHorizontal, Pencil as PencilIcon, Plus, Power as PowerIcon, RotateCcw as RotateCcwIcon, Smartphone,
  Trash2 as Trash2Icon,
} from 'lucide-react';
import { api, describeBuild, isPhone, manager, previewUrl, type SessionInfo, type SessionUsage, type SessionViewer } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, cls, EmptyState, Icon, IconButton, Popover, usePopover } from '@webde/kit';
import { ask, confirmDialog, openMenu, type MenuItem } from '../ui';
import { dur, kib } from '../monitor/data';
import { relayName } from '../Slowdown';
import { wallpaperCss } from '../../shell/wallpapers';
import { useShell } from '../../shell/config';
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
  // (Not those without a window: most are helpers nobody opened.)
  const apps = info.app_groups.filter((g) => g.windows).length;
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
  if (v.tailnet) text += ` On the tailnet, it’s ${v.tailnet.device}, owned by ${v.tailnet.user}${v.tailnet.relay ? `, relayed through ${relayName(v.tailnet.relay)}` : ''}.`;
  return text;
}

/** Where a session is open other than this tab, for its row. */
function openElsewhere(info: SessionInfo): string {
  // Another tab of this browser: as before. Other devices: by name.
  const others = (info.viewers || []).filter((v) => !v.this_device || v.kind === 'kiosk');
  return others.length ? `Open on ${others.map(viewerName).join(' and ')}. Click to move it here.` : 'Open in another tab. Click to move it here.';
}

/** How long after the pointer comes to rest on a row its preview shows
 *  (passing over the list on the way elsewhere shows none). */
const PREVIEW_DELAY = 350;
/** The preview card's width (CSS pixels). */
const CARD_W = 300;

/** How old a still is, in words. */
function ago(at: number): string {
  const s = Date.now() / 1000 - at;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(at * 1000).toLocaleDateString();
}

/** A session's still over the wallpaper, as the page that showed it last
 *  saw it. */
function Still({ info, width }: { info: SessionInfo; width: number }) {
  const cfg = useShell();
  return (
    <span className="session-still" style={{ width, aspectRatio: `${innerWidth} / ${innerHeight}`, background: wallpaperCss(cfg.theme.wallpaper) }}>
      <img src={previewUrl(info.id, info.preview_at!)} alt="" />
    </span>
  );
}

/** The preview beside the list: next to row `row`, on the side with room. */
function PreviewCard({ info, row }: { info: SessionInfo; row: Element }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useEffect(() => {
    const list = (row.closest('.k-popover') || row).getBoundingClientRect(), r = row.getBoundingClientRect();
    const h = ref.current?.offsetHeight || 0, gap = 8;
    const left = list.left - CARD_W - gap >= gap ? list.left - CARD_W - gap : list.right + gap;
    setPos({ left, top: Math.max(gap, Math.min(innerHeight - h - gap, r.top + r.height / 2 - h / 2)) });
  }, [row]);
  return createPortal(
    <div ref={ref} className="k-popover k-passive session-preview" role="tooltip" style={pos ?? { left: -9999, top: -9999 }}>
      <Still info={info} width={CARD_W - 16} />
      <small>{info.name}, {ago(info.preview_at!)}</small>
    </div>,
    document.body,
  );
}

/** When it started, for the stats' tooltip. */
const started = (info: SessionInfo) =>
  `Started ${new Date(info.created * 1000).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })}, ${dur(Date.now() / 1000 - info.created)} ago. Memory and CPU include WebDE’s own part and all apps.${info.wayland_display ? ` Its Wayland display is ${info.wayland_display}.` : ''}`;

/** All sessions, with what can be done with each. */
export function SessionList({ close, big }: { close?: () => void; big?: boolean }) {
  useEmitter(manager);
  const usage = useUsage();
  const phone = isPhone();
  // The row the pointer rests on, for its preview.
  const [hover, setHover] = useState<{ id: string; row: Element } | null>(null);
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  const hovered = hover && manager.list.find((x) => x.id === hover.id);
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
          ...(where === 'here' ? [{ label: 'Close in this tab', icon: LogOutIcon, action: () => manager.detach(info.id) }] : []),
          { separator: true },
          { label: 'End session…', icon: PowerIcon, danger: true, action: async () => {
            if (await confirmDialog(`End “${info.name}”?`, 'All apps in this session close, on every device that shows it.', 'End session', true)) manager.end(info.id);
          } },
        ];
        return (
          <div key={info.id} className={cls('session-row', isActive && 'active')} onContextMenu={(e) => openMenu(e, menu)}
            onPointerEnter={(e) => {
              if (e.pointerType !== 'mouse' || big || isActive || !info.preview_at) return;
              const row = e.currentTarget;
              clearTimeout(timer.current);
              timer.current = window.setTimeout(() => setHover({ id: info.id, row }), PREVIEW_DELAY);
            }}
            onPointerLeave={() => { clearTimeout(timer.current); setHover(null); }}>
            <button className="session-main" data-menu-item onClick={() => {
              if (where === 'here') manager.activate(info.id);
              else manager.attach(info.id);
              close?.();
            }}>
              <span className={`dot ${where}`} />
              {big && !isActive && info.preview_at && <Still info={info} width={72} />}
              <span className="session-text">
                <b>{info.mobile && <Phone />}{info.name}</b>
                <small title={where === 'elsewhere' ? (info.viewers || []).map(viewerDetail).join('\n') : undefined}>
                  {isActive ? 'Current session' : where === 'here' ? 'Open in this tab' : where === 'elsewhere' ? openElsewhere(info) : 'Running in the background'}
                </small>
                {info.assistant_name && <small>{info.assistant_name} works in this session. Open it to watch.</small>}
                {sessionStats(info, usage[info.id]) && <small className="session-stats" title={started(info)}>{sessionStats(info, usage[info.id])}</small>}
                {info.responding === false && <small className="not-responding" title="This session doesn’t update its windows or accept input. Wait a moment, or end it from its menu.">Not responding</small>}
                {manager.outdated(info.id) && <small className="outdated" title={`This session runs ${describeBuild(info.build!)}. WebDE is now ${describeBuild(manager.build)}. To get the update, end this session and start a new one.`}>Runs an older version of WebDE</small>}
              </span>
            </button>
            <IconButton size="sm" icon={MoreHorizontal} label="More" onClick={(e) => openMenu(e, menu)} />
          </div>
        );
      })}
      {hovered && hovered.preview_at && <PreviewCard info={hovered} row={hover!.row} />}
      {!manager.list.length && <EmptyState icon={Layers} title="No sessions are running">Start a new session{manager.restorable.length ? ', or restore a stopped one' : ''}.</EmptyState>}
      {manager.restorable.map((r) => {
        const menu: MenuItem[] = [
          { label: 'Restore', icon: RotateCcwIcon, action: () => { manager.restore(r.id); close?.(); } },
          { separator: true },
          { label: 'Forget', icon: Trash2Icon, danger: true, action: () => manager.forget(r.id) },
        ];
        const apps = r.apps.length > 3 ? `${r.apps.slice(0, 3).join(', ')} and ${r.apps.length - 3} more` : r.apps.join(', ');
        return (
          <div key={r.id} className="session-row stopped" onContextMenu={(e) => openMenu(e, menu)}>
            <button className="session-main" data-menu-item title="Start this session again with its apps and windows" onClick={() => { manager.restore(r.id); close?.(); }}>
              <span className="dot stopped" />
              <span className="session-text">
                <b>{r.mobile && <Phone />}{r.name}</b>
                <small>Stopped {new Date(r.saved * 1000).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })}. Click to restore.</small>
                {apps && <small>{apps}</small>}
              </span>
            </button>
            <IconButton size="sm" icon={MoreHorizontal} label="More" onClick={(e) => openMenu(e, menu)} />
          </div>
        );
      })}
      <div className="session-actions">
        {/* On a phone, a mobile session is the better fit. */}
        <Button size="sm" variant={phone ? 'primary' : undefined} icon={Smartphone} title="A session for small touch screens. Apps fill the screen, with Back, Home and app switcher buttons."
          onClick={() => { manager.create(undefined, true); close?.(); }}>Mobile session</Button>
        <Button size="sm" variant={phone ? undefined : 'primary'} icon={Plus} onClick={() => { manager.create(); close?.(); }}>New session</Button>
      </div>
    </div>
  );
}

