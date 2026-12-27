// Settings → Keyboard shortcuts: one list of every shortcut (the shell's
// actions, keys sent to apps, commands and sequences, kept per browser;
// apps' own, kept on the host), then (in the kiosk) the ones this
// machine's own keyboard handles.

import { useRef, useState } from 'react';
import { addShortcuts, parseShortcuts, runsCommands, shortcuts, shortcutsFile, toasts, type App, type Binding } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { AppWindow, ArrowRightToLine, Combine, FileDown, FileUp, LayoutGrid, ListOrdered, Plus, SquareTerminal, TriangleAlert, type LucideIcon } from 'lucide-react';
import { Button, Chip, Icon, ListGroup, Menu, Popover, SearchField, Toolbar, usePopover } from '@webde/kit';
import { kindOf, type Kind } from '../../shell/shortcuts';
import { keysNote, useApps } from '../dialogs/AppShortcuts';
import { appLabel } from '../bar/apps';
import { AppIcon, choose } from '../ui';
import { kioskShortcuts } from './Kiosk';
import { AppShortcutEditor, bindingNote, blank, detailOf, KeysOrNone, KIND_NAMES, ownOf, ShortcutEditor, titleOf } from './shortcutEditor';
import { useLoaded } from './state';
import type { SettingDef } from './model';

type RowKind = Kind | 'app';

const ICONS: Record<RowKind, LucideIcon> = { shell: LayoutGrid, app: AppWindow, send: ArrowRightToLine, command: SquareTerminal, sequence: ListOrdered, multi: Combine };
/** On each row's chip. */
const ROW_NAMES: Record<RowKind, string> = { shell: 'WebDE', app: 'From an app', send: 'Sent to an app', command: 'Command', sequence: 'Sequence', multi: 'Multibind' };
const FILTERS: [RowKind | 'all', string][] = [['all', 'All'], ['shell', 'WebDE'], ['app', 'From apps'], ['send', 'Sent to apps'], ['command', 'Commands'], ['sequence', 'Sequences'], ['multi', 'Multibinds']];
const ADD_WHAT: Record<RowKind, string> = {
  shell: 'Controls WebDE, such as opening the app menu, switching windows or logging out.',
  send: 'Sends keys to a running app, even when it isn’t in front. For apps that can’t ask for shortcuts themselves.',
  command: 'Runs a command in the current session.',
  sequence: 'Runs several actions one after another. Can also show a notification.',
  multi: 'Runs every shortcut that uses the same keys, instead of only the first. Can also show a notification.',
  app: 'Apps ask for these themselves, for example for push to talk. You choose the keys when they ask.',
};

/** Why apps can't ask for their own shortcuts in this session. */
const PROBLEMS: Record<string, string> = {
  dbus_off: 'Apps can’t ask for shortcuts in this session, because Session D-Bus is off. You can turn it on under Apps.',
  no_bus: 'Apps can’t ask for shortcuts in this session, because its D-Bus didn’t start. Check that dbus-daemon is installed on the server. For details, see the session’s log under About.',
  no_backend: 'Apps can’t ask for shortcuts in this session, because WebDE’s portal didn’t start. For details, see the session’s log under About.',
  no_portal: 'Apps can’t ask for shortcuts, because xdg-desktop-portal isn’t installed on the server.',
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
      id: `a${x.app}/${x.id}`, kind: 'app', keys: x.keys, title: x.what, detail: `${appLabel(x.app, apps)} asked for this shortcut. It stays pressed while you hold the keys.`,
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
        WebDE handles these keys before the app in front does. All other keys go to the app.
        This browser keeps its own list, except for shortcuts from apps, which are the same in every browser.
      </p>
      <Toolbar start={<SearchField className="sc-search" value={query} onChange={setQuery} placeholder="Find a shortcut" aria-label="Find a shortcut" />}
        end={<Button variant="primary" icon={Plus} aria-expanded={!!addAt} onClick={toggleAdd}>Add a shortcut</Button>} />
      {addAt && (
          <Popover anchor={addAt} onClose={closeAdd} label="Add a shortcut" className="sc-add">
            <Menu label="Add a shortcut" onDone={closeAdd} items={addKinds.map((k) => ({
              label: k === 'app' ? 'From an app' : KIND_NAMES[k], icon: ICONS[k], description: ADD_WHAT[k], disabled: k === 'app',
              action: k === 'app' ? undefined : () => setEditing({ binding: blank(k), index: null }),
            }))} />
          </Popover>
      )}
      <div className="sc-filters" role="group" aria-label="Show">
        {FILTERS.map(([k, label]) => (
          <Chip key={k} on={show === k} onChange={() => setShow(k)}>{label}<span className="sc-count">{count(k)}</span></Chip>
        ))}
      </div>
      {s?.appShortcutsProblem && (show === 'all' || show === 'app') && (
        <p className="sc-warning" role="status"><Icon icon={TriangleAlert} size="sm" />{PROBLEMS[s.appShortcutsProblem]}</p>
      )}
      {shown.length ? grouped(shown, apps).map((g, _, all) => {
        const list = (
        <div key={g.key} className="sc-list" role="list" aria-label={`${g.name}: shortcuts`}>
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
        );
        // Under each app's name when there's more than WebDE's own.
        return all.length > 1 ? (
          <ListGroup key={g.key} title={g.name} level={4} className="sc-group"
            media={g.key ? <AppIcon name={g.icon} size={16} /> : <Icon icon={LayoutGrid} size="sm" />}>{list}</ListGroup>
        ) : list;
      }) : (
        <p className="sc-empty k-weak">
          {q ? 'No shortcuts match.' : show === 'app'
            ? (s ? 'No app has asked for shortcuts yet. Apps that use them, such as voice chats and screenshot tools, ask the first time you open them.' : 'Open a session to see the shortcuts from apps.')
            : 'There are no shortcuts of this kind.'}
        </p>
      )}
      <FileActions />
      {editing && 'binding' in editing && (
        <ShortcutEditor initial={editing.binding} index={editing.index} s={s} apps={apps} onClose={() => setEditing(null)} />
      )}
      {editing && 'app' in editing && s && (
        <AppShortcutEditor s={s} app={editing.app} id={editing.id} apps={apps} onClose={() => setEditing(null)} />
      )}
    </div>
  );
}

