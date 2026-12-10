// The monitor's Performance tab, after Task Manager's: the machine's
// resources down the side, each with a small graph of the last minute;
// the one picked in large, with its details.

import type { ReactNode } from 'react';
import type { MonitorStats } from '@webde/client';
import { Graph, type Series } from '../../kit';
import { bits, bytes, dur, HISTORY, kib, pct, rate, type History } from './data';

interface Resource {
  id: string;
  name: string;
  /** Under the name in the list. */
  summary: string;
  /** What the graphs show, and their scale (none: their peak). */
  series: Series[];
  max?: number;
  /** Above the large graph. */
  title: string;
  subtitle?: string;
  scale: string;
  details: [string, ReactNode][];
  extra?: ReactNode;
}

const h = (hist: History, k: string) => hist[k] || [];

function resources(s: MonitorStats, hist: History): Resource[] {
  const sys = s.system;
  const memUsed = sys.mem_total_kb - sys.mem_available_kb;
  const swapUsed = sys.swap_total_kb - sys.swap_free_kb;
  const out: Resource[] = [
    {
      id: 'cpu', name: 'CPU', summary: `${pct(sys.cpu)}${sys.mhz ? `  ${(sys.mhz / 1000).toFixed(2)} GHz` : ''}`,
      series: [{ values: h(hist, 'cpu') }], max: 100, title: 'CPU', subtitle: sys.cpu_model, scale: '% use',
      details: [
        ['Use', pct(sys.cpu)], ['Speed', sys.mhz ? `${(sys.mhz / 1000).toFixed(2)} GHz` : '—'],
        ['Processes', sys.processes], ['Threads', sys.threads], ['Cores', sys.ncpu],
        ['Load (1, 5, 15 min)', sys.load.map((l) => l.toFixed(2)).join('  ')],
        ['Up for', dur(sys.uptime)], ...(sys.temps.cpu ? [['Temperature', `${sys.temps.cpu} °C`] as [string, ReactNode]] : []),
      ],
      extra: (
        <div className="mon-cores" style={{ gridTemplateColumns: `repeat(${Math.min(8, Math.max(2, Math.ceil(Math.sqrt(sys.cores.length * 2))))}, 1fr)` }}>
          {sys.cores.map((c, i) => <div key={i} title={`CPU ${i}: ${pct(c)}`}><Graph series={[{ values: h(hist, `core:${i}`) }]} length={HISTORY} max={100} height={36} label={`CPU ${i}`} /></div>)}
        </div>
      ),
    },
    {
      id: 'mem', name: 'Memory', summary: `${kib(memUsed)} of ${kib(sys.mem_total_kb)} (${pct((memUsed / Math.max(1, sys.mem_total_kb)) * 100)})`,
      series: [{ values: h(hist, 'mem') }], max: sys.mem_total_kb, title: 'Memory', subtitle: `${kib(sys.mem_total_kb)} in all`, scale: kib(sys.mem_total_kb),
      details: [
        ['In use', kib(memUsed)], ['Available', kib(sys.mem_available_kb)], ['Cached', kib(sys.mem_cached_kb)],
        ...(sys.swap_total_kb ? [['Swap', `${kib(swapUsed)} of ${kib(sys.swap_total_kb)}`] as [string, ReactNode]] : []),
      ],
      extra: (
        <div className="mon-composition" title="In use, cached, free">
          <div className="mon-used" style={{ flex: Math.max(0, memUsed - sys.mem_cached_kb) }} />
          <div className="mon-cached" style={{ flex: Math.min(sys.mem_cached_kb, memUsed) }} />
          <div style={{ flex: sys.mem_available_kb }} />
        </div>
      ),
    },
  ];
  for (const d of sys.disks) {
    const label = d.mounts.map((m) => m.mount).join(', ');
    out.push({
      id: `disk:${d.name}`, name: `Disk ${d.name}`, summary: [label || 'Not mounted', d.busy === null ? '' : pct(d.busy)].filter(Boolean).join(' · '),
      series: [{ values: h(hist, `disk:${d.name}`) }], max: 100,
      title: `Disk ${d.name}`, subtitle: [d.model, d.size ? bytes(d.size) : '', d.ssd ? 'SSD' : '', d.removable ? 'removable' : ''].filter(Boolean).join(' · '), scale: '% active',
      details: [['Active time', d.busy === null ? '—' : pct(d.busy)], ['Read', rate(d.read_bps)], ['Write', rate(d.write_bps)]],
      extra: (
        <>
          <Graph series={[{ values: h(hist, `dr:${d.name}`) }, { values: h(hist, `dw:${d.name}`), tone: 'second' }]} length={HISTORY} height={70} label="Read and written" />
          <div className="mon-legend"><span className="mon-key" />Read <span className="mon-key second" />Write</div>
          {d.mounts.map((m) => (
            <div key={m.mount} className="mon-mount">
              <span>{m.mount} <small className="k-weak">{m.fs}</small></span>
              <span className="k-weak">{bytes(m.total - m.used)} free of {bytes(m.total)}</span>
              <div className="mon-bar"><div className={m.used / m.total > 0.9 ? 'hot' : ''} style={{ width: `${(m.used / Math.max(1, m.total)) * 100}%` }} /></div>
            </div>
          ))}
        </>
      ),
    });
  }
  out.push({
    id: 'net', name: 'Network', summary: `↓ ${bits(sys.net_rx_bps)}  ↑ ${bits(sys.net_tx_bps)}`,
    series: [{ values: h(hist, 'rx') }, { values: h(hist, 'tx'), tone: 'second' }], title: 'Network', subtitle: 'All network connections', scale: 'peak of the last minute',
    details: [['Receiving', bits(sys.net_rx_bps)], ['Sending', bits(sys.net_tx_bps)]],
    extra: <div className="mon-legend"><span className="mon-key" />Received <span className="mon-key second" />Sent</div>,
  });
  if (sys.gpu) {
    const g = sys.gpu;
    out.push({
      id: 'gpu', name: 'GPU', summary: `${g.busy}%${sys.temps.gpu ? `  ${sys.temps.gpu} °C` : ''}`,
      series: [{ values: h(hist, 'gpu') }], max: 100, title: 'GPU', subtitle: g.driver || '', scale: '% use',
      details: [
        ['Use', `${g.busy}%`],
        ...(g.vram_total ? [['Video memory', `${bytes(g.vram_used || 0)} of ${bytes(g.vram_total)}`] as [string, ReactNode]] : []),
        ...(sys.temps.gpu ? [['Temperature', `${sys.temps.gpu} °C`] as [string, ReactNode]] : []),
      ],
    });
  }
  const down = s.sessions.reduce((a, x) => a + x.down_bps, 0), up = s.sessions.reduce((a, x) => a + x.up_bps, 0);
  out.push({
    id: 'webde', name: 'WebDE', summary: `↓ ${bits(down)} to ${s.webde.tabs} tab${s.webde.tabs === 1 ? '' : 's'}`,
    series: [{ values: h(hist, 'webde:down') }, { values: h(hist, 'webde:up'), tone: 'second' }], title: 'WebDE', subtitle: `Version ${s.webde.version}`, scale: 'peak of the last minute',
    details: [
      ['Sent to browsers', bits(down)], ['From browsers', bits(up)], ['Tabs connected', s.webde.tabs], ['Sessions', s.sessions.length],
      ['Server CPU', pct(s.webde.cpu)], ['Server memory', kib(s.webde.rss_kb)], ['Running for', dur(s.webde.uptime)],
    ],
    extra: <div className="mon-legend"><span className="mon-key" />To browsers <span className="mon-key second" />From browsers</div>,
  });
  return out;
}

