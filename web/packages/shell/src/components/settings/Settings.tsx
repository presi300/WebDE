// The Settings window: sections on the left with a search over every
// setting above them; the section (or the search's results) on the right;
// a Save bar while system settings have unsaved changes. Loaded on first
// use (its own chunk).

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Bot, ChevronRight, Globe, Info, Keyboard, KeyRound, Layers, LayoutGrid, MonitorCog, MonitorPlay, Palette, PanelBottom, SearchX, Server as ServerIcon, Type, Volume2 } from 'lucide-react';
import { canPickOutput, equal, getPath, isMac, keyPrefs, type Session, type Win } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { ActionBar, Badge, Button, cls, Fold, Icon, NavList, revealSection, scrollToShow, SearchField, Section, SettingRow, SidebarLayout } from '@webde/kit';
import { appearance } from './appearance';
import { apps } from './apps';
import { LabelContext } from './controls';
import { desktop } from './desktop';
import { fonts } from './fonts';
import { KIOSK_GROUPS } from './Kiosk';
import { input } from './input';
import { shortcutSettings } from './shortcuts';
import { streaming } from './streaming';
import { bySection, groupsOf, OLD_SECTIONS, search, type Env, type Scope, type SectionDef, type SettingDef, type SectionId } from './model';
import { assistants } from './assistants';
import { remote } from './remote';
import { sound } from './sound';
import { shaderOf } from '../../shell/wallpapers';
import { useShell } from '../../shell/config';
import { SettingsState, useLoaded, type Server } from './state';
import { system } from './system';
import './settings.css';

const DEFAULTS_GROUP = { name: 'Defaults for other browsers', about: 'New browsers use these settings until you change them there.', more: 'Default settings' };
const EVERY_BROWSER = 'These settings are the same in every browser.';

export const SECTIONS: SectionDef[] = [
  {
    id: 'appearance', label: 'Appearance', icon: Palette, words: 'look theme style', scope: 'shell',
    about: 'These settings are the same in every browser, except those marked “This browser”.',
    groups: [
      { name: 'Colours', more: 'App colours' }, { name: 'Wallpaper' }, { name: 'Effects' }, { name: 'Windows', more: 'More window settings' },
      { name: 'Apps' }, { name: 'Clock' }, { name: 'Screensaver' }, { name: 'Login screen' },
    ],
  },
  { id: 'fonts', label: 'Fonts & cursors', icon: Type, words: 'text pointer mouse', scope: 'shell', about: EVERY_BROWSER },
  { id: 'desktop', label: 'Desktop & bars', icon: PanelBottom, words: 'panel taskbar', scope: 'shell', about: EVERY_BROWSER },
  {
    id: 'input', label: 'Displays & input', icon: MonitorCog, words: 'screen keyboard mouse', scope: 'server', gap: true,
    about: 'Changes to the keyboard layout apply to new sessions, after you save them.',
    groups: [
      { name: 'Keyboard' },
      ...KIOSK_GROUPS.map((name) => ({ name })),
      { name: 'Tests', about: 'Use these if keys or the mouse don’t work in apps as expected.', more: 'Key and mouse tests' },
      DEFAULTS_GROUP,
    ],
  },
  { id: 'shortcuts', label: 'Keyboard shortcuts', icon: Keyboard, words: 'keybindings hotkeys keys' },
  {
    id: 'sound', label: 'Sound', icon: Volume2, words: 'audio volume',
    about: 'Each session has its own volumes. The speakers, microphone and camera are chosen for this browser.',
    groups: [{ name: 'Volume' }, { name: 'This device' }, { name: 'Sessions' }, DEFAULTS_GROUP],
  },
  {
    id: 'streaming', label: 'Streaming', icon: MonitorPlay, words: 'stream quality video network bandwidth fps frame rate resolution latency', scope: 'browser',
    about: 'These settings apply to this browser. Changes take effect immediately.',
    groups: [
      { name: 'Performance' }, { name: 'Picture', more: 'Motion and video' }, { name: 'Sound' },
      { name: 'Games, videos and full screen', about: 'These replace the settings above for games, videos and full-screen windows. Press Super+G to change them while you play.' },
      { name: 'Defaults', about: 'New browsers use the server’s defaults until you change them there.', more: 'Defaults for other browsers' },
    ],
  },
  {
    id: 'apps', label: 'Apps', icon: LayoutGrid, words: 'applications programs', gap: true,
    about: 'Pinned apps are the same in every browser. The other settings apply to new sessions, after you save them.',
    groups: [{ name: 'Pinned apps' }, { name: 'Startup' }, { name: 'Folders' }, { name: 'Compatibility', more: 'More compatibility settings' }],
  },
  {
    id: 'sessions', label: 'Sessions', icon: Layers, words: 'desktops',
    about: 'A session is a desktop with its own apps that runs on the server. Sessions keep running when you close the tab.',
  },
  {
    id: 'assistants', label: 'Assistants', icon: Bot, words: 'ai mcp claude agent bot chat',
    about: 'AI assistants, such as Claude Code, can open apps, see their windows, click and type. They connect using MCP.',
    groups: [{ name: 'Access' }, { name: 'Added assistants', more: 'Limits' }, { name: 'Guidance' }, { name: 'Chat' }],
  },
  {
    id: 'devices', label: 'Devices & login', icon: KeyRound, words: 'sign-in security account', gap: true,
    about: 'The browsers that can use WebDE, and how they log in.',
    groups: [{ name: 'Logged-in devices' }, { name: 'Add a device', more: 'Rules for new devices' }, { name: 'Password and services', more: 'Time limits' }],
  },
  {
    id: 'remote', label: 'Remote access', icon: Globe, words: 'vpn tailscale wireguard network away internet',
    about: 'How other devices reach WebDE on this server.',
    groups: [
      { name: 'This browser' },
      { name: 'Tailscale', about: 'Tailscale is a private network between your devices. With it, you can reach WebDE from anywhere with a trusted certificate.', more: 'More Tailscale settings' },
      { name: 'VPNs', more: 'More VPN settings' }, { name: 'Networks' },
    ],
  },
  {
    id: 'system', label: 'System', icon: ServerIcon, words: 'server', about: 'The server’s settings apply after you save them.',
    groups: [{ name: 'This device' }, { name: 'Server' }, { name: 'Troubleshooting', more: 'More troubleshooting settings' }, { name: 'Saved settings' }],
  },
  { id: 'about', label: 'About', icon: Info, words: 'help version build commit' },
];

