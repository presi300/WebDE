// The monitor's Sessions tab, after Task Manager's Users: each session with
// what it sends to browsers and what it uses; the one picked below, with a
// graph, its apps, and ways to open it, end it or end its apps.

import type { CSSProperties } from 'react';
import { CircleStop, ExternalLink, Power, Smartphone } from 'lucide-react';
import { api, manager, toasts, type App, type MonitorSession, type MonitorStats } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Badge, Button, EmptyState, Graph, Icon, IconButton, Stats, type MenuItem } from '../../kit';
import { AppIcon, confirmDialog, openMenu } from '../ui';
import { appLook, bits, bytes, HISTORY, kib, pct, type History } from './data';

const HEAT_CPU = 25;

async function endSession(x: MonitorSession) {
  if (await confirmDialog(`End “${x.name}”?`, 'Its apps will be closed, in every tab.', 'End session', true)) manager.end(x.id);
}

function openHere(x: MonitorSession) {
  manager.activate(x.id);
}

export function Sessions({ stats, hist, installed, picked, onPick }: { stats: MonitorStats; hist: History; installed: App[]; picked: string | null; onPick: (id: string) => void }) {
  useEmitter(manager);
  const list = stats.sessions;
  const cur = list.find((x) => x.id === picked) || list[0];
  const used = (x: MonitorSession) => ({ cpu: (x.compositor?.cpu || 0) + x.apps.cpu, mem: (x.compositor?.rss_kb || 0) + x.apps.rss_kb });
  const menu = (x: MonitorSession): MenuItem[] => [
    { label: manager.activeId === x.id ? 'Shown in this tab' : 'Open in this tab', icon: ExternalLink, disabled: manager.activeId === x.id, action: () => openHere(x) },
    { separator: true },
    { label: 'End session…', icon: Power, danger: true, action: () => endSession(x) },
  ];
  if (!list.length) return <div className="mon-page"><EmptyState icon={Power} title="No sessions are running">Start one from the sessions button in the bar.</EmptyState></div>;
  const heat = (v: number) => ({ '--heat': Math.min(1, v) } as CSSProperties);
  return (
    <div className="mon-page mon-sessions">
      <div className="mon-table-wrap mon-sessions-table" tabIndex={0} aria-label="Sessions"
        onKeyDown={(e) => {
          const i = list.indexOf(cur);
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); onPick(list[Math.max(0, Math.min(list.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))].id); }
          else if (e.key === 'Enter') openHere(cur);
          else if (e.key === 'Delete') endSession(cur);
        }}>
        <table className="k-table mon-table">
          <thead><tr>
            <th><span className="mon-th">Session</span></th><th><span className="mon-th">Status</span></th>
            <th className="k-end"><span className="mon-th">To browsers</span></th><th className="k-end"><span className="mon-th">From browsers</span></th>
            <th className="k-end"><span className="mon-th">CPU</span></th><th className="k-end"><span className="mon-th">Memory</span></th>
          </tr></thead>
          <tbody>
            {list.map((x) => {
              const u = used(x);
              const status = x.state !== 'running' ? 'Starting' : x.responding === false ? 'Not responding' : x.attached ? `Open in ${x.attached} tab${x.attached > 1 ? 's' : ''}` : 'Not open';
              return (
                <tr key={x.id} className={x === cur ? 'k-on' : undefined} data-id={x.id} onClick={() => onPick(x.id)} onDoubleClick={() => openHere(x)}
                  onContextMenu={(e) => { onPick(x.id); openMenu(e, menu(x)); }}>
                  <td className="mon-name">{x.mobile && <Icon icon={Smartphone} size="sm" />}<span className="mon-label">{x.name}</span>{manager.activeId === x.id && <Badge>This tab</Badge>}</td>
                  <td className={x.responding === false ? 'mon-bad' : 'k-weak'}>{status}</td>
                  <td className="k-end">{bits(x.down_bps)}</td>
                  <td className="k-end">{bits(x.up_bps)}</td>
                  <td className="k-end k-heat" style={heat(u.cpu / HEAT_CPU)}>{pct(u.cpu)}</td>
                  <td className="k-end">{kib(u.mem)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {cur && (
        <div className="mon-session">
          <div className="mon-detail-head">
            <h2>{cur.name}</h2>
            <span className="mon-grow" />
            <Button disabled={manager.activeId === cur.id} onClick={() => openHere(cur)}>{manager.activeId === cur.id ? 'In this tab' : 'Open in this tab'}</Button>
            <Button variant="danger" onClick={() => endSession(cur)}>End session…</Button>
          </div>
          <div className="mon-graph-head k-weak"><span>To and from browsers, peak of the last minute</span><span>sent {bytes(cur.down_total)} in all</span></div>
          <Graph series={[{ values: hist[`d:${cur.id}`] || [] }, { values: hist[`u:${cur.id}`] || [], tone: 'second' }]} length={HISTORY} height={90} grid label="To and from browsers" />
          <div className="mon-legend"><span className="mon-key" />To browsers <span className="mon-key second" />From browsers</div>
          <Stats look="plain" className="mon-details" items={[
            { label: 'Compositor', value: `${pct(cur.compositor?.cpu || 0)} · ${kib(cur.compositor?.rss_kb || 0)}` },
            { label: 'Apps', value: `${pct(cur.apps.cpu)} · ${kib(cur.apps.rss_kb)}` },
            { label: 'Processes', value: cur.apps.processes + (cur.compositor ? 1 : 0) },
          ]} />
          <h3>Apps</h3>
          {!cur.groups.length && <p className="k-weak">No apps are running.</p>}
          <div className="mon-apps">
            {[...cur.groups].sort((a, b) => b.cpu - a.cpu || b.rss_kb - a.rss_kb).map((g) => {
              const look = appLook(g, installed);
              const end = async (kill: boolean) => {
                if (kill && !(await confirmDialog(`Force quit ${look.name}?`, 'It stops at once: unsaved work in it is lost.', 'Force quit', true))) return;
                try { await api.closeApps(cur.id, { pids: [g.pid], mode: kill ? 'kill' : 'close' }); } catch (e: any) { toasts.show(`Couldn’t end ${look.name}: ${e.message || e}`, 5000, 'critical'); }
              };
              return (
                <div key={g.pid} className="mon-app" onContextMenu={(e) => openMenu(e, [
                  { label: 'End task', icon: CircleStop, action: () => end(false) },
                  { label: 'Force quit…', danger: true, action: () => end(true) },
                ])}>
                  <AppIcon name={look.icon} label={look.name} size={20} />
                  <span className="mon-label">{look.name}</span>
                  <span className="k-weak">{g.windows ? `${g.windows} window${g.windows > 1 ? 's' : ''}` : 'in the background'}</span>
                  <span className="mon-num">{pct(g.cpu)}</span>
                  <span className="mon-num">{kib(g.rss_kb)}</span>
                  <IconButton size="sm" icon={CircleStop} label={`End ${look.name}`} onClick={() => end(false)} />
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
