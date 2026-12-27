// Apps in the bar: the installed apps, pinning, and which windows belong
// to which app (the task manager groups them).

import { api, elsewhere, launch, manager, type App, type Session, type Win } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { shell, uid, type Launcher } from '../../shell/config';

let appsCache: Promise<App[]> | null = null;
/** What runs a command in a terminal. (Without one on the server, starting
 * an app that needs it says which is missing: the apps log.) */
let terminal = 'foot';
const starts = (a: App, exec: string) => (a.terminal ? `${terminal} ${exec}` : exec);
/** The installed apps (.desktop files), as last read. */
export function loadApps(refresh = false) {
  if (!appsCache || refresh) appsCache = api.apps().then((r) => { terminal = r.terminal ?? terminal; return r.apps; }).catch(() => []);
  return appsCache;
}

/** The same for a list on screen: what's known at once, then as it is now
 * (an app may have been installed since). */
export async function showApps(show: (apps: App[]) => void) {
  const known = appsCache;
  show(await loadApps());
  if (known) show(await loadApps(true));
}

export function launcherOf(a: App): Launcher {
  return { id: uid(), name: a.name, cmd: starts(a, a.exec), icon: a.icon || a.id };
}

/** An app's own actions as menu items ("New private window"), each
 * started in the session like the app. */
export function appActions(s: Session | null, a: App | undefined, done?: () => void): { label: string; action: () => void }[] {
  return (a?.actions ?? []).map((x) => ({
    label: x.name,
    action: () => { launch(s, starts(a!, x.exec), a!.name, a!.icon || a!.id); done?.(); },
  }));
}

export function pin(l: Launcher) {
  shell.update((c) => { c.pinned.push({ ...l, id: uid() }); return c; });
}

export function unpin(id: string) {
  shell.update((c) => { c.pinned = c.pinned.filter((x) => x.id !== id); return c; });
}

export function addToDesktop(l: Launcher) {
  shell.update((c) => {
    // First free grid cell, top to bottom, left to right.
    const step = c.desktop.iconSize + 44;
    const taken = new Set(c.desktop.icons.map((i) => `${Math.round(i.x / step)},${Math.round(i.y / step)}`));
    let col = 0, row = 0;
    while (taken.has(`${col},${row}`)) { row++; if (row > 6) { row = 0; col++; } }
    c.desktop.icons.push({ ...l, id: uid(), x: 16 + col * step, y: 16 + row * step });
    c.desktop.showIcons = true;
    return c;
  });
}

// ------------------------------------------------------------ windows and apps

const base = (p: string) => p.slice(p.lastIndexOf('/') + 1);
const last = (id: string) => (id.includes('.') ? id.slice(id.lastIndexOf('.') + 1) : id);
/** Programs that start others (their windows are the other's). */
const WRAPPERS = ['env', 'nohup', 'exec', 'setsid', 'gtk-launch', 'gamemoderun'];
/** Icon names that say nothing about the app. */
const GENERIC = /^(utilities-|applications?-|system-|text-|preferences-|accessories-|x-)/;

/** The app a window belongs to: its app id (shell windows: which one). */
export function windowKey(w: Win): string {
  if (w.kind === 'web') return `web:${w.web?.app || ''}`;
  return (w.appId || w.title || `#${w.id}`).toLowerCase();
}

/** The names a launcher's windows may go by: its program (a flatpak's
 * app), and its icon's name. */
export function launcherKeys(cmd: string, icon?: string): string[] {
  let w = cmd.trim().split(/\s+/).filter((x) => !/^%[a-zA-Z]$/.test(x));
  while (w.length && (/^\w+=/.test(w[0]) || WRAPPERS.includes(w[0]))) w.shift();
  if (base(w[0] || '') === 'flatpak' && w[1] === 'run') w = w.slice(2).filter((x) => !x.startsWith('-'));
  const out = new Set<string>();
  const prog = base(w[0] || '').toLowerCase();
  if (prog) { out.add(prog); out.add(last(prog)); }
  const ic = (icon || '').toLowerCase();
  if (ic && !ic.includes('/') && !GENERIC.test(ic)) { out.add(ic); out.add(last(ic)); }
  return [...out];
}

const belongs = (key: string, keys: string[]) => keys.includes(key) || keys.includes(last(key));

