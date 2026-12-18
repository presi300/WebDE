// Apps open in other sessions.
//
// Each session reports the names its running apps go by (app ids and
// program names). Launching an app that runs in another session asks what
// to do: switch there, move it here (a running app can't change sessions:
// it's closed there and started here), or open another one here.

import { api, type SessionInfo } from '../api';
import { choose } from '../prompts';
import { toasts } from '../store';
import { isTerminal } from './keys';
import { manager } from './manager';
import type { Session } from './Session';

/** Closing an app on the host: checked every second for this many. */
const HOST_CLOSE_SECS = 20;
/** Single-instance apps' profile locks go a moment after the process:
 * started again only this long after it's gone. */
const LOCK_RELEASE = 800;
/** A launch that seems to have done nothing: a window on its way gets
 * this long to arrive before saying so. */
const WINDOW_GRACE = 2500;
/** Ending an app in another session, seconds to wait: after asking it to
 * close; then after a terminate (no windows left), or longer for one with
 * windows (it may be asking something); after a kill. */
const END_WAIT = { close: 5, terminate: 12, windows: 15, kill: 6 };
/** A session reports its apps every few seconds, and an app's name (its
 * app id) only once it has a window: what was just started in a session
 * counts as running there for this long, so launching it again right away
 * still finds it. */
const REPORT_LAG = 10_000;
/** An app closed in a session for a move, ending within this long of its
 * start, isn't one that "closed right after starting". */
const CLOSING_FOR = 15_000;

/** Apps started here lately, by session: not in its reports yet. */
const recent: { session: string; names: string[]; at: number }[] = [];
/** Sessions where an app is being closed to move it. */
const closing = new Set<string>();

function recentlyIn(session: string, names: string[]): boolean {
  const now = performance.now();
  while (recent.length && now - recent[0].at > REPORT_LAG) recent.shift();
  return recent.some((r) => r.session === session && r.names.some((n) => names.includes(n)));
}

const base = (p: string) => p.slice(p.lastIndexOf('/') + 1);
/** Icon names that say nothing about the app. */
const GENERIC = /^(utilities-|applications?-|system-|text-|preferences-|accessories-|x-)/;

/** The names an app started by `cmd` (with icon `icon`) may run under. */
export function launchNames(cmd: string, icon?: string): string[] {
  let w = cmd.trim().split(/\s+/).filter((x) => !/^%[a-zA-Z]$/.test(x));
  while (w.length && (/^\w+=/.test(w[0]) || ['env', 'nohup', 'exec', 'setsid', 'gtk-launch', 'gamemoderun'].includes(w[0]))) w.shift();
  if (base(w[0] || '') === 'flatpak' && w[1] === 'run') w = w.slice(2).filter((x) => !x.startsWith('-')).slice(0, 1);
  // A program in a terminal: the program (a terminal alone isn't
  // something to have just one of).
  if (w.length && isTerminal(base(w[0]))) {
    w = w.slice(1);
    while (w.length && w[0].startsWith('-')) w.shift();
  }
  const out = new Set<string>();
  const prog = w[0] ? base(w[0]).toLowerCase() : '';
  if (prog && !isTerminal(prog)) {
    out.add(prog);
    // A reverse-DNS id (flatpak): its last part too.
    if (prog.includes('.')) out.add(prog.slice(prog.lastIndexOf('.') + 1));
  }
  const ic = (icon || '').toLowerCase();
  if (out.size && ic && !ic.includes('/') && !GENERIC.test(ic)) out.add(ic);
  return [...out];
}

/** Other sessions running an app going by one of these names. */
export function sessionsRunning(names: string[], except?: string): SessionInfo[] {
  if (!names.length) return [];
  return manager.list.filter((x) => x.id !== except && x.state === 'running' && (x.apps?.some((a) => names.includes(a)) || recentlyIn(x.id, names)));
}

/** Where else a launcher's app runs (for indicators). */
export function elsewhere(cmd: string, icon?: string): SessionInfo[] {
  return sessionsRunning(launchNames(cmd, icon), manager.activeId || undefined);
}

/** Apps that run once per user (per profile) whatever the display: a
 * second launch hands over to the copy already running, whose window opens
 * where that one runs. The list is the server's (`session.single_instance_apps`). */
const isSingle = (n: string) => manager.singleInstance.has(n);
const FIREFOX = new Set(['firefox', 'librewolf', 'floorp', 'zen', 'thunderbird']);
const NO_PROFILE = new Set(['steam', 'spotify']);

const single = (names: string[]) => names.some(isSingle);

/** The command with a profile of its own (for running next to the copy on
 * the host), or null if the app has no such option. */
