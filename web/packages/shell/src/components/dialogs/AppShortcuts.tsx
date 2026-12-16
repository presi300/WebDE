// Apps' global shortcuts (the GlobalShortcuts portal): the dialog when an
// app asks for some, and their list in Settings → Keyboard shortcuts. The
// session keeps the keys on the host; the client library catches them.

import { useEffect, useState } from 'react';
import { canBeAppShortcut, fromXdgTrigger, keyNames, shortcuts, type App, type AppShortcutsRequest, type Session } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, Dialog, KeyField } from '../../kit';
import { KEPT_BY_BROWSER } from '../../shell/shortcuts';
import { appLabel, loadApps } from '../bar/apps';

export { appLabel };

/** The installed apps (empty until loaded). */
export function useApps() {
  const [apps, setApps] = useState<App[]>([]);
  useEffect(() => { loadApps().then(setApps); }, []);
  return apps;
}

/** How keys read, for the host to give the app ("Ctrl+Alt+T"). */
export const keysLabel = (keys: string) => (keys ? keyNames(keys).join('+') : '');

/** What's wrong with an app shortcut's keys, if anything: `error`, it won't
 * work; `weak`, it may not reach WebDE. `others`: other app shortcuts'
 * keys (app, id, keys). */
export function keysNote(keys: string, others: { app: string; id: string; keys: string }[], apps: App[]): { tone: 'error' | 'weak'; text: string } | null {
  if (!keys) return null;
  if (!canBeAppShortcut(keys)) return { tone: 'error', text: 'A modifier on its own can’t start an app’s shortcut: add a key.' };
  const multi = shortcuts.bindings.find((b) => b.keys === keys && shortcuts.actions.get(b.action)?.sharesKeys);
  if (multi) return { tone: 'weak', text: `Runs with the multibind “${multi.name?.trim() || 'Multibind'}”, along with everything else on these keys.` };
  if (shortcuts.bindings.some((b) => b.keys === keys && shortcuts.actions.has(b.action))) {
    return { tone: 'error', text: 'The shell uses these keys (Settings → Keyboard shortcuts), so this one won’t work.' };
  }
  const other = others.find((o) => o.keys === keys);
  if (other) return { tone: 'error', text: `${appLabel(other.app, apps)} uses these keys too: only one of them works.` };
  if (KEPT_BY_BROWSER.has(keys)) return { tone: 'weak', text: 'Browsers and systems usually keep these keys: they reach WebDE in full screen in Chromium, or in the kiosk.' };
  return null;
}

function Note({ note }: { note: ReturnType<typeof keysNote> }) {
  return note ? <p className={`app-shortcut-note k-${note.tone}`}>{note.text}</p> : null;
}

/** Apps asking for shortcuts in this session, one at a time. */
export function AppShortcutsRequests({ s }: { s: Session }) {
  useEmitter(s);
  const r = s.shortcutRequests[0];
  return r ? <RequestDialog key={r.id} s={s} r={r} /> : null;
}

function RequestDialog({ s, r }: { s: Session; r: AppShortcutsRequest }) {
  const apps = useApps();
  const name = appLabel(r.app, apps);
  // Keys kept from before, else the app's suggestion (where it's a key the
  // shell can name).
  const [keys, setKeys] = useState<Record<string, string>>(() =>
    Object.fromEntries(r.shortcuts.map((x) => [x.id, x.keys ?? fromXdgTrigger(x.preferred)])));
  const elsewhere = s.appShortcuts.filter((a) => a.app !== r.app).flatMap((a) => a.shortcuts.map((x) => ({ app: a.app, id: x.id, keys: x.keys })));
  const notes = r.shortcuts.map((x, i) => {
    const mine = r.shortcuts.slice(0, i).map((o) => ({ app: r.app, id: o.id, keys: keys[o.id] }));
    return keysNote(keys[x.id], [...mine, ...elsewhere], apps);
  });
  const answer = (allow: boolean) => s.appShortcutsDone(r.id, r.shortcuts.map((x) => {
    const k = allow && canBeAppShortcut(keys[x.id]) ? keys[x.id] : '';
    return { id: x.id, keys: k, label: keysLabel(k) };
  }));
  return (
    <Dialog title={`${name} wants keyboard shortcuts`} className="app-shortcuts-dialog" onClose={() => s.appShortcutsDone(r.id, null)}
      actions={<>
        <Button onClick={() => answer(false)}>Don’t allow</Button>
        <Button variant="primary" onClick={() => answer(true)}>Allow</Button>
      </>}>
      <p className="k-weak">These keys reach {name} wherever you are, even while another app is in front. Click one to change it, or clear it with Backspace. Settings → Keyboard shortcuts changes them later.</p>
      <div className="app-shortcut-list">
        {r.shortcuts.map((x, i) => (
          <div key={x.id} className="app-shortcut">
            <div className="app-shortcut-row">
              <span className="app-shortcut-what">{x.description || x.id}</span>
              <KeyField value={keys[x.id]} label={x.description || x.id} placeholder="None" onChange={(k) => setKeys({ ...keys, [x.id]: k })} />
            </div>
            <Note note={notes[i]} />
          </div>
        ))}
      </div>
    </Dialog>
  );
}
