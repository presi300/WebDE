// The launcher's data: categories, search, the apps used most, and
// opening it from the keyboard.

import {
  Clapperboard, Code, Cpu, FileText, Gamepad2, Globe, GraduationCap, Palette, Shapes, SlidersHorizontal, Wrench,
  type LucideIcon,
} from 'lucide-react';
import type { App } from '@webde/client';

// ------------------------------------------------------------ categories

export interface Category {
  id: string;
  name: string;
  icon: LucideIcon;
  /** freedesktop.org categories that put an app here. */
  match: string[];
}

/** In the order shown. */
export const CATEGORIES: Category[] = [
  { id: 'internet', name: 'Internet', icon: Globe, match: ['Network', 'WebBrowser', 'Email', 'Chat', 'InstantMessaging'] },
  { id: 'games', name: 'Games', icon: Gamepad2, match: ['Game'] },
  { id: 'media', name: 'Sound & video', icon: Clapperboard, match: ['AudioVideo', 'Audio', 'Video'] },
  { id: 'graphics', name: 'Graphics', icon: Palette, match: ['Graphics'] },
  { id: 'office', name: 'Office', icon: FileText, match: ['Office'] },
  { id: 'development', name: 'Development', icon: Code, match: ['Development'] },
  { id: 'education', name: 'Education & science', icon: GraduationCap, match: ['Education', 'Science'] },
  { id: 'utilities', name: 'Accessories', icon: Wrench, match: ['Utility'] },
  { id: 'system', name: 'System', icon: Cpu, match: ['System'] },
  { id: 'settings', name: 'Settings', icon: SlidersHorizontal, match: ['Settings'] },
  { id: 'other', name: 'Other', icon: Shapes, match: [] },
];

/** Which category wins when an app names several (a game that is also
 * "Network" is a game; a settings tool that is also "System" is settings). */
const PRIORITY = ['games', 'development', 'graphics', 'media', 'office', 'education', 'internet', 'settings', 'system', 'utilities'];

/** The one category an app is listed under. */
export function categoryOf(a: App): string {
  for (const id of PRIORITY) {
    const c = CATEGORIES.find((x) => x.id === id)!;
    if (a.categories.some((x) => c.match.includes(x))) return id;
  }
  return 'other';
}

// ------------------------------------------------------------ search

const words = (q: string) => q.toLowerCase().split(/\s+/).filter(Boolean);
const parts = (s: string) => s.toLowerCase().split(/[\s\-_.:/()]+/).filter(Boolean);

/** How well a word matches an app: lower is better, -1 not at all. Its
 * name counts most, then what kind of app it is and its keywords, then
 * its description, command and categories. */
function wordRank(a: App, w: string): number {
  const name = a.name.toLowerCase();
  if (name.startsWith(w)) return 0;
  if (parts(a.name).some((p) => p.startsWith(w))) return 1;
  if (name.includes(w)) return 2;
  const kinds = [a.generic_name, ...a.keywords];
  if (kinds.some((k) => parts(k).some((p) => p.startsWith(w)))) return 3;
  if (kinds.some((k) => k.toLowerCase().includes(w))) return 4;
  if (a.comment.toLowerCase().includes(w)) return 5;
  if (a.exec.toLowerCase().includes(w) || a.id.toLowerCase().includes(w)) return 6;
  if (a.categories.some((c) => c.toLowerCase().startsWith(w))) return 7;
  return -1;
}

/** The apps every word of the query matches, best first (ties: the more
 * used, then by name). */
export function searchApps(apps: App[], query: string): App[] {
  const q = words(query);
  if (!q.length) return apps;
  const uses = loadUses();
  const found: { a: App; rank: number }[] = [];
  for (const a of apps) {
    let rank = 0;
    for (const w of q) {
      const r = wordRank(a, w);
      if (r < 0) { rank = -1; break; }
      rank += r;
    }
    if (rank >= 0) found.push({ a, rank });
  }
  return found
    .sort((x, y) => x.rank - y.rank || useScore(uses, y.a.id) - useScore(uses, x.a.id) || x.a.name.localeCompare(y.a.name))
    .map((x) => x.a);
}

// ------------------------------------------------------------ frequent

const USES_KEY = 'webde.launches';
/** A launch counts half as much after this long. */
const USES_HALF_LIFE_MS = 14 * 24 * 3600 * 1000;
/** Apps not started for this long drop out of the record. */
const USES_FORGET_MS = 120 * 24 * 3600 * 1000;

type Uses = Record<string, { score: number; at: number }>;

function loadUses(): Uses {
  try { return JSON.parse(localStorage.getItem(USES_KEY) || '{}') as Uses; } catch { return {}; }
}

function useScore(uses: Uses, id: string, now = Date.now()) {
  const u = uses[id];
  return u ? u.score * 0.5 ** ((now - u.at) / USES_HALF_LIFE_MS) : 0;
}

/** An app was started from the launcher (kept in this browser). */
export function recordLaunch(id: string) {
  const uses = loadUses(), now = Date.now();
  uses[id] = { score: useScore(uses, id, now) + 1, at: now };
  for (const [k, u] of Object.entries(uses)) if (now - u.at > USES_FORGET_MS) delete uses[k];
  localStorage.setItem(USES_KEY, JSON.stringify(uses));
}

/** The apps started most (and lately), at most `n`. */
export function frequentApps(apps: App[], n: number): App[] {
  const uses = loadUses();
  return apps
    .map((a) => ({ a, s: useScore(uses, a.id) }))
    .filter((x) => x.s > 0.2)
    .sort((x, y) => y.s - x.s)
    .slice(0, n)
    .map((x) => x.a);
}

// ------------------------------------------------------------ the keyboard

const openers = new Set<() => void>();

/** The bar's app menu opens (or closes) when asked from the keyboard;
 * returns the way to stop. */
export function onLauncherKey(fn: () => void) {
  openers.add(fn);
  return () => { openers.delete(fn); };
}

/** Super on its own (pressed and let go with nothing else), or Alt+F1,
 * opens the launcher, as on other desktops. Super still reaches the app;
 * Alt+F1 doesn't. (Where the browser or the system keeps these keys,
 * they never get here: then it's the bar's button.) */
export function installLauncherKeys() {
  let superAlone = false;
  window.addEventListener('keydown', (e) => {
    const first = openers.values().next().value;
    if (e.key === 'Meta' || e.key === 'OS') { superAlone = !e.repeat && !e.ctrlKey && !e.altKey && !e.shiftKey; return; }
    superAlone = false;
    if (e.code === 'F1' && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && first) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) first();
    }
  }, true);
  window.addEventListener('keyup', (e) => {
    if ((e.key === 'Meta' || e.key === 'OS') && superAlone) {
      superAlone = false;
      openers.values().next().value?.();
    }
  }, true);
  window.addEventListener('pointerdown', () => { superAlone = false; }, true);
  window.addEventListener('blur', () => { superAlone = false; });
}