function separateProfile(cmd: string, names: string[]): string | null {
  const prog = names.find(isSingle);
  if (!prog || NO_PROFILE.has(prog)) return null;
  const dir = `"$HOME/.local/share/webde/profiles/${prog}"`;
  const c = cmd.replace(/\s%[a-zA-Z]\b/g, '');
  return FIREFOX.has(prog) ? `mkdir -p ${dir} && ${c} --no-remote --profile ${dir}` : `mkdir -p ${dir} && ${c} --user-data-dir=${dir}`;
}

/** Launches waiting to see a window (for single-instance apps that handed
 * over to a copy elsewhere). */
const launched = new Map<string, { s: Session; names: string[]; what: string; at: number }>();

/** Start an app in `s`, unless it runs in another session (or, for a
 * single-instance app, on the host) and the user would rather go there. */
export async function launch(s: Session | null | undefined, cmd: string, name?: string, icon?: string): Promise<boolean> {
  if (!s) return false;
  const names = launchNames(cmd, icon);
  const what = name || names[0] || cmd;
  const here = manager.info(s.id)?.apps?.some((a) => names.includes(a)) || recentlyIn(s.id, names);
  const other = here ? undefined : sessionsRunning(names, s.id)[0];
  if (!here && !other && single(names) && manager.hostApps.some((a) => names.includes(a))) return onHost(s, cmd, names, what);
  if (!other) { start(s, cmd, names, what); return true; }
  const one = single(names);
  const choice = await choose(`${what} is open in “${other.name}”`,
    one
      ? `Only one copy of ${what} can run, so its window would open in “${other.name}”. Moving it closes it there (it may ask to save first) and starts it here.`
      : 'An app can’t move between sessions while it runs: moving it closes it there (it may ask to save first) and starts it here.',
    [
      ...(one ? [] : [{ value: 'new', label: 'Open another here' }]),
      { value: 'move', label: 'Move it here' },
      { value: 'switch', label: `Go to “${other.name}”`, primary: true },
    ]);
  if (choice === 'new') { start(s, cmd, names, what); return true; }
  if (choice === 'switch') {
    manager.activate(other.id);
    manager.sessions.get(other.id)?.focusApp(names);
  } else if (choice === 'move') {
    move(s, other, names, cmd, what);
  }
  return false;
}

function start(s: Session, cmd: string, names: string[], what: string) {
  // Any app may turn out to run once (Electron apps, Flatpaks…): if the
  // launch ends at once without a window, look where it went.
  if (names.length) {
    launched.set(cmd, { s, names, what, at: performance.now() });
    recent.push({ session: s.id, names, at: performance.now() });
  }
  s.spawn(cmd);
}

