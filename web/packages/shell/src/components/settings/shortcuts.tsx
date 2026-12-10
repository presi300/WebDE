// Settings → Keyboard shortcuts: one list of every shortcut (the shell's
// actions, keys sent to apps, commands and sequences, kept per browser;
// apps' own, kept on the host), then (in the kiosk) the ones this
// machine's own keyboard handles.

import { useState } from 'react';
import { shortcuts, type App, type Binding } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { AppWindow, ArrowRightToLine, Combine, LayoutGrid, ListOrdered, Plus, SquareTerminal, TriangleAlert, type LucideIcon } from 'lucide-react';
import { Button, Chip, Icon, Menu, Popover, SearchField, usePopover } from '../../kit';
import { kindOf, type Kind } from '../../shell/shortcuts';
import { keysNote, useApps } from '../AppShortcuts';
import { appLabel } from '../bar/apps';
import { AppIcon } from '../ui';
import { kioskShortcuts } from '../Kiosk';
import { AppShortcutEditor, bindingNote, blank, detailOf, KeysOrNone, KIND_NAMES, ownOf, ShortcutEditor, titleOf } from './shortcutEditor';
import { useLoaded } from './state';
import type { SettingDef } from './model';

type RowKind = Kind | 'app';

const ICONS: Record<RowKind, LucideIcon> = { shell: LayoutGrid, app: AppWindow, send: ArrowRightToLine, command: SquareTerminal, sequence: ListOrdered, multi: Combine };
/** On each row's chip. */
const ROW_NAMES: Record<RowKind, string> = { shell: 'Shell', app: 'App’s own', send: 'Send to app', command: 'Command', sequence: 'Sequence', multi: 'Multibind' };
const FILTERS: [RowKind | 'all', string][] = [['all', 'All'], ['shell', 'Shell'], ['app', 'Apps’ own'], ['send', 'Send to app'], ['command', 'Commands'], ['sequence', 'Sequences'], ['multi', 'Multibinds']];
const ADD_WHAT: Record<RowKind, string> = {
  shell: 'Something WebDE does: open Apps, switch windows, close, maximize or minimize the window in front, log out.',
  send: 'Presses keys in a running app, wherever you are, for apps that can’t ask for shortcuts. Press and let go only.',
  command: 'Runs a command in this session, like a launcher entry.',
  sequence: 'Several of these, one after another, from one shortcut. It can show a notification.',
  multi: 'Runs every shortcut on its keys at once, WebDE’s and apps’ own, not only the first. It can show a notification.',
  app: 'Apps that support it ask for their shortcuts themselves (push to talk…), and you choose the keys then.',
};

/** Why apps can't ask for their own shortcuts in this session. */
const PROBLEMS: Record<string, string> = {
  dbus_off: 'Apps can’t ask for their own shortcuts in this session: Session D-Bus is off (Settings → Apps).',
  no_bus: 'Apps can’t ask for their own shortcuts in this session: its D-Bus didn’t start. Is dbus-daemon installed on the server? The session’s log has more (Settings → About → Logs).',
  no_backend: 'Apps can’t ask for their own shortcuts in this session: WebDE’s portal didn’t start. The session’s log has more (Settings → About → Logs).',
  no_portal: 'Apps can’t ask for their own shortcuts: xdg-desktop-portal isn’t installed on the server.',
};

interface Row {
  id: string;
  kind: RowKind;
  keys: string;
  title: string;
  detail: string;
  note: { tone: 'error' | 'weak'; text: string } | null;
  /** The app it's for (sent keys, an app's own), by id. */
  app?: string;
  open: () => void;
}

/** Rows under a heading: WebDE's own (no app), then each app's. */
interface Group {
  key: string;
  name: string;
  icon?: string;
  rows: Row[];
}

function grouped(rows: Row[], apps: App[]): Group[] {
  const mine: Group = { key: '', name: 'WebDE', rows: [] };
  const byApp = new Map<string, Group>();
  for (const r of rows) {
    if (!r.app) { mine.rows.push(r); continue; }
    const a = apps.find((x) => x.id.toLowerCase() === r.app!.toLowerCase());
    const key = (a?.id ?? r.app).toLowerCase();
    let g = byApp.get(key);
    if (!g) byApp.set(key, g = { key, name: appLabel(r.app, apps), icon: a?.icon || r.app, rows: [] });
    g.rows.push(r);
  }
  const others = [...byApp.values()].sort((x, y) => x.name.localeCompare(y.name));
  return [...(mine.rows.length ? [mine] : []), ...others];
}

type Editing = { binding: Binding; index: number | null } | { app: string; id: string } | null;

