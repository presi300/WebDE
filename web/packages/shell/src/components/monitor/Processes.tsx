// The monitor's Processes tab: every app and process in one table, grouped
// like Task Manager's (apps with windows, background processes, WebDE's
// own, other users'), sortable, searchable, and ended from here: a button,
// Delete, or the right-click menu.

import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { ChevronDown, ChevronRight, CircleStop, Layers, SearchX, TriangleAlert } from 'lucide-react';
import { api, toasts, type App, type MonitorApp, type MonitorStats, type ProcessStat } from '@webde/client';
import { Button, Chip, EmptyState, Icon, scrollToShow, SearchField, SortHeader, type MenuItem } from '../../kit';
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
  const locked = p.role ? 'Part of WebDE: end its session instead (Sessions).' : !p.mine ? 'Another user’s process.' : undefined;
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
  if (kill && !(await confirmDialog(`Force quit ${l.name}?`, 'It stops at once: unsaved work in it is lost.', 'Force quit', true))) return;
  try {
    if (l.app) await api.closeApps(l.app.session, { pids: [l.app.pid], mode: kill ? 'kill' : 'close' });
    else if (l.proc) await api.endProcess(l.proc.pid, l.proc.start, kill);
  } catch (e: any) {
    toasts.show(`Couldn’t end ${l.name}: ${e.message || e}`, 5000, 'critical');
  }
}

