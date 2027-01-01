// The shell's layout and look: bars and their widgets, desktop icons and
// widgets, theme. Layered like the server's settings: the built-in
// defaults here, the system's defaults (the defaults file or environment,
// `shell.…`), then your changes, stored on the server
// (~/.config/webde/shell.json) so they follow you to any browser. Only
// what differs from the defaults is stored.

import { useSyncExternalStore } from 'react';
import { api, applyPatch, diff, equal, merge, patch, reportError, toasts } from '@webde/client';
import { cleanScheme, WEBDE_SCHEME, type Scheme } from './schemes';
import { BUILT_IN, withCurrent, type SavedWallpaper } from './wallpapers';

export type Edge = 'top' | 'bottom' | 'left' | 'right';

export type BarWidgetType =
  | 'menu' | 'pinned' | 'tasks' | 'run' | 'spacer' | 'separator' | 'clock'
  | 'sessions' | 'sound' | 'clipboard' | 'status' | 'tray' | 'settings' | 'keyboard' | 'media' | 'quick' | 'overview' | 'desks' | 'screenshot';

export interface BarWidget {
  id: string;
  type: BarWidgetType;
  /** Per-type options (see MODULES in components/bar/modules.tsx). */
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

/** Cells of a widget: S is one, M two across, L two by two (widgets.css).
 * XS: only as large as its few words. */
export type WidgetSize = 'XS' | 'S' | 'M' | 'L';

/** A widget on the desktop, or over a game. */
export interface Widget {
  id: string;
  /** One of WIDGETS (components/widgets/registry.tsx); another shell's, or a
   * later version's, says it isn't known here. */
  type: string;
  /** From the left and the top, or if negative from the right and the
   * bottom, in px. */
  x: number;
  y: number;
  /** Missing (older settings): its usual size. */
  size?: WidgetSize;
  /** Over games: shown while playing too, not only with the game's panel. */
  pinned?: boolean;
  /** Its own settings and state. */
  props?: Record<string, unknown>;
}

export interface Theme {
  /** WebDE's own colours, dark or light (a scheme is one or the other). */
  mode: 'dark' | 'light';
  /** The colour scheme in use (see schemes.ts). */
  scheme: Scheme;
  /** The user's own, to choose from. */
  schemes: Scheme[];
  /** Terminals get the scheme's colours. */
  terminals: boolean;
  /** GTK and KDE apps do. */
  apps: boolean;
  accent: string;
  /** The one in use (see wallpapers.ts), always one of the list's. */
  wallpaper: string;
  /** The saved ones, to choose from. */
  wallpapers: SavedWallpaper[];
  radius: number;
  /** Which end of the title bar the window buttons are at. */
  buttons: 'right' | 'left';
  /** How they look: symbols, or coloured circles. */
  buttonStyle: 'icons' | 'circles';
  /** Frosted, translucent bars and menus, in browsers without a choice of
   * their own (panels.ts). */
  blur: boolean;
  /** Windows, menus and panels animate. */
  animations: boolean;
  /** UI text size in px. */
  fontSize: number;
  /** Apps' cursor theme ('' = the system's) and size. */
  cursorTheme: string;
  cursorSize: number;
  /** For apps and their icons in the shell ('' = as each has it). */
  iconTheme: string;
  /** Apps' font ('' = their own), and its size in points. */
  appFont: string;
  appFontSize: number;
  /** UI font ('' = the system's). */
  fontFamily: string;
  /** Window titles: left or centred. */
  titleAlign: 'left' | 'center';
  /** Double-clicking a title bar. */
  titleDoubleClick: 'maximize' | 'minimize' | 'none';
  /** Dragging a window to a screen edge snaps it (to a half, a quarter, or
   * maximized at the top). */
  snap?: boolean;
  /** Offer full-screen apps a browser tab of their own. */
  offerTab?: boolean;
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
  saver: {
    /** Minutes without the user until it starts; 0: never. */
    minutes: number;
    /** The time and the date on it. */
    clock: boolean;
  };
  /** The login screen, of paired devices that are locked. */
  login: {
    /** '': the desktop's; otherwise one of the saved ones. */
    wallpaper: string;
    /** The time and the date on it. */
    clock: boolean;
    /** Above the password ('': none). */
    greeting: string;
  };
  bars: Bar[];
  pinned: Launcher[];
  desktop: {
    showIcons: boolean;
    iconSize: number;
    icons: DesktopIcon[];
    widgets: Widget[];
  };
  /** Over games (components/games/). */
  overlay: {
    widgets: Widget[];
  };
  /** The welcome tours that were seen, or skipped (components/tour/). */
  tour: { desktop: boolean; phone: boolean };
}

export const uid = () => Math.random().toString(36).slice(2, 10);

/** The accent colours offered, with their names. */
export const ACCENTS: readonly { color: string; name: string }[] = [
  { color: '#8ca0ff', name: 'Periwinkle' }, { color: '#5ec4ff', name: 'Sky' }, { color: '#4fd1a5', name: 'Mint' }, { color: '#f2c94c', name: 'Yellow' },
  { color: '#ff8a65', name: 'Orange' }, { color: '#ff6b9a', name: 'Pink' }, { color: '#b18cff', name: 'Lavender' },
];

export const DEFAULT_CONFIG: ShellConfig = {
  version: 5,
  theme: { mode: 'dark', scheme: WEBDE_SCHEME, schemes: [], terminals: false, apps: false, accent: '#8ca0ff', wallpaper: 'aurora', wallpapers: [...BUILT_IN], radius: 8, buttons: 'left', buttonStyle: 'icons', blur: true, fontSize: 13, animations: true, cursorTheme: '', cursorSize: 24, iconTheme: '', appFont: '', appFontSize: 11, fontFamily: '', titleAlign: 'left', titleDoubleClick: 'maximize', clock: 'auto' },
  saver: { minutes: 5, clock: true },
  login: { wallpaper: '', clock: true, greeting: 'Good to see you again' },
  bars: [
    {
      id: 'main',
      edge: 'bottom',
      size: 44,
      widgets: [
        { id: 'w-menu', type: 'menu', props: { label: true } },
        { id: 'w-tasks', type: 'tasks' },
        { id: 'w-media', type: 'media' },
        { id: 'w-desks', type: 'desks' },
        { id: 'w-tray', type: 'tray' },
        { id: 'w-screenshot', type: 'screenshot' },
        { id: 'w-kbd', type: 'keyboard' },
        { id: 'w-quick', type: 'quick' },
        { id: 'w-sessions', type: 'sessions' },
        { id: 'w-clock', type: 'clock' },
      ],
    },
  ],
  pinned: [
    { id: 'p-foot', name: 'foot', cmd: 'foot', icon: 'foot' },
  ],
  desktop: {
    showIcons: true,
    iconSize: 48,
    icons: [],
    widgets: [{ id: 'd-clock', type: 'clock', x: -24, y: 24, size: 'M' }],
  },
  overlay: { widgets: [] },
  tour: { desktop: false, phone: false },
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
  const theme = { ...d.theme, ...(c.theme || {}) };
  return {
    version: 5,
    theme: { ...theme, scheme: cleanScheme(theme.scheme), schemes: Array.isArray(theme.schemes) ? theme.schemes.map(cleanScheme).filter((s) => s.colors.length) : [], wallpapers: withCurrent(Array.isArray(theme.wallpapers) && theme.wallpapers.length ? theme.wallpapers : d.theme.wallpapers, theme.wallpaper) },
    saver: { ...d.saver, ...(c.saver || {}) },
    login: { ...d.login, ...(c.login || {}) },
    bars,
    pinned: Array.isArray(c.pinned) ? c.pinned : d.pinned,
    desktop: { ...d.desktop, ...(c.desktop || {}) },
    overlay: { ...d.overlay, ...(c.overlay || {}) },
    tour: { ...d.tour, ...(c.tour || {}) },
  };
}

/** Window buttons on the left used to be circles, always: a choice of the
 * left (by someone, or by the system's defaults) made before there was a
 * style keeps them. */
function keepCircles(c: unknown): unknown {
  const t = (c as { theme?: Partial<Theme> } | null)?.theme;
  if (t?.buttons !== 'left' || t.buttonStyle !== undefined) return c;
  return merge(c, { theme: { buttonStyle: 'circles' } });
}

const LOCAL_KEY = 'webde.shell';

/** Whether WebDE was used before there was a tour: something is saved, on
 * the server or in this browser, and it doesn't mention one. */
export function usedBeforeTour(user: unknown, own: unknown): boolean {
  const has = (c: unknown) => !!c && typeof c === 'object' && Object.keys(c).length > 0;
  const knows = (c: unknown) => has(c) && 'tour' in (c as object);
  return !knows(user) && !knows(own) && (has(user) || has(own));
}

type Changes = Record<string, unknown>;

/** What of `config` to save: what differs from the defaults (as JSON has
 * it). */
export function changesOf(config: ShellConfig, defaults: ShellConfig): Changes {
  const changes = (diff(config, defaults) ?? {}) as { theme?: Partial<Theme> };
  // Saved with the left, the style is saved too, even the default:
  // keepCircles would read the left alone as circles.
  if (changes.theme?.buttons === 'left') changes.theme.buttonStyle = config.theme.buttonStyle;
  return JSON.parse(JSON.stringify(changes));
}

/** What to send to change what's saved into `changes`. A colour scheme goes
 * whole: its name and colours belong together, and another page may have
 * saved another one meanwhile. */
export function savePatch(saved: Changes, changes: Changes): Changes {
  const p = patch(saved, changes);
  const theme = p.theme as Changes | null | undefined;
  if (theme?.scheme) {
    const scheme = (changes.theme as { scheme?: Changes } | undefined)?.scheme ?? {};
    const whole = Object.fromEntries(Object.keys(WEBDE_SCHEME).map((k) => [k, scheme[k] ?? null]));
    return { ...p, theme: { ...theme, scheme: whole } };
  }
  return p;
}

/** Waiting this long after a change before saving (more may follow)... */
const SAVE_DELAY_MS = 400;
/** ...and, when the settings couldn't be loaded (or the answer was old), before trying again: at
 * first, and at most. */
const LOAD_AGAIN_MS = 2000;
const LOAD_AGAIN_MAX_MS = 30_000;

class ShellStore {
  /** As this browser last had it. */
  private readonly own: unknown = JSON.parse(localStorage.getItem(LOCAL_KEY) || 'null');
  config: ShellConfig = normalize(structuredClone(this.own));
  /** The settings are the server's, not only what this browser last had. */
  loaded = false;
  /** The defaults: built-in, then the system's. */
  defaults: ShellConfig = structuredClone(DEFAULT_CONFIG);
  private listeners = new Set<() => void>();
  private saveTimer = 0;
  private saving = false;
  private loadTimer = 0;
  private loadWait = LOAD_AGAIN_MS;
  /** `config` as the server last had it: what differs now was changed here,
   * and isn't saved yet. */
  private known: ShellConfig = this.config;
  /** What's saved on the server, and when that was. */
  private saved: Changes = {};
  private savedAt = '';
  /** The last time of saving `follow` was told. */
  private heard = '';
  /** Counts what's asked of the server, and each save's end: an answer to
   * something asked before the last of them is old. */
  private turn = 0;

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };

