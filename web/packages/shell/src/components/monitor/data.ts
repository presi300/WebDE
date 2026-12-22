// The system monitor's numbers, for the monitor and the desktop's widgets:
// asked for every second while one shows them (every few when the page is
// hidden), with a minute of history for the graphs; and how they're written.

import { useEffect, useState } from 'react';
import { api, Emitter, type App, type MonitorApp, type MonitorStats } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { loadApps } from '../bar/apps';

/** Points kept for the graphs (a minute, at one a second). */
export const HISTORY = 60;
const EVERY_MS = 1000;
const HIDDEN_EVERY_MS = 5000;

export type History = Record<string, number[]>;

/** One asking for everybody: the numbers are rates since the last call, so
 * several askers would cut each other's short. It asks as often as whoever
 * wants them most often, and not at all with nobody watching. */
const feed = new (class extends Emitter {
  stats: MonitorStats | null = null;
  error = '';
  hist: History = {};
  private every = new Map<object, number>();
  private timer = 0;
  private asking = false;

  watch(everyMs: number): () => void {
    const me = {};
    this.every.set(me, everyMs);
    clearTimeout(this.timer);
    this.tick();
    return () => {
      this.every.delete(me);
      if (this.every.size) return;
      clearTimeout(this.timer);
      // (The graphs would show a gap as if it weren't there.)
      this.stats = null;
      this.hist = {};
    };
  }

  private push(k: string, v: number) {
    // (A new list each time: graphs that kept the old one aren't redrawn.)
    this.hist[k] = [...(this.hist[k] ?? []), v].slice(-HISTORY);
  }

  private async tick() {
    if (this.asking) return;
    this.asking = true;
    try {
      const d = await api.monitor();
      if (d.interval > 0) this.keep(d);
      this.stats = d;
      this.error = '';
    } catch (e: any) {
      this.error = String(e.message || e);
    }
    this.asking = false;
    if (!this.every.size) { this.stats = null; this.hist = {}; return; }
    this.changed();
    const every = Math.min(...this.every.values());
    this.timer = window.setTimeout(() => this.tick(), document.hidden ? Math.max(every, HIDDEN_EVERY_MS) : every);
  }

  private keep(d: MonitorStats) {
    const sys = d.system;
    this.push('cpu', sys.cpu);
    sys.cores.forEach((c, i) => this.push(`core:${i}`, c));
    this.push('mem', sys.mem_total_kb - sys.mem_available_kb);
    this.push('rx', sys.net_rx_bps);
    this.push('tx', sys.net_tx_bps);
    if (sys.gpu) this.push('gpu', sys.gpu.busy);
    for (const x of sys.disks) {
      this.push(`disk:${x.name}`, x.busy ?? 0);
      this.push(`dr:${x.name}`, x.read_bps);
      this.push(`dw:${x.name}`, x.write_bps);
    }
    this.push('webde:down', d.sessions.reduce((a, x) => a + x.down_bps, 0));
    this.push('webde:up', d.sessions.reduce((a, x) => a + x.up_bps, 0));
    for (const x of d.sessions) {
      this.push(`d:${x.id}`, x.down_bps);
      this.push(`u:${x.id}`, x.up_bps);
    }
  }
})();

/** The machine's numbers, watched; `everyMs` 0: not now. */
export function useMonitor(everyMs = EVERY_MS) {
  useEmitter(feed);
  useEffect(() => (everyMs ? feed.watch(everyMs) : undefined), [everyMs]);
  return { stats: feed.stats, error: feed.error, hist: feed.hist };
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
