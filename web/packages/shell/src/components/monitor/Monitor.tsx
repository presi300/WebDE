// The system monitor, after Windows' Task Manager: Processes (every app
// and process, ended from here), Performance (the machine's resources over
// the last minute) and Sessions (each desktop session and what it sends to
// browsers). Its numbers come from /api/monitor (data.ts). Loaded when it's
// first opened.

import { useState } from 'react';
import { Activity, Layers, ListTree, TriangleAlert } from 'lucide-react';
import { EmptyState, Icon, type LucideIcon } from '../../kit';
import { Processes } from './Processes';
import { Performance } from './Performance';
import { Sessions } from './Sessions';
import { dur, useInstalledApps, useMonitor } from './data';
import './monitor.css';

type Page = 'processes' | 'performance' | 'sessions';

const PAGES: { id: Page; label: string; icon: LucideIcon }[] = [
  { id: 'processes', label: 'Processes', icon: ListTree },
  { id: 'performance', label: 'Performance', icon: Activity },
  { id: 'sessions', label: 'Sessions', icon: Layers },
];

export default function Monitor() {
  const { stats, error, hist } = useMonitor();
  const installed = useInstalledApps();
  const [page, setPage] = useState<Page>('processes');
  const [resource, setResource] = useState('cpu');
  const [session, setSession] = useState<string | null>(null);
  return (
    <div className="sysmon">
      <nav className="mon-nav" aria-label="System monitor">
        {PAGES.map((p) => (
          <button key={p.id} type="button" className={page === p.id ? 'mon-nav-item k-on' : 'mon-nav-item'} aria-current={page === p.id ? 'page' : undefined} onClick={() => setPage(p.id)}>
            <Icon icon={p.icon} /><span>{p.label}</span>
          </button>
        ))}
        {stats && <small className="mon-host k-weak" title={`Up for ${dur(stats.system.uptime)}`}>{stats.system.hostname}</small>}
      </nav>
      <main className="mon-main">
        {!stats ? (error ? <EmptyState icon={TriangleAlert} tone="critical" title="Couldn’t read the system’s numbers">{error}</EmptyState> : <p className="k-weak mon-empty">Measuring…</p>)
          : page === 'processes' ? <Processes stats={stats} installed={installed} onSession={(id) => { setSession(id); setPage('sessions'); }} />
          : page === 'performance' ? <Performance stats={stats} hist={hist} picked={resource} onPick={setResource} />
          : <Sessions stats={stats} hist={hist} installed={installed} picked={session} onPick={setSession} />}
        {stats && error && <div className="mon-stale k-weak">Not updating: {error}</div>}
      </main>
    </div>
  );
}
