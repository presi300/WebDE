// The shell's layout and look: bars and their widgets, desktop icons and
// widgets, theme. Layered like the server's settings: the built-in
// defaults here, the system's defaults (the defaults file or environment,
// `shell.…`), then your changes, stored on the server
// (~/.config/webde/shell.json) so they follow you to any browser. Only
// what differs from the defaults is stored.

import { useSyncExternalStore } from 'react';
import { api } from '../api';
import { diff, equal, merge } from '../tree';
import { reportError } from '../log';
import { toasts } from '../store';

export type Edge = 'top' | 'bottom' | 'left' | 'right';

export type BarWidgetType =
  | 'menu' | 'pinned' | 'tasks' | 'run' | 'spacer' | 'separator' | 'clock'
  | 'sessions' | 'sound' | 'clipboard' | 'status' | 'tray' | 'settings' | 'keyboard' | 'media';

export interface BarWidget {
  id: string;
  type: BarWidgetType;
  /** Per-type options (see WIDGET_INFO). */
  props?: Record<string, unknown>;
}

export interface Bar {
  id: string;
  edge: Edge;
  /** Thickness in px. */
  size: number;
  widgets: BarWidget[];
}

export interface Launcher {
  id: string;
  name: string;
  cmd: string;
  /** Icon theme name or app id. */
  icon: string;
}

export interface DesktopIcon extends Launcher {
  x: number;
  y: number;
}

export type DesktopWidgetType = 'clock' | 'note' | 'stats';

export interface DesktopWidget {
  id: string;
  type: DesktopWidgetType;
  x: number;
  y: number;
  props?: Record<string, unknown>;
}

export interface Theme {
  mode: 'dark' | 'light';
  accent: string;
  /** CSS background: a preset name, a color, or an image URL. */
  wallpaper: string;
  radius: number;
  /** Window buttons on the right (Windows/GNOME-style) or left (macOS-style). */
  buttons: 'right' | 'left';
  /** Frosted, translucent bars and menus. */
  blur: boolean;
  /** Windows, menus and panels animate. */
  animations: boolean;
  /** UI text size in px. */
  fontSize: number;
  /** Apps' cursor theme ('' = the system's) and size. */
  cursorTheme: string;
  cursorSize: number;
  /** UI font ('' = the system's). */
  fontFamily: string;
  /** Window titles: left or centred. */
  titleAlign: 'left' | 'center';
  /** Double-clicking a title bar. */
  titleDoubleClick: 'maximize' | 'minimize' | 'none';
  /** Clock: the locale's way, or 12/24-hour. */
  clock: 'auto' | '12' | '24';
}

/** Time formatting options for the clock setting. */
export function timeFormat(t: Theme): Intl.DateTimeFormatOptions {
  return t.clock === '12' ? { hour12: true } : t.clock === '24' ? { hour12: false, hourCycle: 'h23' } : {};
}

export interface ShellConfig {
  /** 2: has the tray widget (added to older configs once). */
  version: number;
  theme: Theme;
  bars: Bar[];
  pinned: Launcher[];
  desktop: {
    showIcons: boolean;
    iconSize: number;
    icons: DesktopIcon[];
    widgets: DesktopWidget[];
  };
}

export const uid = () => Math.random().toString(36).slice(2, 10);

export const WALLPAPERS: Record<string, string> = {
  aurora: 'radial-gradient(circle at 20% 25%, #3a2d6b 0, transparent 45%), radial-gradient(circle at 80% 70%, #1d4d63 0, transparent 50%), #16161d',
  dusk: 'linear-gradient(160deg, #2b1a3d 0%, #5b2a4a 45%, #c76b4b 100%)',
  ocean: 'radial-gradient(ellipse at 30% 110%, #0f6e8c 0, transparent 60%), linear-gradient(180deg, #071a2b, #0b2f45)',
  forest: 'radial-gradient(circle at 70% 20%, #3f6b3a 0, transparent 45%), linear-gradient(200deg, #0f1f14, #1d3524)',
  slate: 'linear-gradient(135deg, #23262e, #343946)',
  paper: 'linear-gradient(160deg, #f1efe9, #dcd8ce)',
};

export const ACCENTS = ['#8ca0ff', '#5ec4ff', '#4fd1a5', '#f2c94c', '#ff8a65', '#ff6b9a', '#b18cff'];