  get = () => this.config;

  /** Get the settings from the server; until that has worked, it's tried
   * again, and nothing is saved (this browser may not know all of them). */
  async load() {
    clearTimeout(this.loadTimer);
    const turn = ++this.turn;
    try {
      const { defaults, user, saved } = await api.shell();
      // This page saved something meanwhile, and the answer may be from
      // before that: taken, it would undo it here.
      if (turn !== this.turn) return this.loadAgain(SAVE_DELAY_MS);
      clearTimeout(this.loadTimer);
      this.defaults = merge(structuredClone(DEFAULT_CONFIG), keepCircles(defaults));
      // (The system's own wallpaper is in the list it starts with.)
      const { theme } = this.defaults;
      theme.wallpapers = withCurrent(theme.wallpapers, theme.wallpaper);
      theme.scheme = cleanScheme(theme.scheme);
      const first = !this.loaded;
      this.loaded = true;
      this.loadWait = LOAD_AGAIN_MS;
      this.take(user, saved, first);
    } catch (e) {
      // (Said once, not each time.)
      if (this.loadWait === LOAD_AGAIN_MS) reportError('shell settings (loading)', e);
      this.loadAgain(this.loadWait);
      this.loadWait = Math.min(this.loadWait * 2, LOAD_AGAIN_MAX_MS);
    }
  }

