// The monitor's Processes tab: every app and process in one table, grouped
// like Task Manager's (apps with windows, background processes, WebDE's
// own, other users'), sortable, searchable, and ended from here: a button,
// Delete, or the right-click menu.

import { useMemo, useState, type KeyboardEvent } from 'react';
import { ChevronDown, ChevronRight, CircleStop, Layers, SearchX, TriangleAlert } from 'lucide-react';
import { api, toasts, type App, type MonitorApp, type MonitorStats, type ProcessStat } from '@webde/client';
import { Button, Chip, DataTable, EmptyState, Icon, SearchField, Toolbar, type Column, type MenuItem, type RowGroup } from '@webde/kit';
import { AppIcon, confirmDialog, openMenu } from '../ui';
import { appLook, kib, pct, rate } from './data';

type SortKey = 'name' | 'pid' | 'session' | 'cpu' | 'mem' | 'io';

interface Line {
  key: string;
  name: string;
  icon?: string;
  /** What's shown on hover (the command line). */
  title?: string;
  pid: number | null;
  session: string;
  cpu: number;
  mem: number;
  io: number;
  /** An app: its session and root pid, and its processes. */
  app?: { session: string; pid: number; procs: ProcessStat[] };
  proc?: ProcessStat;
  /** Why it can't be ended here, if it can't. */
  locked?: string;
}

interface Group { key: string; label: string; lines: Line[] }

const NUMERIC: SortKey[] = ['pid', 'cpu', 'mem', 'io'];
const HEAT_CPU = 25;
const HEAT_IO = 50 * (1 << 20);

const sum = (ps: ProcessStat[], f: (p: ProcessStat) => number) => ps.reduce((a, p) => a + f(p), 0);

function procLine(p: ProcessStat, sessionName: string, name = p.name): Line {
  const locked = p.role ? 'This process belongs to WebDE. To stop it, end its session under Sessions.' : !p.mine ? 'This process belongs to another user.' : undefined;
  return { key: `p:${p.pid}:${p.start}`, name, title: p.cmd || undefined, pid: p.pid, session: sessionName, cpu: p.cpu, mem: p.rss_kb, io: p.io_bps, proc: p, locked };
}

function appLine(sid: string, sessionName: string, g: MonitorApp, procs: ProcessStat[], installed: App[]): Line {
  const look = appLook(g, installed);
  return {
    key: `a:${sid}:${g.pid}`, name: look.name, icon: look.icon, pid: g.pid, session: sessionName,
    cpu: sum(procs, (p) => p.cpu), mem: sum(procs, (p) => p.rss_kb), io: sum(procs, (p) => p.io_bps), app: { session: sid, pid: g.pid, procs },
  };
}

/** The table's groups, before searching and sorting. */
function grouped(s: MonitorStats, installed: App[], allUsers: boolean): Group[] {
  const names = new Map(s.sessions.map((x) => [x.id, x.name]));
  const apps: Line[] = [], background: Line[] = [], webde: Line[] = [], others: Line[] = [];
  const inApp = new Set<number>();
  for (const x of s.sessions) {
    for (const g of x.groups) {
      const procs = s.processes.filter((p) => p.session === x.id && p.app === g.pid);
      procs.forEach((p) => inApp.add(p.pid));
      (g.windows > 0 ? apps : background).push(appLine(x.id, x.name, g, procs, installed));
    }
  }
  for (const p of s.processes) {
    if (inApp.has(p.pid)) continue;
    const session = p.session ? names.get(p.session) || '' : '';
    if (p.role === 'server') webde.push(procLine(p, '', 'WebDE server'));
    else if (p.role === 'compositor') webde.push(procLine(p, session, `Session “${session}”`));
    else if (p.session || p.ppid === s.webde.pid) webde.push(procLine(p, session));
    else if (p.mine) background.push(procLine(p, ''));
    else if (allUsers) others.push(procLine(p, ''));
  }
  return [
    { key: 'apps', label: 'Apps', lines: apps },
    { key: 'background', label: 'Background processes', lines: background },
    { key: 'webde', label: 'WebDE', lines: webde },
    ...(allUsers ? [{ key: 'others', label: 'Other users’ processes', lines: others }] : []),
  ];
}

