// Widgets of the machine and the stream: its resources, its drives, and how
// this session arrives.

import { useEffect, useState, type CSSProperties } from 'react';
import { Activity, ArrowDownUp, Cpu, Gpu, HardDrive, MemoryStick } from 'lucide-react';
import type { MonitorDisk, MonitorStats, Session } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, Chip, cls, Graph, Icon, StatusDot, Tabs, type LucideIcon } from '@webde/kit';
import { appLook, bytes, HISTORY, kib, pct, rate, useInstalledApps, useMonitor, type History } from '../monitor/data';
import { slowNow, slowShort } from '../Slowdown';
import { AppIcon } from '../ui';
import { openMonitor } from '../WebApps';
import type { WidgetProps } from './model';
import { Row } from './parts';

/** Behind a full-screen window nobody sees them: they don't ask. */
const every = (s: Session | null, seconds: number, over: boolean) => (s?.fullscreenShown && !over ? 0 : seconds * 1000);

// ------------------------------------------------------------ the machine

/** What tells the resources' graphs apart, besides their names. */
const TONES: Record<string, string> = { mem: '#b18cff', disk: '#3fbf95', net: '#ff8a65', gpu: '#5ec4ff' };
const tone = (key: string) => (TONES[key] ? { '--accent': TONES[key] } as CSSProperties : undefined);

interface Resource { key: string; opens: string; name: string; icon: LucideIcon; value: string; detail: string; values: number[]; max?: number }

const busiest = (disks: MonitorDisk[]) => disks.reduce<MonitorDisk | undefined>((a, d) => (!a || (d.busy ?? 0) > (a.busy ?? 0) ? d : a), undefined);

function resources({ system: y }: MonitorStats, hist: History, show: string[]): Resource[] {
  const used = y.mem_total_kb - y.mem_available_kb, disk = busiest(y.disks);
  const all: (Resource | null)[] = [
    { key: 'cpu', opens: 'cpu', name: 'CPU', icon: Cpu, value: pct(y.cpu), detail: `${y.mhz ? `${(y.mhz / 1000).toFixed(1)} GHz, ` : ''}${y.ncpu} cores`, values: hist.cpu ?? [], max: 100 },
    { key: 'mem', opens: 'mem', name: 'Memory', icon: MemoryStick, value: pct((used / Math.max(1, y.mem_total_kb)) * 100), detail: `${kib(used)} of ${kib(y.mem_total_kb)}`, values: hist.mem ?? [], max: y.mem_total_kb },
    disk ? { key: 'disk', opens: `disk:${disk.name}`, name: 'Disk', icon: HardDrive, value: disk.busy === null ? '' : pct(disk.busy), detail: disk.name, values: hist[`disk:${disk.name}`] ?? [], max: 100 } : null,
    { key: 'net', opens: 'net', name: 'Network', icon: ArrowDownUp, value: rate(y.net_rx_bps), detail: `${rate(y.net_tx_bps)} up`, values: hist.rx ?? [] },
    y.gpu ? { key: 'gpu', opens: 'gpu', name: 'Graphics', icon: Gpu, value: pct(y.gpu.busy), detail: y.gpu.driver ?? '', values: hist.gpu ?? [], max: 100 } : null,
  ];
  return all.filter((r): r is Resource => !!r && show.includes(r.key));
}

/** The apps using the most, of every session. */
function Top({ stats, rows }: { stats: MonitorStats; rows: number }) {
  const installed = useInstalledApps();
  const apps = stats.sessions.flatMap((x) => x.groups).sort((a, b) => b.cpu - a.cpu || b.rss_kb - a.rss_kb).slice(0, rows);
  return (
    <div className="w-top">
      <div className="w-row k-weak"><small>Using the most</small><small className="w-end">CPU</small><small className="w-col-num">Memory</small></div>
      {apps.map((a) => {
        const look = appLook(a, installed);
        return <div key={a.pid} className="w-row"><AppIcon name={look.icon} label={look.name} size={18} /><span className="w-cut">{look.name}</span><span className="w-end">{pct(a.cpu)}</span><span className="w-col-num k-weak">{kib(a.rss_kb)}</span></div>;
      })}
      {!apps.length && <small className="k-weak">No apps are open.</small>}
    </div>
  );
}

