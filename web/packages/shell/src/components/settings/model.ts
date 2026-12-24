// Settings as data: every setting says what it is (label, description,
// search words, its choices), where it's shown (section, group, advanced),
// where its value is kept, and how it's changed (a component). Settings,
// its search and links to one setting all work from this list.

import type { ComponentType } from 'react';
import type { LucideIcon } from 'lucide-react';

export type SectionId = 'appearance' | 'fonts' | 'desktop' | 'sound' | 'input' | 'shortcuts' | 'streaming' | 'apps' | 'sessions' | 'assistants' | 'devices' | 'remote' | 'system' | 'about';

/** Where a setting's value is kept.
 * - shell: the shell's settings (shell.json), the same in every browser
 * - browser: this browser only
 * - server: config.toml, for new sessions (saved with the Save bar)
 * - session: the session in front, at once (volumes)
 * - kiosk: the kiosk (WebDE on the server's own screen), at once
 * - account: devices, passwords and logins
 * - none: shows something or does something; nothing is kept */
export type Scope = 'shell' | 'browser' | 'server' | 'session' | 'kiosk' | 'account' | 'none';

/** What decides whether a setting is offered here. */
export interface Env {
  /** The kiosk runs: the server shows WebDE on its own screen. */
  kiosk: boolean;
  /** The kiosk has a touchpad. */
  touchpad: boolean;
  /** The browser can choose where sound plays. */
  pickOutput: boolean;
  mac: boolean;
  /** The Command key is used as Ctrl (macOS shortcuts). */
  macShortcuts: boolean;
  /** The wallpaper is an animated one, and so is the login screen's. */
  animated: boolean;
  animatedLogin: boolean;
}

export interface SettingDef {
  /** Stable: links to the setting use it. */
  id: string;
  section: SectionId;
  /** Heading it's under, within its section. */
  group?: string;
  label: string;
  description?: string;
  /** More words it's found by (synonyms, what other systems call it). */
  words?: string;
  /** Labels of its choices (found by them too). */
  choices?: readonly string[];
  /** Rarely changed: folded away at the end of its group until that's
   * opened (search finds it anyway). */
  advanced?: boolean;
  scope: Scope;
  /** row: text left, control right; stacked: control under the text;
   * bare: only the control (it has its own headings). */
  layout?: 'row' | 'stacked' | 'bare';
  /** Server settings (dotted names): where the value comes from is
   * shown, Reset goes back to the default, and the system can fix it. */
  keys?: string[];
  /** Only offered where this holds. */
  when?: (env: Env) => boolean;
  Control: ComponentType;
  /** Something to know about it on this machine, under the description. */
  Note?: ComponentType;
}

export interface SectionDef {
  id: SectionId;
  label: string;
  icon: LucideIcon;
  /** Words the whole section is found by. */
  words?: string;
  /** What it covers, or where its settings apply: a line under the title. */
  about?: string;
  /** Where most of its settings are kept, when that's the same for (nearly)
   * all: those of this browser only are marked in it. */
  scope?: Scope;
  /** It begins another kind of section: some room above it in the list. */
  gap?: boolean;
  /** Its headings, in order (any others come after them). */
  groups?: readonly GroupDef[];
}

export interface GroupDef {
  name: string;
  /** What its settings have in common. */
  about?: string;
  /** What its folded settings (`advanced`) are called together. */
  more?: string;
}

/** A group with its settings: those shown, and those folded away. */
export interface Group extends GroupDef { shown: SettingDef[]; folded: SettingDef[] }

/** A section's settings in their groups. Those without one come first. */
export function groupsOf(section: SectionDef, defs: readonly SettingDef[]): Group[] {
  const groups = new Map<string, Group>([{ name: '' }, ...(section.groups || [])].map((g) => [g.name, { ...g, shown: [], folded: [] }]));
  for (const d of defs) {
    if (d.section !== section.id) continue;
    const name = d.group || '';
    if (!groups.has(name)) groups.set(name, { name, shown: [], folded: [] });
    groups.get(name)![d.advanced ? 'folded' : 'shown'].push(d);
  }
  return [...groups.values()].filter((g) => g.shown.length || g.folded.length);
}

/** Old section names (links from before the regrouping). */
export const OLD_SECTIONS: Record<string, SectionId> = {
  bars: 'desktop', keyboard: 'input', kiosk: 'input',
};

export interface Match {
  def: SettingDef;
  score: number;
  /** Choices that matched, to show why it was found. */
  choices: string[];
}

const words = (q: string) => q.toLowerCase().split(/[\s,]+/).filter(Boolean);

/** The settings a search finds: every word of `query` has to appear in
 * the setting's label, description, search words, choices, group or
 * section name. Best first: where the words were found counts (label
 * over description), and a word at the start of a word counts more. */
export function search(query: string, defs: readonly SettingDef[], sections: readonly SectionDef[]): Match[] {
  const q = words(query);
  if (!q.length) return [];
  const sectionOf = new Map(sections.map((s) => [s.id, s]));
  const out: Match[] = [];
  for (const def of defs) {
    const section = sectionOf.get(def.section);
    const fields: [string, number][] = [
      [def.label, 8],
      [def.words || '', 5],
      [(def.choices || []).join(', '), 3],
      [def.group || '', 2],
      [`${section?.label || ''} ${section?.words || ''}`, 1],
      [def.description || '', 2],
    ];
    let score = 0;
    for (const w of q) {
      let best = 0;
      for (const [text, weight] of fields) {
        const t = text.toLowerCase();
        const i = t.indexOf(w);
        if (i < 0) continue;
        const start = i === 0 || !/[\p{L}\p{N}]/u.test(t[i - 1]);
        best = Math.max(best, weight * (start ? 2 : 1));
      }
      if (!best) { score = 0; break; }
      score += best;
    }
    if (!score) continue;
    if (def.advanced) score -= 0.5;
    const choices = (def.choices || []).filter((c) => q.some((w) => c.toLowerCase().includes(w)));
    out.push({ def, score, choices });
  }
  return out.sort((a, b) => b.score - a.score);
}

/** Matches grouped by section: the section with the best match first,
 * each section's matches best first. */
export function bySection(matches: Match[]): [SectionId, Match[]][] {
  const groups = new Map<SectionId, Match[]>();
  for (const m of matches) {
    const g = groups.get(m.def.section);
    if (g) g.push(m);
    else groups.set(m.def.section, [m]);
  }
  return [...groups];
}