export interface WidgetInfo {
  name: string;
  description: string;
  /** Option editors: key → kind. */
  options?: Record<string, { label: string; kind: 'bool' | 'text' }>;
}

export const WIDGET_INFO: Record<BarWidgetType, WidgetInfo> = {
  menu: { name: 'App menu', description: 'Installed apps, search, run commands', options: { label: { label: 'Show label', kind: 'bool' } } },
  pinned: { name: 'Pinned apps', description: 'Your favourite apps, one click away' },
  tasks: { name: 'Window list', description: 'Open windows', options: { labels: { label: 'Show titles', kind: 'bool' } } },
  run: { name: 'Run box', description: 'Type a command to launch it' },
  spacer: { name: 'Spacer', description: 'Pushes the following widgets to the end' },
  separator: { name: 'Separator', description: 'A thin divider' },
  clock: { name: 'Clock', description: 'Time and date', options: { seconds: { label: 'Seconds', kind: 'bool' }, date: { label: 'Date', kind: 'bool' } } },
  sessions: { name: 'Sessions', description: 'Switch, create and move sessions' },
  sound: { name: 'Sound', description: 'Volume of the session and of each app, and the microphone (scroll to change the volume)' },
  clipboard: { name: 'Clipboard sync', description: 'Send the browser clipboard to apps' },
  status: { name: 'Connection', description: 'Connection state and stream statistics', options: { stats: { label: 'Show statistics', kind: 'bool' } } },
  tray: { name: 'Tray', description: 'Status icons of apps, and the running apps (including background ones)' },
  settings: { name: 'Settings', description: 'Opens the settings' },
  media: { name: 'Now playing', description: 'What an app is playing, with play/pause and skip buttons (hidden when nothing plays)' },
  keyboard: { name: 'On-screen keyboard', description: 'Shows the phone or tablet keyboard, for typing into apps (only on touch screens)' },
};

export const DESKTOP_WIDGET_INFO: Record<DesktopWidgetType, { name: string; description: string }> = {
  clock: { name: 'Clock', description: 'A large clock and the date' },
  note: { name: 'Note', description: 'A sticky note' },
  stats: { name: 'Stream monitor', description: 'Frame rate, bandwidth and latency of this session' },
};

export const DEFAULT_CONFIG: ShellConfig = {
  version: 5,
  theme: { mode: 'dark', accent: '#8ca0ff', wallpaper: 'aurora', radius: 8, buttons: 'right', blur: true, fontSize: 13, animations: true, cursorTheme: '', cursorSize: 24, fontFamily: '', titleAlign: 'left', titleDoubleClick: 'maximize', clock: 'auto' },
  bars: [
    {
      id: 'main',
      edge: 'bottom',
      size: 44,
      widgets: [
        { id: 'w-menu', type: 'menu', props: { label: true } },
        { id: 'w-pinned', type: 'pinned' },
        { id: 'w-sep', type: 'separator' },
        { id: 'w-tasks', type: 'tasks', props: { labels: true } },
        { id: 'w-media', type: 'media' },
        { id: 'w-sessions', type: 'sessions' },
        { id: 'w-sound', type: 'sound' },
        { id: 'w-clip', type: 'clipboard' },
        { id: 'w-kbd', type: 'keyboard' },
        { id: 'w-tray', type: 'tray' },
        { id: 'w-status', type: 'status', props: { stats: true } },
        { id: 'w-clock', type: 'clock', props: { date: false } },
        { id: 'w-settings', type: 'settings' },
      ],
    },
  ],
  pinned: [
    { id: 'p-foot', name: 'foot', cmd: 'foot', icon: 'foot' },
    { id: 'p-weston', name: 'Weston terminal', cmd: 'weston-terminal', icon: 'utilities-terminal' },
  ],
  desktop: {
    showIcons: true,
    iconSize: 48,
    icons: [],
    widgets: [{ id: 'd-clock', type: 'clock', x: -28, y: 24 }],
  },
};