/** A single-instance app running on the host's own desktop. */
async function onHost(s: Session, cmd: string, names: string[], what: string): Promise<boolean> {
  const profile = separateProfile(cmd, names);
  // This page may be shown by that very browser, on the host: closing it
  // there closes the page too.
  const ua = navigator.userAgent;
  const sameBrowser = names.some((n) => (FIREFOX.has(n) ? /Firefox\//.test(ua) : isSingle(n) && /Chrome\//.test(ua) && !NO_PROFILE.has(n)));
  const choice = await choose(`${what} is open on the host’s desktop`,
    `Only one copy of ${what} can run${profile ? ' per profile' : ''}, so its window would open there. `
      + `Close it there to open it here${profile ? ', or open it here with a separate WebDE profile (its own sign-ins, bookmarks and settings)' : ''}.`
      + (sameBrowser ? ` If you're viewing WebDE in ${what} on that computer, closing it closes this page too.` : ''),
    [
      { value: 'close', label: 'Close it there and open here', danger: sameBrowser },
      ...(profile ? [{ value: 'profile', label: 'Use a separate profile', primary: true }] : []),
    ]);
  if (choice === 'profile' && profile) { s.spawn(profile); return true; }
  if (choice !== 'close') return false;
  try {
    await api.closeHostApps(names);
  } catch (e: any) {
    toasts.show(`Couldn't close ${what}: ${e.message || e}`, 5000, 'critical');
    return false;
  }
  toasts.show(`Closing ${what} on the host…`, 3000);
  for (let i = 0; i < HOST_CLOSE_SECS; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    await manager.refresh();
    if (!manager.hostApps.some((a) => names.includes(a))) {
      // Its profile lock goes a moment after the process.
      await new Promise((r) => setTimeout(r, LOCK_RELEASE));
      start(s, cmd, names, what);
      toasts.show(`Starting ${what} here…`, 2500);
      return true;
    }
  }
  toasts.show(`${what} is still open on the host. It may be asking something there.`, 7000);
  return false;
}

/** The host reported that a launch ended within seconds. If no window of
 * it came here, it handed over to a copy elsewhere: say where. */
window.addEventListener('webde-spawn-exit', async (e) => {
  const { session, cmd, code } = (e as CustomEvent).detail as { session: string; cmd: string; code: number | null };
  // Closed there on purpose, to move it.
  if (closing.has(session)) return;
  const l = launched.get(cmd);
  if (!l) {
    if (code) quitAtOnce(cmd, code);
    return;
  }
  launched.delete(cmd);
  // Give a window that's on its way a moment.
  await new Promise((r) => setTimeout(r, WINDOW_GRACE));
  const came = [...l.s.wins.values()].some((w) => w.kind === 'toplevel' && !!w.appId && l.names.includes(w.appId.toLowerCase()));
  if (came) return;
  await manager.refresh();
  const other = sessionsRunning(l.names, l.s.id)[0];
  if (other) {
    const c = await choose(`${l.what} opened in “${other.name}”`, `It was already running there, and only one copy can run, so its window opened there. Move it here (it closes there and starts here), or go there.`, [
      { value: 'move', label: 'Move it here' },
      { value: 'switch', label: `Go to “${other.name}”`, primary: true },
    ]);
    if (c === 'move') move(l.s, other, l.names, cmd, l.what);
    else if (c === 'switch') { manager.activate(other.id); manager.sessions.get(other.id)?.focusApp(l.names); }
  } else if (manager.hostApps.some((a) => l.names.includes(a))) {
    onHost(l.s, cmd, l.names, l.what);
  } else if (code) {
    quitAtOnce(l.what, code);
  }
});

/** An app ended right after starting, with an error: say so (it would
 * otherwise just not appear). */
function quitAtOnce(what: string, code: number) {
  const why = code === 127 ? 'command not found' : `exit code ${code}`;
  toasts.show(`${what} closed right after starting (${why}). Its output is in the session's apps log: Settings → About → Logs.`, 8000);
}

/** Close an app in another session and start it here: following its
 * processes (an app in the tray outlives its windows). */
async function move(s: Session, other: SessionInfo, names: string[], cmd: string, what: string) {
  const pids = (other.app_groups || []).filter((g) => g.names.some((n) => names.includes(n))).map((g) => g.pid);
  const alive = async () => {
    await manager.refresh();
    const groups = manager.info(other.id)?.app_groups;
    // An old session reports names only, and one just started may not be
    // in its groups yet.
    if (!groups || !pids.length) return !!manager.info(other.id)?.apps?.some((a) => names.includes(a));
    return groups.some((g) => pids.includes(g.pid));
  };
  const ask = (mode: 'close' | 'term' | 'kill') => api.closeApps(other.id, { names, pids, mode });
  closing.add(other.id);
  try {
    try {
      await ask('close');
    } catch (e: any) {
      toasts.show(`Couldn't close ${what} in “${other.name}”: ${e.message || e}`, 5000, 'critical');
      return;
    }
    toasts.show(`Closing ${what} in “${other.name}”…`, 3000);
    const waitGone = async (secs: number) => {
      for (let i = 0; i < secs; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        if (!(await alive())) return true;
      }
      return false;
    };
    // Windows closed; an app that stays in the tray is asked to quit.
    let gone = await waitGone(END_WAIT.close);
    if (!gone) {
      const g = manager.info(other.id)?.app_groups?.filter((x) => pids.includes(x.pid)) || [];
      if (g.every((x) => x.windows === 0)) {
        await ask('term');
        gone = await waitGone(END_WAIT.terminate);
      } else {
        gone = await waitGone(END_WAIT.windows);
      }
    }
    if (!gone) {
      const force = await choose(`${what} is still running in “${other.name}”`, 'It may be asking something there, or not responding.', [
        { value: 'go', label: `Go to “${other.name}”` },
        { value: 'kill', label: 'Force quit and open here', danger: true },
      ]);
      if (force === 'go') { manager.activate(other.id); manager.sessions.get(other.id)?.focusApp(names); return; }
      if (force !== 'kill') return;
      await ask('kill');
      gone = await waitGone(END_WAIT.kill);
      if (!gone) { toasts.show(`Couldn't close ${what} in “${other.name}”.`, 6000, 'critical'); return; }
    }
    // Single-instance apps' locks go a moment after the process.
    await new Promise((r) => setTimeout(r, LOCK_RELEASE));
    // It isn't there any more, whatever was started there lately.
    for (let i = recent.length - 1; i >= 0; i--) if (recent[i].session === other.id && recent[i].names.some((n) => names.includes(n))) recent.splice(i, 1);
    start(s, cmd, names, what);
    toasts.show(`Starting ${what} here…`, 2500);
  } finally {
    // Its exit isn't one to report, whenever it comes.
    setTimeout(() => closing.delete(other.id), CLOSING_FOR);
  }
}