  private loadAgain(wait: number) {
    clearTimeout(this.loadTimer);
    this.loadTimer = window.setTimeout(() => this.load(), wait);
  }

  /** The settings were saved at `savedAt`: by another page, if that isn't
   * when this one last saved or loaded them. (It's told the same time again
   * and again, also one from before its own last save.) */
  follow(savedAt: string) {
    if (!this.loaded || this.saving || !savedAt || savedAt === this.heard) return;
    this.heard = savedAt;
    if (savedAt !== this.savedAt) this.load();
  }

  /** What's saved on the server is `user` now: use it, with what was changed
   * here since on top. */
  private take(user: Changes, savedAt: string, first: boolean) {
    const edits = patch(this.known as unknown as Changes, this.config as unknown as Changes);
    // (A copy: upgrading an old layout edits its lists in place.)
    this.known = normalize(structuredClone(merge(this.defaults, keepCircles(user))));
    if (first && usedBeforeTour(user, this.own)) this.known.tour = { desktop: true, phone: true };
    this.saved = user;
    this.savedAt = savedAt;
    // Older versions stored every setting, which would hide the system's
    // defaults: keep only the changes.
    const outdated = first && Object.keys(patch(user, changesOf(this.known, this.defaults))).length > 0;
    const config = applyPatch(this.known, edits);
    const save = outdated || Object.keys(edits).length > 0;
    if (first || save || !equal(config, this.config)) this.set(config, save);
  }