/** The exported file's name. */
const FILE_NAME = 'webde-shortcuts.json';
/** Bigger than any list of shortcuts: another file, picked by mistake,
 * isn't read. */
const MAX_FILE_BYTES = 1024 * 1024;
/** How long messages about an import stay: they're a sentence or two. */
const IMPORT_TOAST_MS = 8000;

const some = (n: number) => `${n} shortcut${n === 1 ? '' : 's'}`;

function exportShortcuts() {
  const url = URL.createObjectURL(new Blob([shortcutsFile()], { type: 'application/json' }));
  Object.assign(document.createElement('a'), { href: url, download: FILE_NAME }).click();
  // (Once the browser has started on it.)
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Reads a shortcuts file, and asks what to do with this browser's own. */
async function importShortcuts(f: File) {
  const read = f.size <= MAX_FILE_BYTES ? parseShortcuts(await f.text().catch(() => '')) : null;
  if (!read) {
    toasts.show(`Couldn’t import ${f.name}. Choose a shortcuts file that was exported from WebDE.`, IMPORT_TOAST_MS, 'critical');
    return;
  }
  const { list, offered, unknown } = read;
  const left = unknown ? ` ${some(unknown)} in the file ${unknown === 1 ? 'isn’t' : 'aren’t'} supported by this version of WebDE and will be skipped.` : '';
  if (!list.length) {
    toasts.show(`${f.name} contains no shortcuts to import.${left}`, IMPORT_TOAST_MS);
    return;
  }
  const commands = list.filter(runsCommands).length;
  const choice = await choose(`Import ${some(list.length)}?`,
    'Add keeps your shortcuts and skips imported ones that use the same keys. Replace deletes your shortcuts first.'
    + (commands ? ` ${commands} of them ${commands === 1 ? 'runs' : 'run'} commands on the server, so only import files that you trust.` : '') + left, [
      { value: 'replace', label: 'Replace', danger: true },
      { value: 'add', label: 'Add', primary: true },
    ]);
  if (choice === 'replace') {
    shortcuts.set(list, offered);
    toasts.show(`Replaced this browser’s shortcuts with ${some(list.length)} from the file.`, IMPORT_TOAST_MS);
  } else if (choice === 'add') {
    const { added, taken } = addShortcuts(list);
    toasts.show((added ? `Added ${some(added)}.` : 'No shortcuts added.')
      + (taken ? ` Skipped ${taken}, because ${taken === 1 ? 'its keys are' : 'their keys are'} already in use.` : added ? '' : ' This browser already has all of them.'), IMPORT_TOAST_MS);
  }
}

/** Under the list: take it to another browser, bring one in, or go back to
 * the defaults. */
function FileActions() {
  const file = useRef<HTMLInputElement>(null);
  return (
    <div className="set-actions">
      <Button size="sm" icon={FileUp} title="Use shortcuts exported from another browser" onClick={() => file.current?.click()}>Import…</Button>
      <input ref={file} type="file" accept=".json,application/json" hidden aria-label="Shortcuts file"
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void importShortcuts(f); }} />
      <Button size="sm" icon={FileDown} title="Save this browser’s shortcuts to a file. Shortcuts from apps aren’t included." onClick={exportShortcuts}>Export</Button>
      {shortcuts.changedHere && <Button size="sm" variant="plain" onClick={() => shortcuts.reset()}>Reset to the default shortcuts</Button>}
    </div>
  );
}

export const shortcutSettings: SettingDef[] = [
  {
    id: 'keys.shortcuts', section: 'shortcuts', scope: 'browser', layout: 'bare', label: 'Keyboard shortcuts',
    description: 'Shortcuts for WebDE, commands, sequences and keys sent to apps, and the shortcuts that apps asked for.',
    words: 'keybindings hotkeys keys super launcher apps alt tab switch windows close maximize minimize fullscreen command script send keys app sequence macro global shortcuts portal push to talk import export file backup',
    Control: AllShortcuts,
  },
  ...kioskShortcuts,
];