export function Performance({ stats, hist, picked, onPick }: { stats: MonitorStats; hist: History; picked: string; onPick: (id: string) => void }) {
  const list = resources(stats, hist);
  const r = list.find((x) => x.id === picked) || list[0];
  return (
    <div className="mon-page mon-performance">
      <div className="mon-resources" role="listbox" aria-label="Resources"
        onKeyDown={(e) => {
          const i = list.indexOf(r);
          const n = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? i - 1 : -2;
          if (n === -2) return;
          e.preventDefault();
          const next = list[Math.max(0, Math.min(list.length - 1, n))];
          onPick(next.id);
          (e.currentTarget.querySelector(`[data-id="${CSS.escape(next.id)}"]`) as HTMLElement | null)?.focus();
        }}>
        {list.map((x) => (
          <button key={x.id} type="button" role="option" data-id={x.id} aria-selected={x === r} tabIndex={x === r ? 0 : -1}
            className={x === r ? 'mon-resource k-on' : 'mon-resource'} onClick={() => onPick(x.id)}>
            <Graph series={x.series} length={HISTORY} max={x.max} height={34} label={x.name} className="mon-thumb" />
            <span className="mon-resource-text"><b>{x.name}</b><small>{x.summary}</small></span>
          </button>
        ))}
      </div>
      <div className="mon-detail">
        <div className="mon-detail-head">
          <h2>{r.title}</h2>
          {r.subtitle && <span className="k-weak">{r.subtitle}</span>}
        </div>
        <div className="mon-graph-head k-weak"><span>{r.scale}</span><span>last minute</span></div>
        <Graph series={r.series} length={HISTORY} max={r.max} height={180} grid label={`${r.title}, the last minute`} className="mon-big" />
        {r.extra}
        <dl className="mon-details">
          {r.details.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
        </dl>
      </div>
    </div>
  );
}
