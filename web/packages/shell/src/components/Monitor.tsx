// System monitor: the machine, WebDE, and each session (bandwidth to its
// tabs, CPU and memory of its compositor and apps). From /api/monitor.

import { useEffect, useRef, useState } from 'react';
import { manager } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { ArrowDown, ArrowUp, Smartphone } from 'lucide-react';
import { Icon } from '../kit';

interface SessionStat {
  id: string; name: string; state: string; mobile?: boolean;
  down_bps: number; up_bps: number; down_total: number; up_total: number;
  compositor: { pid: number; cpu: number; rss_kb: number } | null;
  apps: { cpu: number; rss_kb: number; processes: number };
  top: { name: string; cpu: number; rss_kb: number }[];
}
interface Stats {
  interval: number;
  system: {
    cpu: number; cores: number[]; ncpu: number; load: number[]; uptime: number;
    mem_total_kb: number; mem_available_kb: number; swap_total_kb: number; swap_free_kb: number;
    net_rx_bps: number; net_tx_bps: number;
    gpu: { busy: number; vram_used: number | null; vram_total: number | null } | null;
    temps: { cpu?: number; gpu?: number; disk?: number };
    disks: { mount: string; total: number; used: number }[];
    hostname: string;
  };
  webde: { pid: number; cpu: number; rss_kb: number; uptime: number; version: string; build: string; tabs: number };
  sessions: SessionStat[];
  top: { pid: number; name: string; cpu: number; rss_kb: number; webde: boolean }[];
}

const HISTORY = 60;

const bytes = (n: number) => (n < 1024 ? `${n.toFixed(0)} B` : n < 1 << 20 ? `${(n / 1024).toFixed(0)} KiB` : n < 1 << 30 ? `${(n / (1 << 20)).toFixed(1)} MiB` : `${(n / (1 << 30)).toFixed(1)} GiB`);
const kib = (k: number) => bytes(k * 1024);
const bits = (bps: number) => {
  const b = bps * 8;
  return b < 1e3 ? `${b.toFixed(0)} bit/s` : b < 1e6 ? `${(b / 1e3).toFixed(0)} kbit/s` : b < 1e9 ? `${(b / 1e6).toFixed(1)} Mbit/s` : `${(b / 1e9).toFixed(2)} Gbit/s`;
};
const dur = (s: number) => {
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
};
const pct = (v: number) => `${v.toFixed(v < 10 ? 1 : 0)}%`;

/** A small line chart: one or two series, scaled to `max` (or their peak). */
function Spark({ a, b, max, height = 44 }: { a: number[]; b?: number[]; max?: number; height?: number }) {
  const top = max ?? Math.max(1, ...a, ...(b || []));
  const path = (v: number[]) => {
    if (v.length < 2) return '';
    const step = 100 / (HISTORY - 1);
    const x0 = 100 - (v.length - 1) * step;
    return v.map((y, i) => `${i ? 'L' : 'M'}${(x0 + i * step).toFixed(2)},${(height - (Math.min(y, top) / top) * (height - 2) - 1).toFixed(2)}`).join('');
  };
  const pa = path(a), pb = b ? path(b) : '';
  return (
    <svg className="spark" viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" style={{ height }}>
      {pa && <path d={`${pa}L100,${height}L${100 - (a.length - 1) * (100 / (HISTORY - 1))},${height}Z`} className="spark-fill" />}
      {pa && <path d={pa} className="spark-line" vectorEffect="non-scaling-stroke" />}
      {pb && <path d={pb} className="spark-line b" vectorEffect="non-scaling-stroke" />}
    </svg>
  );
}

function Bar({ value, max, warn = 0.85 }: { value: number; max: number; warn?: number }) {
  const f = max > 0 ? Math.min(1, value / max) : 0;
  return <div className="mon-bar"><div className={f > warn ? 'hot' : ''} style={{ width: `${f * 100}%` }} /></div>;
}