export const SETTINGS: SettingDef[] = [...appearance, ...fonts, ...desktop, ...sound, ...input, ...shortcutSettings, ...streaming, ...apps, ...system, ...assistants, ...remote];

const SCOPE_BADGE: Partial<Record<Scope, [string, string]>> = {
  browser: ['This browser', 'This setting is kept by this browser only'],
  server: ['Server', 'This setting is kept on the server and applies after you save it'],
  kiosk: ['Kiosk', 'This setting is for the kiosk, WebDE on the server’s own screen'],
  session: ['This session', 'This setting is for the current session'],
};

/** Where a system setting's value comes from, when that's not your own
 * choice or the built-in default. */
const SOURCE_BADGE: Record<string, [string, string]> = {
  defaults: ['System default', 'This value comes from the system defaults file'],
  env: ['System default', 'This value comes from an environment variable'],
  flag: ['Set at launch', 'Set by a launch option, so it can’t be changed here while WebDE is running.'],
};

/** A group's folded settings, as remembered while the window is open. */
const foldKey = (section: SectionId, group = '') => `${section}/${group}`;
const foldOf = (d: SettingDef) => foldKey(d.section, d.group);
/** What a link to a group in the open section goes by. */
const groupId = (name: string) => `settings-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;

export default function Settings({ s, w }: { s: Session; w: Win }) {
  return <SettingsState session={s}><SettingsWindow w={w} /></SettingsState>;
}

function useEnv(): Env {
  useEmitter(keyPrefs);
  const { server, kiosk } = useLoaded();
  const { theme, login } = useShell();
  return {
    kiosk: !!server?.info.kiosk,
    touchpad: !!kiosk?.info.inputs?.some((i) => i.type === 'touchpad'),
    pickOutput: canPickOutput(),
    mac: isMac,
    macShortcuts: isMac && keyPrefs.value.cmd === 'ctrl',
    animated: !!shaderOf(theme.wallpaper),
    // (Empty: the desktop's.)
    animatedLogin: !!shaderOf(login.wallpaper || theme.wallpaper),
  };
}

function SettingsWindow({ w }: { w: Win }) {
  const props = w.web?.props as { section?: string; setting?: string; at?: number } | undefined;
  const asked = props?.section ? (OLD_SECTIONS[props.section] || props.section) as SectionId : undefined;
  const linked = props?.setting ? SETTINGS.find((d) => d.id === props.setting) : undefined;
  const want: SectionId = linked?.section || asked || 'appearance';

  const [section, setSection] = useState<SectionId>(want);
  const [query, setQuery] = useState('');
  const [target, setTarget] = useState<string | null>(linked?.id ?? null);
  const [unfolded, setUnfolded] = useState<Set<string>>(() => new Set(linked?.advanced ? [foldOf(linked)] : []));
  const searchRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const { server } = useLoaded();
  const env = useEnv();

  const shown = useMemo(() => SETTINGS.filter((d) => !d.when || d.when(env)), [env.kiosk, env.touchpad, env.pickOutput, env.macShortcuts, env.animated, env.animatedLogin]);
  const sections = SECTIONS.map((x) => ({ ...x, groups: groupsOf(x, shown) })).filter((x) => x.groups.length);
  const items = sections.map((x) => {
    const links = x.groups.filter((g) => g.name).map((g) => ({ id: groupId(g.name), label: g.name }));
    return { ...x, links: links.length > 1 ? links : undefined };
  });
  const results = useMemo(() => search(query, shown, SECTIONS), [query, shown]);

  /** Show one setting in its section (unfolding its group for it). */
  const show = (def: SettingDef) => {
    setQuery('');
    setSection(def.section);
    if (def.advanced) setUnfolded((a) => new Set(a).add(foldOf(def)));
    setTarget(def.id);
  };
  const open = (id: SectionId) => { setQuery(''); setSection(id); setTarget(null); bodyRef.current?.scrollTo(0, 0); };

  // Opened again (at a section or a setting).
  useEffect(() => {
    if (!props?.at) return;
    if (linked) show(linked);
    else open(want);
  }, [props?.at]);

  // A link's setting: scrolled to and marked for a moment.
  useEffect(() => {
    if (!target) return;
    scrollToShow(bodyRef.current, bodyRef.current?.querySelector(`[data-setting="${CSS.escape(target)}"]`), 'center');
    const t = setTimeout(() => setTarget(null), 2500);
    return () => clearTimeout(t);
  }, [target, section]);

  useEffect(() => { if (query) bodyRef.current?.scrollTo(0, 0); }, [query]);

  return (
    <SidebarLayout className="settings" bodyClassName="settings-body" bodyRef={bodyRef} onKeyDown={(e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); searchRef.current?.focus(); searchRef.current?.select(); }
    }}
      sidebar={
        <NavList className="settings-nav" label="Settings sections" items={items} value={query ? '' : section} onChange={(id) => open(id as SectionId)}
          onLink={(id) => revealSection(bodyRef.current, id)}
          header={<SearchField ref={searchRef} value={query} onChange={setQuery} placeholder="Search settings" aria-label="Search settings"
            onEnter={() => { if (results[0]) show(results[0].def); }} />} />
      }
      footer={server?.changes && <SaveBar server={server} />}>
      {query.trim()
        ? <Results query={query} results={results} show={show} />
        : <SectionView sec={SECTIONS.find((x) => x.id === section)!} defs={shown} target={target}
            unfolded={unfolded} toggle={(fold) => setUnfolded((a) => { const n = new Set(a); if (!n.delete(fold)) n.add(fold); return n; })} />}
    </SidebarLayout>
  );
}

function SaveBar({ server }: { server: Server }) {
  const n = Object.keys(flatten(server.changes)).length;
  return (
    <ActionBar className="settings-save" label="Unsaved changes"
      message={<><b>{n === 1 ? '1 setting changed' : `${n} settings changed`}</b> <span className="k-weak">Save to apply the changes to new sessions.</span></>}
      actions={<>
        <Button onClick={server.discard}>Discard</Button>
        <Button variant="primary" disabled={server.saving} onClick={server.save}>{server.saving ? 'Saving…' : 'Save'}</Button>
      </>} />
  );
}

/** Dotted names of what an object of changes holds. */
function flatten(o: unknown, prefix = ''): Record<string, unknown> {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return { [prefix]: o };
  return Object.entries(o).reduce((acc, [k, v]) => ({ ...acc, ...flatten(v, prefix ? `${prefix}.${k}` : k) }), {});
}

function Results({ query, results, show }: { query: string; results: ReturnType<typeof search>; show: (d: SettingDef) => void }) {
  if (!results.length) {
    return (
      <div className="settings-empty">
        <Icon icon={SearchX} size={40} />
        <p><b>No settings match “{query.trim()}”</b></p>
        <p className="k-weak">Try another word, such as “wallpaper”, “microphone” or “keyboard”.</p>
      </div>
    );
  }
  return (
    <>
      <h2 className="settings-title">{results.length === 1 ? '1 setting found' : `${results.length} settings found`}</h2>
      {bySection(results).map(([id, matches]) => {
        const sec = SECTIONS.find((x) => x.id === id)!;
        return (
          <Section key={id} title={sec.label}>
            {matches.map((m) => <SettingView key={m.def.id} def={m.def} highlight={query} choices={m.choices} inResults onShow={() => show(m.def)} />)}
          </Section>
        );
      })}
    </>
  );
}

function SectionView({ sec, defs, target, unfolded, toggle }: {
  sec: SectionDef; defs: SettingDef[]; target: string | null; unfolded: Set<string>; toggle: (fold: string) => void;
}) {
  const view = (d: SettingDef, titled = false) => <SettingView key={d.id} def={d} target={target === d.id} titled={titled} mark={d.scope === 'browser' && !!sec.scope && sec.scope !== 'browser'} />;
  return (
    <>
      {sec.id !== 'about' && <h2 className="settings-title">{sec.label}</h2>}
      {sec.about && <p className="settings-about k-weak">{sec.about}</p>}
      {groupsOf(sec, defs).map((g) => {
        const fold = foldKey(sec.id, g.name);
        // A picker or list named like its group isn't named twice.
        const [first] = g.shown, titled = first?.label === g.name && first.layout === 'stacked' && !first.keys;
        const rows = <>
          {g.shown.map((d) => view(d, titled && d === first))}
          {g.folded.length > 0 && (
            <Fold title={g.more || 'More settings'} count={g.folded.length} open={unfolded.has(fold)} onToggle={() => toggle(fold)}>{g.folded.map((d) => view(d))}</Fold>
          )}
        </>;
        return g.name
          ? <Section key={g.name} id={groupId(g.name)} title={g.name} description={g.about ?? (titled ? first.description : undefined)}>{rows}</Section>
          : <div key="" className="k-section">{rows}</div>;
      })}
    </>
  );
}

/** One setting: its row (label, description, control), with where its
 * value comes from and Reset for system settings. In search results,
 * whole panels are links to where they are. `titled`: its group's heading
 * names and describes it; `mark`: say that it's this browser's only. */
function SettingView({ def, highlight, choices = [], target, titled, mark, inResults, onShow }: {
  def: SettingDef; highlight?: string; choices?: string[]; target?: boolean; titled?: boolean; mark?: boolean; inResults?: boolean; onShow?: () => void;
}) {
  const { server, serverError, kiosk, kioskError } = useLoaded();
  const needsServer = !!def.keys;
  const needsKiosk = def.scope === 'kiosk';
  const asLink = inResults && (def.layout === 'bare' || (def.layout === 'stacked' && !def.keys));

  let control: ReactNode;
  const badges: ReactNode[] = [];
  let reason: string | undefined;
  if (asLink) {
    control = <Button size="sm" variant="plain" icon={ChevronRight} onClick={onShow}>Show</Button>;
  } else if (needsServer && !server) {
    control = serverError ? <span className="k-error">{serverError}</span> : <span className="k-weak">Loading…</span>;
  } else if (needsKiosk && !kiosk) {
    control = kioskError ? <span className="k-error">{kioskError}</span> : <span className="k-weak">Loading…</span>;
  } else {
    control = <LabelContext.Provider value={def.label}><def.Control /></LabelContext.Provider>;
    if (needsServer && server) {
      const keys = def.keys!;
      const { info, draft } = server;
      const locked = keys.some((k) => info.locked.includes(k));
      const fixed = locked || keys.some((k) => info.sources[k] === 'flag');
      const changed = keys.some((k) => !equal(getPath(draft, k), getPath(info.defaults, k)));
      // A system default is marked while the value still is one.
      const source = keys.map((k) => info.sources[k]).find((s) => s === 'flag' || ((s === 'defaults' || s === 'env') && !changed));
      const [text, title] = locked ? ['Managed', 'Managed by the system configuration, so it can’t be changed here.'] : (source && SOURCE_BADGE[source]) || [];
      if (text) badges.push(<Badge key="source" title={title}>{text}</Badge>);
      if (fixed) { control = <fieldset disabled className="set-fixed">{control}</fieldset>; reason = title; }
      else if (changed) control = <>{control}<Button size="sm" variant="plain" title="Reset to the default" onClick={() => server.reset(keys)}>Reset</Button></>;
    }
  }
  const scope = (inResults || mark) && SCOPE_BADGE[def.scope];
  if (scope && !badges.length) badges.push(<Badge key="scope" title={scope[1]}>{scope[0]}</Badge>);

  if ((def.layout === 'bare' || titled) && !inResults) {
    return <div className={cls('settings-bare', target && 'k-target')} data-setting={def.id}>{titled && def.Note && <def.Note />}{control}</div>;
  }
  // In results, its group says which of the same names this is.
  const description = [inResults && def.group && `Under ${def.group}.`, def.description, choices.length ? `Options: ${choices.join(', ')}.` : ''].filter(Boolean).join(' ') || undefined;
  return (
    <SettingRow id={def.id} label={def.label} description={description} highlight={highlight} target={target}
      stacked={!inResults ? def.layout === 'stacked' : def.layout === 'stacked' && !asLink}
      note={def.Note && !asLink && <def.Note />}
      badge={badges.length ? <span className="settings-badges">{badges}</span> : undefined} disabledReason={reason}>
      {control}
    </SettingRow>
  );
}