/** Rows that fit: with details in the large one, less with the apps below. */
const MOST_ROWS = { M: 4, L: 6, withTop: 4 };

export function System({ s, size, props, over }: WidgetProps) {
  useEmitter(s);
  const { stats, hist, error } = useMonitor(every(s, props.every, !!over));
  if (!stats) return <p className="k-weak">{error ? 'Couldn’t load the system statistics.' : 'Measuring…'}</p>;
  const list = resources(stats, hist, props.show);
  const top = size === 'L' && props.show.includes('top');
  if (size === 'S') {
    const [r, next] = list;
    if (!r) return <p className="k-weak">Choose what to show in the widget’s settings.</p>;
    return (
      <button type="button" className="w-one" title="Open the system monitor" onClick={() => openMonitor(r.opens)}>
        <span className="w-row k-weak"><Icon icon={r.icon} size="sm" />{r.name}</span>
        <span className="w-big">{r.value}</span>
        <span className="w-spark" style={tone(r.key)}><Graph series={[{ values: r.values }]} length={HISTORY} max={r.max} height={24} label={`${r.name}, last minute`} /></span>
        {next && <span className="w-row"><small className="k-weak">{next.name}</small><small className="w-end">{next.value}</small></span>}
      </button>
    );
  }
  return (
    <div className="w-resources">
      {list.slice(0, size === 'M' ? MOST_ROWS.M : top ? MOST_ROWS.withTop : MOST_ROWS.L).map((r) => (
        <button key={r.key} type="button" className="w-resource" title="Open the system monitor" style={tone(r.key)} onClick={() => openMonitor(r.opens)}>
          <Icon icon={r.icon} size="sm" className="k-weak" />
          <span className="w-name">{r.name}{size === 'L' && <small className="k-weak w-cut">{r.detail}</small>}</span>
          <Graph series={[{ values: r.values }]} length={HISTORY} max={r.max} height={22} label={`${r.name}, last minute`} />
          <span className="w-value">{r.value}</span>
        </button>
      ))}
      {top && <Top stats={stats} rows={3} />}
      {size === 'L' && <Button size="sm" variant="plain" icon={Activity} className="w-last" onClick={() => openMonitor()}>Open System monitor</Button>}
    </div>
  );
}

const SHOW = [['cpu', 'CPU'], ['mem', 'Memory'], ['disk', 'Disk'], ['net', 'Network'], ['gpu', 'Graphics'], ['top', 'Using the most']] as const;
const EVERY = [1, 2, 5];

export function SystemSettings({ props, set }: WidgetProps) {
  const show = props.show as string[];
  return (
    <>
      <div className="w-col"><span>Show</span>
        <span className="w-chips">{SHOW.map(([k, label]) => <Chip key={k} on={show.includes(k)} onChange={(on) => set({ show: on ? [...show, k] : show.filter((x) => x !== k) })}>{label}</Chip>)}</span>
        <small className="k-weak">“Using the most” is only shown in the large size.</small>
      </div>
      <Row label="Update every" hint="Updating less often uses less CPU.">
        <Tabs size="sm" value={String(props.every)} label="Update every" options={EVERY.map((n) => ({ value: String(n), label: `${n} s` }))} onChange={(v) => set({ every: Number(v) })} />
      </Row>
    </>
  );
}

// ------------------------------------------------------------ the drives

/** Drives fill slowly. */
const DRIVES_EVERY_S = 30;
const NEARLY_FULL = 0.9;

interface Drive { mount: string; name: string; total: number; used: number }

/** Where files are kept, the largest first: not the small ones a system
 * starts from, nor one filesystem again at another place. */
function drives(disks: MonitorDisk[]): Drive[] {
  const seen = new Set<string>(), out: Drive[] = [];
  for (const d of disks) {
    for (const m of [...d.mounts].sort((a, b) => a.mount.length - b.mount.length)) {
      const same = `${d.name} ${m.total} ${m.used}`;
      if (!m.total || seen.has(same) || /^\/(boot|efi)\b/.test(m.mount)) continue;
      seen.add(same);
      out.push({ mount: m.mount, name: m.mount === '/' ? 'System' : m.mount === '/home' ? 'Home' : m.mount.slice(m.mount.lastIndexOf('/') + 1), total: m.total, used: m.used });
    }
  }
  return out.sort((a, b) => Number(b.mount === '/') - Number(a.mount === '/') || b.total - a.total);
}

