// This browser's shortcuts as a file, to keep or to use in another browser.
// Apps' own shortcuts aren't in it: the server keeps those.

import { shortcuts, type Binding, type Step } from './shortcuts';

/** Marks the file as one of these. */
const KIND = 'shortcuts';
/** Goes up when an older WebDE couldn't read the file any more. */
const VERSION = 1;

/** What a shortcuts file holds. */
export interface ShortcutsFile {
  list: Binding[];
  /** The defaults the list had been offered, for `shortcuts.set`. */
  offered?: string[];
  /** How many were left out: this shell doesn't know what they do. */
  unknown: number;
}

/** This browser's shortcuts (the defaults, if unchanged) as a file's text. */
export function shortcutsFile(): string {
  return JSON.stringify({ webde: KIND, version: VERSION, shortcuts: shortcuts.bindings, offered: shortcuts.offered }, null, 2) + '\n';
}

type Fields = Record<string, unknown>;
const isObject = (v: unknown): v is Fields => !!v && typeof v === 'object' && !Array.isArray(v);

/** Those of `names` that are text in `from`. */
function texts<K extends string>(from: Fields, names: readonly K[]): Partial<Record<K, string>> {
  return Object.fromEntries(names.flatMap((n) => (typeof from[n] === 'string' ? [[n, from[n]]] : []))) as Partial<Record<K, string>>;
}

function step(v: unknown): Step[] {
  if (!isObject(v) || typeof v.action !== 'string') return [];
  return [{ action: v.action, ...texts(v, ['command', 'app', 'send', 'ref']), ...(typeof v.ms === 'number' ? { ms: v.ms } : {}) }];
}

/** A file's text read back, with only the fields known here; null if it
 * isn't a shortcuts file this WebDE can read. */
export function parseShortcuts(text: string): ShortcutsFile | null {
  let file: unknown;
  try { file = JSON.parse(text); } catch { return null; }
  if (!isObject(file) || file.webde !== KIND || typeof file.version !== 'number' || file.version > VERSION || !Array.isArray(file.shortcuts)) return null;
  const list = file.shortcuts.flatMap((b: unknown): Binding[] => (
    !isObject(b) || typeof b.keys !== 'string' || typeof b.action !== 'string' || !shortcuts.actions.has(b.action) ? []
      : [{ keys: b.keys, action: b.action, ...texts(b, ['name', 'command', 'app', 'send', 'notify', 'id']), ...(Array.isArray(b.steps) ? { steps: b.steps.flatMap(step) } : {}) }]
  ));
  return {
    list,
    offered: Array.isArray(file.offered) ? file.offered.filter((id) => typeof id === 'string') : undefined,
    unknown: file.shortcuts.length - list.length,
  };
}

/** Whether a shortcut runs a command, itself or in a step. */
export const runsCommands = (b: Binding) => [b, ...(b.steps ?? [])].some((x) => shortcuts.actions.get(x.action)?.takesCommand);

/** Two shortcuts that are the same, whatever the order of their fields. */
const same = (a: Binding, b: Binding) => {
  const text = (x: Binding) => JSON.stringify(Object.entries(x).sort(([m], [n]) => (m < n ? -1 : 1)));
  return text(a) === text(b);
};

/** Adds `list` to this browser's shortcuts: how many were added, and how
 * many weren't as their keys do something else here. Several on the same
 * keys (a multibind's) are added together. */
export function addShortcuts(list: Binding[]): { added: number; taken: number } {
  const mine = shortcuts.bindings;
  const fresh = list.filter((b) => !mine.some((m) => same(m, b)));
  const added = fresh.filter((b) => !b.keys || !mine.some((m) => m.keys === b.keys));
  if (added.length) shortcuts.set([...mine, ...added]);
  return { added: added.length, taken: fresh.length - added.length };
}