export function Processes({ stats, installed, onSession }: { stats: MonitorStats; installed: App[]; onSession: (id: string) => void }) {
  const [query, setQuery] = useState('');
  const [allUsers, setAllUsers] = useState(false);
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'name', dir: 1 });
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const tableRef = useRef<HTMLDivElement>(null);
  const q = query.trim().toLowerCase();

  // The rows as shown: groups, their lines sorted, an app's processes
  // under it when it's open (or the search finds them).
  const groups = useMemo(() => grouped(stats, installed, allUsers), [stats, installed, allUsers]);
  const rows = useMemo(() => {
    const out: ({ group: Group; count: number } | { line: Line; child?: boolean })[] = [];
    const by = sorter(sort.key, sort.dir);
    for (const g of groups) {
      const lines = g.lines.filter((l) => matches(l, q)).sort(by);
      if (!lines.length) continue;
      out.push({ group: g, count: lines.length });
      for (const l of lines) {
        out.push({ line: l });
        if (l.app && (open.has(l.key) || (q && l.app.procs.length > 1))) {
          for (const p of [...l.app.procs].sort((a, b) => a.pid - b.pid)) out.push({ line: procLine(p, l.session), child: true });
        }
      }
    }
    return out;
  }, [groups, q, sort, open]);
  const lines = rows.flatMap((r) => ('line' in r ? [r.line] : []));
  const current = lines.find((l) => l.key === selected) || null;

  useEffect(() => {
    scrollToShow(tableRef.current, tableRef.current?.querySelector('tr.k-on'));
  }, [selected]);

  const toggle = (key: string) => setOpen((o) => { const n = new Set(o); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  const sortBy = (key: SortKey) => setSort((s) => (s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key, dir: NUMERIC.includes(key) ? -1 : 1 }));
  const sorted = (key: SortKey) => (sort.key === key ? (sort.dir === 1 ? 'asc' : 'desc') : null);

  const menu = (l: Line): MenuItem[] => {
    const sid = l.app?.session || l.proc?.session;
    return [
      { label: 'End task', icon: CircleStop, shortcut: 'Delete', disabled: !!l.locked, action: () => end(l, false) },
      { label: 'Force quit…', icon: TriangleAlert, danger: true, shortcut: 'Shift+Delete', disabled: !!l.locked, action: () => end(l, true) },
      ...(sid ? [{ separator: true }, { label: 'Show its session', icon: Layers, action: () => onSession(sid) }] : []),
    ];
  };

  const onKey = (e: KeyboardEvent) => {
    const i = lines.findIndex((l) => l.key === selected);
    const go = (n: number) => { e.preventDefault(); const l = lines[Math.max(0, Math.min(lines.length - 1, n))]; if (l) setSelected(l.key); };
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i < 0 ? 0 : i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(lines.length - 1);
    else if (current?.app && (e.key === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'Enter')) {
      e.preventDefault();
      if ((e.key === 'ArrowRight') !== open.has(current.key) || e.key === 'Enter') toggle(current.key);
    } else if (current && e.key === 'Delete') { e.preventDefault(); end(current, e.shiftKey); }
  };

  const sys = stats.system;
  const memUsed = (sys.mem_total_kb - sys.mem_available_kb) / Math.max(1, sys.mem_total_kb);
  const diskBusy = Math.max(0, ...sys.disks.map((d) => d.busy ?? 0));
  const heat = (v: number): CSSProperties => ({ '--heat': Math.min(1, v) } as CSSProperties);

  return (
    <div className="mon-page mon-processes">
      <div className="mon-toolbar">
        <SearchField value={query} onChange={setQuery} placeholder="Search by name or PID" className="mon-search" onEnter={() => { if (lines[0]) setSelected(lines[0].key); }} />
        <Chip on={allUsers} onChange={setAllUsers}>Other users</Chip>
        <span className="mon-grow" />
        <Button disabled={!current || !!current.locked} title={current?.locked} onClick={() => current && end(current, false)}>End task</Button>
      </div>
      <div className="mon-table-wrap" ref={tableRef} tabIndex={0} onKeyDown={onKey} aria-label="Processes">
        <table className="k-table mon-table">
          <colgroup><col /><col className="mon-c-pid" /><col className="mon-c-session" /><col className="mon-c-num" /><col className="mon-c-num" /><col className="mon-c-num" /></colgroup>
          <thead><tr>
            <SortHeader label="Name" sorted={sorted('name')} onSort={() => sortBy('name')} />
            <SortHeader label="PID" align="end" sorted={sorted('pid')} onSort={() => sortBy('pid')} />
            <SortHeader label="Session" sorted={sorted('session')} onSort={() => sortBy('session')} />
            <SortHeader label="CPU" sub={pct(sys.cpu)} align="end" sorted={sorted('cpu')} onSort={() => sortBy('cpu')} />
            <SortHeader label="Memory" sub={pct(memUsed * 100)} align="end" sorted={sorted('mem')} onSort={() => sortBy('mem')} />
            <SortHeader label="Disk" sub={pct(diskBusy)} align="end" sorted={sorted('io')} onSort={() => sortBy('io')} />
          </tr></thead>
          <tbody>
            {rows.map((r) => {
              if ('group' in r) return <tr key={`g:${r.group.key}`} className="k-table-group"><td colSpan={6}>{r.group.label} ({r.count})</td></tr>;
              const l = r.line;
              const isOpen = open.has(l.key) || (!!q && !!l.app && l.app.procs.length > 1);
              return (
                <tr key={l.key} className={l.key === selected ? 'k-on' : undefined} data-key={l.key} title={l.title}
                  onClick={() => setSelected(l.key)} onDoubleClick={() => l.app && toggle(l.key)}
                  onContextMenu={(e) => { setSelected(l.key); openMenu(e, menu(l)); }}>
                  <td className={r.child ? 'mon-name mon-child' : 'mon-name'}>
                    {l.app
                      ? <button type="button" className="mon-twist" tabIndex={-1} aria-label={isOpen ? 'Hide its processes' : 'Show its processes'} onClick={(e) => { e.stopPropagation(); toggle(l.key); }}>
                          <Icon icon={isOpen ? ChevronDown : ChevronRight} size="sm" />
                        </button>
                      : <span className="mon-twist" />}
                    {l.app && <AppIcon name={l.icon} label={l.name} size={16} />}
                    <span className="mon-label">{l.name}</span>
                    {l.app && l.app.procs.length > 1 && <span className="k-weak"> ({l.app.procs.length})</span>}
                  </td>
                  <td className="k-end k-weak">{l.pid ?? ''}</td>
                  <td className="k-weak">{l.session}</td>
                  <td className="k-end k-heat" style={heat(l.cpu / HEAT_CPU)}>{pct(l.cpu)}</td>
                  <td className="k-end k-heat" style={heat((l.mem / Math.max(1, sys.mem_total_kb)) * 8)}>{kib(l.mem)}</td>
                  <td className="k-end k-heat" style={heat(l.io / HEAT_IO)}>{l.proc && !l.proc.mine ? '' : rate(l.io)}</td>
                </tr>
              );
            })}
            {!lines.length && <tr><td colSpan={6}>{q ? <EmptyState icon={SearchX} title={`Nothing is called “${query.trim()}”`}>Search matches names, command lines and process IDs.</EmptyState> : <span className="k-weak">Measuring…</span>}</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}
