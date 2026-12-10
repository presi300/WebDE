// The system monitor's numbers: asked for every second while it's open
// (every few when the page is hidden), with a minute of history for the
// graphs; and how they're written.

import { useEffect, useRef, useState } from 'react';
import { api, type App, type MonitorApp, type MonitorStats } from '@webde/client';
import { loadApps } from '../bar/apps';

/** Points kept for the graphs (a minute, at one a second). */
export const HISTORY = 60;
const EVERY_MS = 1000;
const HIDDEN_EVERY_MS = 5000;

export type History = Record<string, number[]>;

export function useMonitor() {
  const [stats, setStats] = useState<MonitorStats | null>(null);
  const [error, setError] = useState('');
  const hist = useRef<History>({});
  useEffect(() => {
    let alive = true, timer = 0;
    const push = (k: string, v: number) => {
      const h = (hist.current[k] ||= []);
      h.push(v);
      if (h.length > HISTORY) h.shift();
    };
    const tick = async () => {
      try {
        const d = await api.monitor();
        if (!alive) return;
        if (d.interval > 0) {
          const sys = d.system;
          push('cpu', sys.cpu);
          sys.cores.forEach((c, i) => push(`core:${i}`, c));
          push('mem', sys.mem_total_kb - sys.mem_available_kb);
          push('rx', sys.net_rx_bps);
          push('tx', sys.net_tx_bps);
          if (sys.gpu) push('gpu', sys.gpu.busy);
          for (const x of sys.disks) {
            push(`disk:${x.name}`, x.busy ?? 0);
            push(`dr:${x.name}`, x.read_bps);
            push(`dw:${x.name}`, x.write_bps);
          }
          push('webde:down', d.sessions.reduce((a, x) => a + x.down_bps, 0));
          push('webde:up', d.sessions.reduce((a, x) => a + x.up_bps, 0));
          for (const x of d.sessions) {
            push(`d:${x.id}`, x.down_bps);
            push(`u:${x.id}`, x.up_bps);
          }
        }
        setStats(d);
        setError('');
      } catch (e: any) {
        if (alive) setError(String(e.message || e));
      }
      if (alive) timer = window.setTimeout(tick, document.hidden ? HIDDEN_EVERY_MS : EVERY_MS);
    };
    tick();
    return () => { alive = false; clearTimeout(timer); };
  }, []);
  return { stats, error, hist: hist.current };
}

/** The installed apps, for showing apps by their names and icons. */
export function useInstalledApps() {
  const [apps, setApps] = useState<App[]>([]);
  useEffect(() => { loadApps().then(setApps); }, []);
  return apps;
}

const lastPart = (id: string) => id.slice(id.lastIndexOf('.') + 1);

/** An app's name and icon as the launcher shows it, where one matches. */
export function appLook(a: MonitorApp, installed: App[]): { name: string; icon: string } {
  const label = a.label || a.names[0] || '?';
  const names = new Set([label, ...a.names].map((n) => n.toLowerCase()));
  const hit = installed.find((x) => {
    const id = x.id.replace(/\.desktop$/, '').toLowerCase();
    const exe = (x.exec.split(/\s+/)[0] || '').split('/').pop()!.toLowerCase();
    return names.has(id) || names.has(lastPart(id)) || names.has(exe);
  });
  return { name: hit?.name || label, icon: hit?.icon || a.icon || label };
}

// ------------------------------------------------------------ formatting

export const bytes = (n: number) => (n < 1024 ? `${n.toFixed(0)} B` : n < 1 << 20 ? `${(n / 1024).toFixed(0)} KB` : n < 1 << 30 ? `${(n / (1 << 20)).toFixed(1)} MB` : `${(n / (1 << 30)).toFixed(1)} GB`);
export const kib = (k: number) => bytes(k * 1024);
export const rate = (bps: number) => (bps < 1 ? '0 B/s' : `${bytes(bps)}/s`);
export const bits = (bps: number) => {
  const b = bps * 8;
  return b < 1e3 ? `${b.toFixed(0)} bit/s` : b < 1e6 ? `${(b / 1e3).toFixed(0)} kbit/s` : b < 1e9 ? `${(b / 1e6).toFixed(1)} Mbit/s` : `${(b / 1e9).toFixed(2)} Gbit/s`;
};
export const dur = (s: number) => {
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h ${m}m` : h ? `${h}h ${m}m` : `${m}m`;
};
export const pct = (v: number) => `${v.toFixed(v < 10 ? 1 : 0)}%`;
