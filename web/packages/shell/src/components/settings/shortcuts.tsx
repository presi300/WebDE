// Settings → Keyboard shortcuts: the shell's (per browser), apps' (kept on
// the host), then (in the kiosk) the ones this machine's own keyboard
// handles.

import { shortcuts, type Binding } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Plus, X } from 'lucide-react';
import { Button, IconButton, KeyField, Select, TextField } from '../../kit';
import { KEPT_BY_BROWSER } from '../../shell/shortcuts';
import { AppShortcutsList } from '../AppShortcuts';
import { kioskShortcuts } from '../Kiosk';
import { useLoaded } from './state';
import type { SettingDef } from './model';

/** The shell's shortcuts in this browser: keys, what they do, a command
 * for "Run a command". */
function ShellShortcuts() {
  useEmitter(shortcuts);
  const list = shortcuts.bindings;
  const actions = [...shortcuts.actions.values()].map((a) => [a.id, a.label] as const);
  const update = (i: number, b: Partial<Binding>) => shortcuts.set(list.map((x, j) => (j === i ? { ...x, ...b } : x)));
  return (
    <div className="set-stack">
      {list.map((b, i) => {
        const a = shortcuts.actions.get(b.action);
        const clash = !!b.keys && list.findIndex((x) => x.keys === b.keys) !== i;
        return (
          <div key={i} className="set-shortcut">
            <div className="set-shortcut-row">
              <KeyField value={b.keys} label="Keys" onChange={(keys) => update(i, { keys })} />
              <Select value={b.action} label="Action" options={actions} onChange={(action) => update(i, { action })} />
              {a?.takesCommand && <TextField className="set-grow" value={b.command || ''} placeholder="Command" aria-label="Command" onCommit={(command) => update(i, { command })} />}
              <IconButton icon={X} size="sm" label="Remove" onClick={() => shortcuts.set(list.filter((_, j) => j !== i))} />
            </div>
            {clash && <p className="set-shortcut-note k-error">These keys are used above: only the first one works.</p>}
            {!clash && KEPT_BY_BROWSER.has(b.keys) && <p className="set-shortcut-note k-weak">Browsers and systems usually keep these keys: they reach WebDE in full screen in Chromium, or on this machine’s own screen.</p>}
          </div>
        );
      })}
      <div className="set-actions">
        <Button size="sm" icon={Plus} onClick={() => shortcuts.set([...list, { keys: '', action: 'apps' }])}>Add a shortcut</Button>
        {shortcuts.changedHere && <Button size="sm" variant="plain" onClick={() => shortcuts.reset()}>Back to the defaults</Button>}
      </div>
    </div>
  );
}

export const shortcutSettings: SettingDef[] = [
  {
    id: 'keys.shortcuts', section: 'shortcuts', group: 'Shell', scope: 'browser', layout: 'stacked', label: 'Shell shortcuts',
    description: 'Keys the shell handles itself. Any other key goes to the app, so removing a shortcut gives its keys back to apps.',
    words: 'keybindings hotkeys keys super launcher apps alt tab switch windows close maximize minimize fullscreen command', Control: ShellShortcuts,
  },
  {
    id: 'keys.apps', section: 'shortcuts', group: 'Apps', scope: 'none', layout: 'stacked', label: 'Apps’ shortcuts',
    description: 'Keys apps asked for, which reach them even while another app is in front. Forget an app to have it ask again.',
    words: 'global shortcuts portal push to talk keybindings hotkeys', Control: AppsControl,
  },
  ...kioskShortcuts,
];

function AppsControl() {
  return <AppShortcutsList s={useLoaded().session} />;
}