export function Storage({ s, size, over }: WidgetProps) {
  useEmitter(s);
  const { stats, error } = useMonitor(every(s, DRIVES_EVERY_S, !!over));
  if (!stats) return <p className="k-weak">{error ? 'Couldn’t load the system statistics.' : 'Loading…'}</p>;
  const list = drives(stats.system.disks).slice(0, size === 'L' ? 7 : 3);
  const full = list.find((d) => d.used / d.total >= NEARLY_FULL);
  return (
    <div className="w-drives">
      {list.map((d) => (
        <div key={d.mount} className={cls('w-drive', d.used / d.total >= NEARLY_FULL && 'w-full')}>
          <div className="w-row"><span>{d.name}</span><small className="k-weak w-cut">{d.mount}</small><small className="w-end">{bytes(d.used)} of {bytes(d.total)}</small></div>
          <div className="w-bar"><span style={{ width: `${(d.used / d.total) * 100}%` }} /></div>
        </div>
      ))}
      {!list.length && <p className="k-weak">No drives found.</p>}
      {full && <small className="w-warning">{full.name} is {Math.floor((full.used / full.total) * 100)}% full.</small>}
    </div>
  );
}

// ------------------------------------------------------------ the stream

const mbits = (kib: number) => { const b = kib * 8192; return b < 1e6 ? { n: (b / 1e3).toFixed(0), unit: 'kbit/s' } : { n: (b / 1e6).toFixed(1), unit: 'Mbit/s' }; };

/** The last minute of the session's own numbers. */
function useLately(s: Session | null) {
  const [hist, setHist] = useState<{ fps: number[]; rate: number[]; rtt: number[] }>({ fps: [], rate: [], rtt: [] });
  useEffect(() => {
    if (!s) return;
    setHist({ fps: [], rate: [], rtt: [] });
    const add = (list: number[], v: number) => [...list, v].slice(-HISTORY);
    const t = setInterval(() => setHist((h) => ({ fps: add(h.fps, s.stats.fps), rate: add(h.rate, s.stats.kbps), rtt: add(h.rtt, s.net?.rtt_ms ?? 0) })), 1000);
    return () => clearInterval(t);
  }, [s]);
  return hist;
}

export function Stream({ s, size }: WidgetProps) {
  useEmitter(s);
  const hist = useLately(size === 'XS' ? null : s);
  if (!s) return <p className="k-weak">No session is shown.</p>;
  const slow = slowNow(s), got = mbits(s.stats.kbps);
  const rtt = s.net ? s.net.rtt_ms.toFixed(0) : '…';
  if (size === 'XS') {
    return (
      <div className={cls('w-line', slow && 'w-slow')}>
        <b>{s.stats.fps} fps</b><b>{rtt} ms</b><b>{got.n} {got.unit}</b>
        {slow && <span>{slowShort(slow, s)}</span>}
      </div>
    );
  }
  const tile = (label: string, value: string, unit: string, values: number[], max: number | undefined, colour?: string) => (
    <div className="w-tile" style={tone(colour ?? '')}><small className="k-weak">{label}</small><span><span className="w-number">{value}</span> <small className="k-weak">{unit}</small></span>
      <Graph series={[{ values }]} length={HISTORY} max={max} height={22} label={`${label}, the last minute`} /></div>
  );
  return (
    <div className="w-stream">
      <div className="w-row">
        <StatusDot tone={s.status === 'open' ? slow ? 'warning' : 'ok' : 'idle'} label={s.name} />
        <small className={cls('w-end', 'w-cut', slow ? 'w-warning' : 'k-weak')}>{slow ? slowShort(slow, s) : s.stats.video ? (s.stats.hevc ? 'HEVC video' : 'H.264 video') : 'Still pictures'}</small>
      </div>
      <div className="w-tiles">
        {tile('Frame rate', String(s.stats.fps), 'fps', hist.fps, Math.max(60, ...hist.fps), 'disk')}
        {tile('Received', got.n, got.unit, hist.rate, undefined)}
        {tile('Latency', rtt, 'ms', hist.rtt, Math.max(100, ...hist.rtt), 'net')}
      </div>
    </div>
  );
}