  /** How the login screen looks, for a device that's still locked: the
   * server tells it only that. The rest, and all of it without an answer,
   * is as this browser last had it. */
  async loadLogin() {
    try {
      const { accent, animations, clock, fontFamily, fontSize, mode, radius, scheme, wallpaper } = DEFAULT_CONFIG.theme;
      const builtIn = { theme: { accent, animations, clock, fontFamily, fontSize, mode, radius, scheme, wallpaper }, login: DEFAULT_CONFIG.login };
      // (Not kept: it isn't all of the settings.)
      this.config = this.known = normalize(merge(this.config, merge(structuredClone(builtIn), await api.loginScreen())));
      for (const fn of [...this.listeners]) fn();
    } catch (e) {
      reportError('login screen settings', e);
    }
  }

  set(c: ShellConfig, save = true) {
    this.config = c;
    localStorage.setItem(LOCAL_KEY, JSON.stringify(c));
    for (const fn of [...this.listeners]) fn();
    if (save) this.saveSoon();
  }

  private saveSoon() {
    clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => this.save(), SAVE_DELAY_MS);
  }

  /** Save what was changed here, and only that: another page may have
   * changed something else. */
  private async save() {
    // (Changes made before it's loaded are saved then, by `take`.)
    if (!this.loaded) return;
    // One at a time: the next is what changed since.
    if (this.saving) return this.saveSoon();
    const sent = this.config;
    const change = savePatch(this.saved, changesOf(sent, this.defaults));
    if (!Object.keys(change).length) { this.known = sent; return; }
    this.saving = true;
    this.turn += 1;
    try {
      const { user, saved } = await api.changeShell(change);
      this.known = sent;
      this.take(user, saved, false);
    } catch (e) {
      reportError('shell settings', e);
      toasts.show(`Couldn’t save the settings: ${e instanceof Error ? e.message : e}`, 6000, 'critical');
    } finally {
      this.saving = false;
      this.turn += 1;
    }
  }

  update(fn: (c: ShellConfig) => ShellConfig) {
    this.set(fn(structuredClone(this.config)));
  }

  /** Back to the defaults (the system's, if it sets any). The tour isn't
   * new again. */
  reset() {
    this.set({ ...structuredClone(this.defaults), tour: this.config.tour });
  }
}

export const shell = new ShellStore();

export function useShell(): ShellConfig {
  return useSyncExternalStore(shell.subscribe, shell.get);
}