function AllShortcuts() {
  useEmitter(shortcuts);
  const s = useLoaded().session;
  useEmitter(s);
  const apps = useApps();
  const [show, setShow] = useState<RowKind | 'all'>('all');
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<Editing>(null);
  const [addAt, toggleAdd, closeAdd] = usePopover();

  const list = shortcuts.bindings;
  const own = ownOf(s);
  const rows: Row[] = [
    ...list.map((b, i): Row => ({
      id: `b${i}`, kind: kindOf(b.action), keys: b.keys, title: titleOf(b, apps), detail: detailOf(b, apps, own, i),
      note: bindingNote(b.keys, i, list, b.action),
      app: b.action === 'send' ? b.app : undefined,
      open: () => setEditing({ binding: b, index: i }),
    })),
    ...own.map((x, i): Row => ({
      id: `a${x.app}/${x.id}`, kind: 'app', keys: x.keys, title: x.what, detail: `${appLabel(x.app, apps)} asked for this. Held down, it stays held.`,
      note: x.keys ? keysNote(x.keys, own.slice(0, i), apps) : null,
      app: x.app,
      open: () => setEditing({ app: x.app, id: x.id }),
    })),
  ];
  const q = query.trim().toLowerCase();
  const found = q ? rows.filter((r) => `${r.title} ${r.detail} ${r.keys} ${ROW_NAMES[r.kind]}`.toLowerCase().includes(q)) : rows;
  const shown = found.filter((r) => show === 'all' || r.kind === show);
  const count = (k: RowKind | 'all') => found.filter((r) => k === 'all' || r.kind === k).length;

  const addKinds: RowKind[] = ['shell', 'send', 'command', 'sequence', 'multi', 'app'];
  return (
    <div className="sc-page">
      <p className="sc-intro k-weak">
        Keys WebDE catches before the app in front gets them. This browser keeps them, except apps’ own, which the server keeps for every browser.
        Any key that isn’t here goes to the app.
      </p>
      <div className="sc-toolbar">
        <SearchField className="sc-search" value={query} onChange={setQuery} placeholder="Find a shortcut" aria-label="Find a shortcut" />
        <span className="sc-spacer" />
        <Button variant="primary" icon={Plus} aria-expanded={!!addAt} onClick={toggleAdd}>Add a shortcut</Button>
        {addAt && (
          <Popover anchor={addAt} onClose={closeAdd} label="Add a shortcut" className="sc-add">
            <Menu label="Add a shortcut" onDone={closeAdd} items={addKinds.map((k) => ({
              label: k === 'app' ? 'App’s own' : KIND_NAMES[k], icon: ICONS[k], description: ADD_WHAT[k], disabled: k === 'app',
              action: k === 'app' ? undefined : () => setEditing({ binding: blank(k), index: null }),
            }))} />
          </Popover>
        )}
      </div>
      <div className="sc-filters" role="group" aria-label="Show">
        {FILTERS.map(([k, label]) => (
          <Chip key={k} on={show === k} onChange={() => setShow(k)}>{label}<span className="sc-count">{count(k)}</span></Chip>
        ))}
      </div>
      {s?.appShortcutsProblem && (show === 'all' || show === 'app') && (
        <p className="sc-warning" role="status"><Icon icon={TriangleAlert} size="sm" />{PROBLEMS[s.appShortcutsProblem]}</p>
      )}
      {shown.length ? grouped(shown, apps).map((g, _, all) => (
        <section key={g.key} className="sc-group" aria-label={g.name}>
          {all.length > 1 && (
            <h4 className="sc-group-head">
              {g.key ? <AppIcon name={g.icon} label={g.name} size={20} /> : <Icon icon={LayoutGrid} size="sm" />}
              {g.name}
            </h4>
          )}
        <div className="sc-list" role="list" aria-label={`${g.name}: shortcuts`}>
          {g.rows.map((r) => (
            <button key={r.id} type="button" role="listitem" className="sc-row" onClick={r.open}>
              <span className="sc-keys"><KeysOrNone keys={r.keys} /></span>
              <span className="sc-text">
                <span className="sc-title">{r.title}</span>
                {r.detail && <span className="sc-detail">{r.detail}</span>}
                {r.note && <span className={`sc-row-note k-${r.note.tone}`}>{r.note.text}</span>}
              </span>
              <span className="sc-kind"><Icon icon={ICONS[r.kind]} size={12} />{ROW_NAMES[r.kind]}</span>
            </button>
          ))}
        </div>
        </section>
      )) : (
        <p className="sc-empty k-weak">
          {q ? 'No shortcut matches.' : show === 'app'
            ? (s ? 'No app has asked for shortcuts yet. Apps that use them (voice chat’s push to talk, screenshot tools) ask the first time.' : 'Open a session to see apps’ own shortcuts.')
            : 'None yet: add one with “Add a shortcut”.'}
        </p>
      )}
      {shortcuts.changedHere && (
        <div className="set-actions">
          <Button size="sm" variant="plain" onClick={() => shortcuts.reset()}>Back to the default shortcuts</Button>
        </div>
      )}
      {editing && 'binding' in editing && (
        <ShortcutEditor initial={editing.binding} index={editing.index} s={s} apps={apps} onClose={() => setEditing(null)} />
      )}
      {editing && 'app' in editing && s && (
        <AppShortcutEditor s={s} app={editing.app} id={editing.id} apps={apps} onClose={() => setEditing(null)} />
      )}
    </div>
  );
}

export const shortcutSettings: SettingDef[] = [
  {
    id: 'keys.shortcuts', section: 'shortcuts', scope: 'browser', layout: 'bare', label: 'Keyboard shortcuts',
    description: 'Every shortcut: the shell’s actions, keys sent to an app, commands, sequences, and apps’ own.',
    words: 'keybindings hotkeys keys super launcher apps alt tab switch windows close maximize minimize fullscreen command script send keys app sequence macro global shortcuts portal push to talk',
    Control: AllShortcuts,
  },
  ...kioskShortcuts,
];
