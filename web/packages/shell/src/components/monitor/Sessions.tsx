// The monitor's Sessions tab, after Task Manager's Users: each session with
// what it sends to browsers and what it uses; the one picked below, with a
// graph, its apps, and ways to open it, end it or end its apps.

import { CircleStop, ExternalLink, Power, Smartphone } from 'lucide-react';
import { api, manager, toasts, type App, type MonitorSession, type MonitorStats } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Badge, Button, DataTable, EmptyState, Graph, Icon, IconButton, Stats, type Column, type MenuItem } from '@webde/kit';
import { AppIcon, confirmDialog, openMenu } from '../ui';
import { appLook, bits, bytes, HISTORY, kib, pct, type History } from './data';
import { viewerDetail, viewerName } from '../bar/Sessions';

const HEAT_CPU = 25;

async function endSession(x: MonitorSession) {
  if (await confirmDialog(`End “${x.name}”?`, 'All apps in this session close, on every device that shows it.', 'End session', true)) manager.end(x.id);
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
    { label: manager.activeId === x.id ? 'Open in this tab' : 'Open in this tab', icon: ExternalLink, disabled: manager.activeId === x.id, action: () => openHere(x) },
    { separator: true },
    { label: 'End session…', icon: Power, danger: true, action: () => endSession(x) },
  ];
  if (!list.length) return <div className="mon-page"><EmptyState icon={Power} title="No sessions are running">To start a session, use the sessions button in the bar.</EmptyState></div>;
  // Where it's open, by device: this browser's tabs together.
  const where = (x: MonitorSession) => [...new Set(x.viewers.map((v) => (v.this_device && v.kind !== 'kiosk' ? 'in this browser' : `on ${viewerName(v)}`)))].join(' and ');
  const status = (x: MonitorSession) => (x.state !== 'running' ? 'Starting' : x.responding === false ? 'Not responding' : x.viewers.length ? `Open ${where(x)}` : 'Not open');
  const columns: Column<MonitorSession>[] = [
    { id: 'name', label: 'Session', cellClass: () => 'mon-name',
      value: (x) => <>{x.mobile && <Icon icon={Smartphone} size="sm" />}<span className="mon-label">{x.name}</span>{manager.activeId === x.id && <Badge>This tab</Badge>}</> },
    { id: 'status', label: 'Status', cellClass: (x) => (x.responding === false ? 'mon-bad' : 'k-weak'), value: status },
    { id: 'down', label: 'To browsers', align: 'end', value: (x) => bits(x.down_bps) },
    { id: 'up', label: 'From browsers', align: 'end', value: (x) => bits(x.up_bps) },
    { id: 'cpu', label: 'CPU', align: 'end', heat: (x) => used(x).cpu / HEAT_CPU, value: (x) => pct(used(x).cpu) },
    { id: 'mem', label: 'Memory', align: 'end', value: (x) => kib(used(x).mem) },
  ];
  return (
    <div className="mon-page mon-sessions">
      <DataTable className="mon-table-wrap mon-sessions-table" label="Sessions" layout="auto" columns={columns} rows={list} rowKey={(x) => x.id}
        selected={cur?.id} onSelect={onPick} onOpen={(id) => { const x = list.find((y) => y.id === id); if (x) openHere(x); }}
        onContextMenu={(id, at) => { const x = list.find((y) => y.id === id); if (x) openMenu(at, menu(x)); }}
        onKeyDown={(e) => { if (e.key === 'Delete' && cur) { e.preventDefault(); endSession(cur); } }} />
      {cur && (
        <div className="mon-session">
          <div className="mon-detail-head">
            <h2>{cur.name}</h2>
            <span className="mon-grow" />
            <Button disabled={manager.activeId === cur.id} onClick={() => openHere(cur)}>{manager.activeId === cur.id ? 'In this tab' : 'Open in this tab'}</Button>
            <Button variant="danger" onClick={() => endSession(cur)}>End session…</Button>
          </div>
          <div className="mon-graph-head k-weak"><span>Data to and from browsers, last minute</span><span>{bytes(cur.down_total)} sent in total</span></div>
          <Graph series={[{ values: hist[`d:${cur.id}`] || [] }, { values: hist[`u:${cur.id}`] || [], tone: 'second' }]} length={HISTORY} height={90} grid label="To and from browsers" />
          <div className="mon-legend"><span className="mon-key" />To browsers <span className="mon-key second" />From browsers</div>
          <Stats look="plain" className="mon-details" items={[
            { label: 'Compositor', value: `${pct(cur.compositor?.cpu || 0)}, ${kib(cur.compositor?.rss_kb || 0)}` },
            { label: 'Apps', value: `${pct(cur.apps.cpu)}, ${kib(cur.apps.rss_kb)}` },
            { label: 'Processes', value: cur.apps.processes + (cur.compositor ? 1 : 0) },
          ]} />
          <h3>Open on</h3>
          {cur.viewers.length ? <ul className="mon-viewers">{cur.viewers.map((v, i) => <li key={i}>{viewerDetail(v)}</li>)}</ul> : <p className="k-weak">This session isn’t open on any device. Its apps keep running.</p>}
          <h3>Apps</h3>
          {!cur.groups.length && <p className="k-weak">No apps are running in this session.</p>}
          <div className="mon-apps">
            {[...cur.groups].sort((a, b) => b.cpu - a.cpu || b.rss_kb - a.rss_kb).map((g) => {
              const look = appLook(g, installed);
              const end = async (kill: boolean) => {
                if (kill && !(await confirmDialog(`Force quit ${look.name}?`, 'The app closes immediately and unsaved work is lost.', 'Force quit', true))) return;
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