/** One app in the task manager: pinned, running, or both. */
export interface AppGroup {
  key: string;
  name: string;
  /** For AppIcon: a picture the app sent, or an icon name. */
  iconSrc?: string;
  iconName?: string;
  pinned?: Launcher;
  /** What starts another one (unknown for apps not installed). */
  cmd?: string;
  /** The installed app, if known (for its own actions). */
  app?: App;
  windows: Win[];
}

export const SHELL_APPS: Record<string, [string, string]> = {
  'web:settings': ['Settings', 'preferences-system'],
  'web:monitor': ['System monitor', 'utilities-system-monitor'],
  'web:screenshot': ['Screenshot', 'applets-screenshooter'],
  'web:shader': ['Shader editor', 'applications-graphics'],
  'web:chat': ['Assistant', 'internet-chat'],
};

/** The installed app a window key (or an app id) belongs to. */
export const appOf = (key: string, apps: App[]) => apps.find((a) => belongs(key, [a.id.toLowerCase(), ...launcherKeys(a.exec, a.icon)]));

/** An app's name ("Firefox") from its id, or the id. */
export function appLabel(app: string, apps: App[]): string {
  const id = app.toLowerCase();
  return apps.find((a) => a.id.toLowerCase() === id)?.name || app || 'An app without a name';
}

/** An app's windows in this session, front first; `app` is its id (a
 * desktop file's name, or the id its windows give). */
export function windowsOf(s: Session, app: string, apps: App[]): Win[] {
  const id = app.toLowerCase();
  const a = apps.find((x) => x.id.toLowerCase() === id);
  const keys = a ? [id, ...launcherKeys(a.exec, a.icon)] : [id];
  return s.appWindows.filter((w) => w.kind === 'toplevel' && belongs(windowKey(w), keys));
}

/** The name of a window's app ("Firefox"), or its app id. */
export function appName(w: Win, apps: App[]): string {
  const key = windowKey(w);
  return SHELL_APPS[key]?.[0] || (w.kind === 'web' ? 'WebDE' : appOf(key, apps)?.name || w.appId || 'App');
}

/** Pinned apps first (in their order, running or not), then the other
 * running apps in the order they started. Windows oldest first. */
export function appGroups(s: Session | null, pinned: Launcher[], apps: App[]): AppGroup[] {
  const wins = s ? s.deskWindows.sort((a, b) => a.id - b.id) : [];
  const claimed = new Set<number>();
  const out: AppGroup[] = pinned.map((p) => {
    const keys = launcherKeys(p.cmd, p.icon);
    const windows = wins.filter((w) => !claimed.has(w.id) && w.kind !== 'web' && belongs(windowKey(w), keys));
    for (const w of windows) claimed.add(w.id);
    const app = apps.find((a) => launcherOf(a).cmd === p.cmd) ?? appOf(keys[0] ?? '', apps);
    return { key: `pin:${p.id}`, name: p.name, iconName: p.icon, pinned: p, cmd: p.cmd, app, windows };
  });
  const byKey = new Map<string, AppGroup>();
  for (const w of wins) {
    if (claimed.has(w.id)) continue;
    const key = windowKey(w);
    let g = byKey.get(key);
    if (!g) {
      const app = w.kind === 'web' ? undefined : appOf(key, apps);
      const known = SHELL_APPS[key];
      g = {
        key,
        name: known?.[0] || app?.name || w.title || w.appId || 'App',
        iconSrc: w.icon,
        iconName: known?.[1] || app?.icon || app?.id || w.appId,
        cmd: app ? launcherOf(app).cmd : undefined,
        app,
        windows: [],
      };
      byKey.set(key, g);
      out.push(g);
    }
    g.windows.push(w);
  }
  return out;
}

// ------------------------------------------------------------ small pieces

/** A mark on a launcher whose app runs in another session. */
export function Elsewhere({ cmd, icon, dot }: { cmd: string; icon?: string; dot?: boolean }) {
  useEmitter(manager);
  const other = elsewhere(cmd, icon);
  if (!other.length) return null;
  const names = other.map((x) => `“${x.name}”`).join(', ');
  return dot
    ? <span className="elsewhere-dot" title={`Open in ${names}`} />
    : <span className="elsewhere" title={`Open in ${names}`}>⧉ {other[0].name}{other.length > 1 ? ` +${other.length - 1}` : ''}</span>;
}