/** Fill in whatever a stored config lacks (older versions, hand edits). */
function normalize(raw: unknown): ShellConfig {
  const c = (raw && typeof raw === 'object' ? raw : {}) as Partial<ShellConfig>;
  const d = DEFAULT_CONFIG;
  const bars = Array.isArray(c.bars) ? c.bars : d.bars;
  // Version 1 had no tray: put it in the first bar, before the clock.
  if ((c.version ?? 1) < 2 && bars.length && !bars.some((b) => b.widgets.some((w) => w.type === 'tray'))) {
    const ws = bars[0].widgets;
    const at = ws.findIndex((w) => w.type === 'status' || w.type === 'clock' || w.type === 'settings');
    ws.splice(at < 0 ? ws.length : at, 0, { id: uid(), type: 'tray' });
  }
  // Version 2 had no keyboard button: put it before the tray.
  if ((c.version ?? 1) < 3 && bars.length && !bars.some((b) => b.widgets.some((w) => w.type === 'keyboard'))) {
    const ws = bars[0].widgets;
    const at = ws.findIndex((w) => w.type === 'tray' || w.type === 'status' || w.type === 'clock' || w.type === 'settings');
    ws.splice(at < 0 ? ws.length : at, 0, { id: uid(), type: 'keyboard' });
  }
  // Version 3 had no media controls: put them before the sessions.
  if ((c.version ?? 1) < 4 && bars.length && !bars.some((b) => b.widgets.some((w) => w.type === 'media'))) {
    const ws = bars[0].widgets;
    const at = ws.findIndex((w) => ['sessions', 'audio', 'mic', 'sound', 'clipboard', 'keyboard', 'tray', 'status', 'clock', 'settings'].includes(w.type));
    ws.splice(at < 0 ? ws.length : at, 0, { id: uid(), type: 'media' });
  }
  // Version 4 had separate sound and microphone buttons: one Sound widget
  // (with the mixer) takes the first one's place.
  if ((c.version ?? 1) < 5) {
    for (const b of bars) {
      const at = b.widgets.findIndex((w) => (w.type as string) === 'audio' || (w.type as string) === 'mic');
      if (at < 0) continue;
      b.widgets[at] = { id: b.widgets[at].id, type: 'sound' };
      b.widgets = b.widgets.filter((w, i) => i === at || ((w.type as string) !== 'audio' && (w.type as string) !== 'mic'));
    }
  }
  return {
    version: 5,
    theme: { ...d.theme, ...(c.theme || {}) },
    bars,
    pinned: Array.isArray(c.pinned) ? c.pinned : d.pinned,
    desktop: { ...d.desktop, ...(c.desktop || {}) },
  };
}

const LOCAL_KEY = 'webde.shell';

class ShellStore {
  config: ShellConfig = normalize(JSON.parse(localStorage.getItem(LOCAL_KEY) || 'null'));
  /** The defaults: built-in, then the system's. */
  defaults: ShellConfig = structuredClone(DEFAULT_CONFIG);
  private listeners = new Set<() => void>();
  private saveTimer = 0;

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };

  get = () => this.config;

  async load() {
    try {
      const { defaults, user } = await api.shell();
      this.defaults = merge(structuredClone(DEFAULT_CONFIG), defaults);
      // (A copy: upgrading an old layout edits its lists in place.)
      const config = normalize(structuredClone(merge(this.defaults, user)));
      // Older versions stored every setting, which would hide the
      // system's defaults: keep only the changes.
      const save = !equal(diff(config, this.defaults) ?? {}, user);
      this.set(config, save);
    } catch (e) {
      reportError('shell settings (loading)', e);
    }
  }

  set(c: ShellConfig, save = true) {
    this.config = c;
    localStorage.setItem(LOCAL_KEY, JSON.stringify(c));
    for (const fn of [...this.listeners]) fn();
    if (save) {
      clearTimeout(this.saveTimer);
      this.saveTimer = window.setTimeout(() => {
        const changes = (diff(this.config, this.defaults) ?? {}) as Record<string, unknown>;
        api.saveShell(changes).catch((e) => { reportError('shell settings', e); toasts.show(`Saving the shell's settings failed: ${e.message || e}`, 6000); });
      }, 400);
    }
  }

  update(fn: (c: ShellConfig) => ShellConfig) {
    this.set(fn(structuredClone(this.config)));
  }

  /** Back to the defaults (the system's, if it sets any). */
  reset() {
    this.set(structuredClone(this.defaults));
  }
}

export const shell = new ShellStore();

export function useShell(): ShellConfig {
  return useSyncExternalStore(shell.subscribe, shell.get);
}
