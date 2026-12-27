// The system monitor, after Windows' Task Manager: Processes (every app
// and process, ended from here), Performance (the machine's resources over
// the last minute) and Sessions (each desktop session and what it sends to
// browsers). Its numbers come from /api/monitor (data.ts). Loaded when it's
// first opened.

import { useEffect, useState } from 'react';
import { Activity, Layers, ListTree, TriangleAlert } from 'lucide-react';
import { EmptyState, NavList, SidebarLayout, type LucideIcon } from '@webde/kit';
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

/** `at`: opened at one resource (its id in Performance), at that time. */
export default function Monitor({ resource: asked, at }: { resource?: string; at?: number }) {
  const { stats, error, hist } = useMonitor();
  const installed = useInstalledApps();
  const [page, setPage] = useState<Page>('processes');
  const [resource, setResource] = useState('cpu');
  const [session, setSession] = useState<string | null>(null);
  useEffect(() => {
    if (!asked) return;
    setResource(asked);
    setPage('performance');
  }, [asked, at]);
  return (
    <SidebarLayout className="sysmon" bodyClassName="mon-main"
      sidebar={<NavList className="mon-nav" label="System monitor" items={PAGES} value={page} onChange={(id) => setPage(id as Page)}
        footer={stats && <span title={`Up for ${dur(stats.system.uptime)}`}>{stats.system.hostname}</span>} />}>
        {!stats ? (error ? <EmptyState icon={TriangleAlert} tone="critical" title="Couldn’t load the system statistics">{error}</EmptyState> : <p className="k-weak mon-empty">Measuring…</p>)
          : page === 'processes' ? <Processes stats={stats} installed={installed} onSession={(id) => { setSession(id); setPage('sessions'); }} />
          : page === 'performance' ? <Performance stats={stats} hist={hist} picked={resource} onPick={setResource} />
          : <Sessions stats={stats} hist={hist} installed={installed} picked={session} onPick={setSession} />}
        {stats && error && <div className="mon-stale k-weak">Not updating: {error}</div>}
    </SidebarLayout>
  );
}