function matches(l: Line, q: string) {
  if (!q) return true;
  const hit = (p: ProcessStat) => p.name.toLowerCase().includes(q) || p.cmd.toLowerCase().includes(q) || String(p.pid) === q;
  return l.name.toLowerCase().includes(q) || (l.proc ? hit(l.proc) : !!l.app?.procs.some(hit));
}

function sorter(key: SortKey, dir: 1 | -1) {
  return (a: Line, b: Line) => {
    const v = (l: Line) => (key === 'name' ? l.name.toLowerCase() : key === 'session' ? l.session.toLowerCase() : key === 'pid' ? l.pid ?? 0 : l[key]);
    const x = v(a), y = v(b);
    return (x < y ? -1 : x > y ? 1 : 0) * dir || a.name.localeCompare(b.name);
  };
}

/** End (or force) what a line stands for. */
async function end(l: Line, kill: boolean) {
  if (l.locked) { toasts.show(l.locked); return; }
  if (kill && !(await confirmDialog(`Force quit ${l.name}?`, 'The app closes immediately and unsaved work is lost.', 'Force quit', true))) return;
  try {
    if (l.app) await api.closeApps(l.app.session, { pids: [l.app.pid], mode: kill ? 'kill' : 'close' });
    else if (l.proc) await api.endProcess(l.proc.pid, l.proc.start, kill);
  } catch (e: any) {
    toasts.show(`Couldn’t end ${l.name}: ${e.message || e}`, 5000, 'critical');
  }
}

interface Row { line: Line; child?: boolean }