export function Monitor() {
  useEmitter(manager);
  const [s, setS] = useState<Stats | null>(null);
  const [error, setError] = useState('');
  const hist = useRef<Record<string, number[]>>({});
  const push = (k: string, v: number) => {
    const h = (hist.current[k] ||= []);
    h.push(v);
    if (h.length > HISTORY) h.shift();
  };
  useEffect(() => {
    let alive = true, timer = 0;
    const tick = async () => {
      try {
        const r = await fetch('/api/monitor', { headers: { 'X-WebDE': '1' } });
        const d: Stats = await r.json();
        if (!alive) return;
        if (d.interval > 0) {
          push('cpu', d.system.cpu);
          push('mem', d.system.mem_total_kb - d.system.mem_available_kb);
          push('rx', d.system.net_rx_bps);
          push('tx', d.system.net_tx_bps);
          if (d.system.gpu) push('gpu', d.system.gpu.busy);
          for (const x of d.sessions) { push(`d:${x.id}`, x.down_bps); push(`u:${x.id}`, x.up_bps); }
        }
        setS(d);
        setError('');
      } catch (e: any) {
        if (alive) setError(String(e.message || e));
      }
      if (alive) timer = window.setTimeout(tick, document.hidden ? 5000 : 1500);
    };
    tick();
    return () => { alive = false; clearTimeout(timer); };
  }, []);
  if (!s) return <div className="sysmon"><p className="k-weak">{error || 'Measuring…'}</p></div>;
  const sys = s.system, h = hist.current;
  const memUsed = sys.mem_total_kb - sys.mem_available_kb;
  const swapUsed = sys.swap_total_kb - sys.swap_free_kb;
  const totalDown = s.sessions.reduce((a, x) => a + x.down_bps, 0);
  return (
    <div className="sysmon">
      <h2>{sys.hostname || 'This computer'} <small className="k-weak">up {dur(sys.uptime)} · load {sys.load.map((l) => l.toFixed(2)).join(' ')}</small></h2>
      <div className="mon-grid">
        <div className="k-panel k-padded mon-card">
          <div className="mon-head"><b>CPU</b><span>{pct(sys.cpu)}{sys.temps.cpu ? ` · ${sys.temps.cpu}°C` : ''}</span></div>
          <Spark a={h.cpu || []} max={100} />
          <div className="mon-cores">{sys.cores.map((c, i) => <div key={i} title={`CPU ${i}: ${pct(c)}`} style={{ height: `${Math.max(4, c)}%` }} />)}</div>
        </div>
        <div className="k-panel k-padded mon-card">
          <div className="mon-head"><b>Memory</b><span>{kib(memUsed)} / {kib(sys.mem_total_kb)}</span></div>
          <Spark a={h.mem || []} max={sys.mem_total_kb} />
          {sys.swap_total_kb > 0 && <div className="mon-sub"><span>Swap {kib(swapUsed)} / {kib(sys.swap_total_kb)}</span><Bar value={swapUsed} max={sys.swap_total_kb} /></div>}
        </div>
        {sys.gpu && (
          <div className="k-panel k-padded mon-card">
            <div className="mon-head"><b>GPU</b><span>{sys.gpu.busy}%{sys.temps.gpu ? ` · ${sys.temps.gpu}°C` : ''}</span></div>
            <Spark a={h.gpu || []} max={100} />
            {sys.gpu.vram_total ? <div className="mon-sub"><span>VRAM {bytes(sys.gpu.vram_used || 0)} / {bytes(sys.gpu.vram_total)}</span><Bar value={sys.gpu.vram_used || 0} max={sys.gpu.vram_total} /></div> : null}
          </div>
        )}
        <div className="k-panel k-padded mon-card">
          <div className="mon-head"><b>Network</b><span className="mon-net"><Icon icon={ArrowDown} size="sm" />{bits(sys.net_rx_bps)}<Icon icon={ArrowUp} size="sm" className="b" />{bits(sys.net_tx_bps)}</span></div>
          <Spark a={h.rx || []} b={h.tx || []} />
          <div className="mon-sub k-weak">WebDE sends {bits(totalDown)} to {s.webde.tabs} tab{s.webde.tabs === 1 ? '' : 's'}</div>
        </div>
      </div>

      <h3>Sessions</h3>
      <div className="mon-sessions">
        {!s.sessions.length && <p className="k-weak">No sessions are running.</p>}
        {s.sessions.map((x) => {
          const here = manager.sessions.has(x.id);
          const cpu = (x.compositor?.cpu || 0) + x.apps.cpu;
          return (
            <div key={x.id} className="k-panel k-padded mon-session">
              <div className="mon-head">
                <b className="mon-name">{x.mobile && <Icon icon={Smartphone} size="sm" />}{x.name}</b>
                <span className="k-weak">{x.state}{here ? ' · in this tab' : ''}</span>
              </div>
              <div className="mon-row">
                <div className="mon-stat"><small>To the browser</small><b>{bits(x.down_bps)}</b></div>
                <div className="mon-stat"><small>From the browser</small><b>{bits(x.up_bps)}</b></div>
                <div className="mon-stat"><small>CPU</small><b>{pct(cpu)}</b></div>
                <div className="mon-stat"><small>Memory</small><b>{kib((x.compositor?.rss_kb || 0) + x.apps.rss_kb)}</b></div>
              </div>
              <Spark a={h[`d:${x.id}`] || []} b={h[`u:${x.id}`] || []} height={34} />
              <div className="mon-detail k-weak">
                Compositor {pct(x.compositor?.cpu || 0)}, {kib(x.compositor?.rss_kb || 0)} · apps {pct(x.apps.cpu)}, {kib(x.apps.rss_kb)} in {x.apps.processes} processes
                · sent {bytes(x.down_total)} in all
              </div>
              {x.top.length > 0 && (
                <table className="mon-table">
                  <tbody>{x.top.map((t) => <tr key={t.name}><td>{t.name}</td><td>{pct(t.cpu)}</td><td>{kib(t.rss_kb)}</td></tr>)}</tbody>
                </table>
              )}
            </div>
          );
        })}
      </div>

      <h3>WebDE</h3>
      <div className="k-panel k-padded mon-row">
        <div className="mon-stat"><small>Server CPU</small><b>{pct(s.webde.cpu)}</b></div>
        <div className="mon-stat"><small>Server memory</small><b>{kib(s.webde.rss_kb)}</b></div>
        <div className="mon-stat"><small>Running for</small><b>{dur(s.webde.uptime)}</b></div>
        <div className="mon-stat"><small>Version</small><b>{s.webde.version}</b></div>
      </div>

      {sys.disks.length > 0 && <>
        <h3>Disks</h3>
        <div className="k-panel k-padded">
          {sys.disks.map((d) => (
            <div key={d.mount} className="mon-sub"><span>{d.mount} <small className="k-weak">{bytes(d.used)} / {bytes(d.total)}</small></span><Bar value={d.used} max={d.total} warn={0.9} /></div>
          ))}
        </div>
      </>}

      <h3>Busiest processes</h3>
      <table className="k-panel k-padded mon-table wide">
        <thead><tr><th>Process</th><th>CPU</th><th>Memory</th></tr></thead>
        <tbody>{s.top.map((t) => (
          <tr key={t.pid}><td>{t.name} <small className="k-weak">{t.pid}{t.webde ? ' · WebDE' : ''}</small></td><td>{pct(t.cpu)}</td><td>{kib(t.rss_kb)}</td></tr>
        ))}</tbody>
      </table>
    </div>
  );
}