export function Processes({ stats, installed, onSession }: { stats: MonitorStats; installed: App[]; onSession: (id: string) => void }) {
  const [query, setQuery] = useState('');
  const [allUsers, setAllUsers] = useState(false);
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'name', dir: 1 });
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const q = query.trim().toLowerCase();

  // The rows as shown: groups, their lines sorted, an app's processes
  // under it when it's open (or the search finds them).
  const groups = useMemo(() => grouped(stats, installed, allUsers), [stats, installed, allUsers]);
  const shown = useMemo(() => {
    const by = sorter(sort.key, sort.dir);
    return groups.map((g) => {
      const lines = g.lines.filter((l) => matches(l, q)).sort(by);
      const rows: Row[] = [];
      for (const l of lines) {
        rows.push({ line: l });
        if (l.app && (open.has(l.key) || (q && l.app.procs.length > 1))) {
          for (const p of [...l.app.procs].sort((a, b) => a.pid - b.pid)) rows.push({ line: procLine(p, l.session), child: true });
        }
      }
      return { g, rows, count: lines.length };
    });
  }, [groups, q, sort, open]);
  const lines = shown.flatMap((x) => x.rows.map((r) => r.line));
  const current = lines.find((l) => l.key === selected) || null;

  const toggle = (key: string) => setOpen((o) => { const n = new Set(o); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  const fold = (key: string, isOpen: boolean) => setFolded((f) => { const n = new Set(f); if (isOpen) n.delete(key); else n.add(key); return n; });
  const sortBy = (key: string) => setSort((s) => (s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key: key as SortKey, dir: NUMERIC.includes(key as SortKey) ? -1 : 1 }));

  const menu = (l: Line): MenuItem[] => {
    const sid = l.app?.session || l.proc?.session;
    return [
      { label: 'End task', icon: CircleStop, shortcut: 'Delete', disabled: !!l.locked, action: () => end(l, false) },
      { label: 'Force quit…', icon: TriangleAlert, danger: true, shortcut: 'Shift+Delete', disabled: !!l.locked, action: () => end(l, true) },
      ...(sid ? [{ separator: true }, { label: 'Show its session', icon: Layers, action: () => onSession(sid) }] : []),
    ];
  };

  // The table moves the selection and opens (Enter: an app's processes);
  // here, → and ← open and close an app, Delete ends.
  const onKey = (e: KeyboardEvent) => {
    if (current?.app && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      e.preventDefault();
      if ((e.key === 'ArrowRight') !== open.has(current.key)) toggle(current.key);
    } else if (current && e.key === 'Delete') { e.preventDefault(); end(current, e.shiftKey); }
  };

  const sys = stats.system;
  const memUsed = (sys.mem_total_kb - sys.mem_available_kb) / Math.max(1, sys.mem_total_kb);
  const diskBusy = Math.max(0, ...sys.disks.map((d) => d.busy ?? 0));
  const isOpen = (l: Line) => open.has(l.key) || (!!q && !!l.app && l.app.procs.length > 1);
  const columns: Column<Row>[] = [
    {
      id: 'name', label: 'Name', sortable: true, cellClass: (r) => (r.child ? 'mon-name mon-child' : 'mon-name'),
      value: ({ line: l }) => (
        <>
          {l.app
            ? <button type="button" className="mon-twist" tabIndex={-1} aria-label={isOpen(l) ? 'Hide its processes' : 'Show its processes'} onClick={(e) => { e.stopPropagation(); toggle(l.key); }}>
                <Icon icon={isOpen(l) ? ChevronDown : ChevronRight} size="sm" />
              </button>
            : <span className="mon-twist" />}
          {l.app && <AppIcon name={l.icon} label={l.name} size={16} />}
          <span className="mon-label">{l.name}</span>
          {l.app && l.app.procs.length > 1 && <span className="k-weak"> ({l.app.procs.length})</span>}
        </>
      ),
    },
    { id: 'pid', label: 'PID', align: 'end', width: '88px', sortable: true, cellClass: () => 'k-weak', value: (r) => r.line.pid ?? '' },
    { id: 'session', label: 'Session', width: '120px', sortable: true, cellClass: () => 'k-weak', value: (r) => r.line.session },
    { id: 'cpu', label: 'CPU', summary: pct(sys.cpu), align: 'end', width: '96px', sortable: true, heat: (r) => r.line.cpu / HEAT_CPU, value: (r) => pct(r.line.cpu) },
    { id: 'mem', label: 'Memory', summary: pct(memUsed * 100), align: 'end', width: '96px', sortable: true, heat: (r) => (r.line.mem / Math.max(1, sys.mem_total_kb)) * 8, value: (r) => kib(r.line.mem) },
    { id: 'io', label: 'Disk', summary: pct(diskBusy), align: 'end', width: '96px', sortable: true, heat: (r) => r.line.io / HEAT_IO, value: (r) => (r.line.proc && !r.line.proc.mine ? '' : rate(r.line.io)) },
  ];
  const tableGroups: RowGroup<Row>[] = shown.filter((x) => x.rows.length).map((x) => ({
    key: x.g.key, title: x.g.label, rows: x.rows, count: x.count, open: !folded.has(x.g.key), onToggle: (o) => fold(x.g.key, o),
  }));

  return (
    <div className="mon-page mon-processes">
      <Toolbar className="mon-toolbar" label="Processes"
        start={<>
          <SearchField value={query} onChange={setQuery} placeholder="Search by name or process ID" className="mon-search" onEnter={() => { if (lines[0]) setSelected(lines[0].key); }} />
          <Chip on={allUsers} onChange={setAllUsers}>Other users</Chip>
        </>}
        end={<Button disabled={!current || !!current.locked} title={current?.locked} onClick={() => current && end(current, false)}>End task</Button>} />
      <DataTable className="mon-table-wrap" label="Processes" columns={columns} groups={tableGroups} rowKey={(r) => r.line.key} rowTitle={(r) => r.line.title}
        sort={{ column: sort.key, dir: sort.dir === 1 ? 'asc' : 'desc' }} onSort={sortBy}
        selected={selected} onSelect={setSelected} onOpen={(k) => { const l = lines.find((x) => x.key === k); if (l?.app) toggle(k); }}
        onContextMenu={(k, at) => { const l = lines.find((x) => x.key === k); if (l) openMenu(at, menu(l)); }} onKeyDown={onKey}
        empty={q ? <EmptyState icon={SearchX} title={`No processes match “${query.trim()}”`}>You can search by name, command line or process ID.</EmptyState> : <span className="k-weak">Measuring…</span>} />
    </div>
  );
}
