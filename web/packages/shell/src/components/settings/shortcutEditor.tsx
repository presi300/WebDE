// Settings → Keyboard shortcuts: the dialog that adds or changes one
// shortcut (a shell action, keys sent to an app, a command, a sequence),
// and the one for an app's own (from the GlobalShortcuts portal).

import { useState, type ReactNode } from 'react';
import { keyNames, shortcuts, type App, type Binding, type Session, type Step } from '@webde/client';
import { ArrowDown, ArrowUp, X } from 'lucide-react';
import { Button, Dialog, IconButton, KeyField, Kbd, Select, TextField } from '../../kit';
import { appLabel, appOf, windowKey } from '../bar/apps';
import { keysLabel, keysNote } from '../AppShortcuts';
import { kindOf, KEPT_BY_BROWSER, MAX_WAIT_MS, STEP_ACTIONS, type Kind } from '../../shell/shortcuts';

/** What each kind is called, in the editor's title and the add menu. */
export const KIND_NAMES: Record<Kind, string> = {
  shell: 'Shell action', send: 'Send keys to an app', command: 'Command', sequence: 'Sequence',
};

/** The shell's own actions (not send, command, sequence), as choices. */
export const shellActions = () =>
  [...shortcuts.actions.values()].filter((a) => kindOf(a.id) === 'shell').map((a) => [a.id, a.label] as const);

/** A new shortcut of a kind. */
export function blank(kind: Kind): Binding {
  if (kind === 'shell') return { keys: '', action: 'apps' };
  if (kind === 'sequence') return { keys: '', action: 'sequence', steps: [] };
  return { keys: '', action: kind };
}

/** What's wrong with a shortcut's keys among the shell's, if anything.
 * `index`: its place in the list (null for a new one, which goes last). */
export function bindingNote(keys: string, index: number | null, list: Binding[]): { tone: 'error' | 'weak'; text: string } | null {
  if (!keys) return { tone: 'weak', text: 'No keys yet: it does nothing until it has some.' };
  const before = list.findIndex((b, i) => b.keys === keys && i !== index && (index === null || i < index));
  if (before >= 0) return { tone: 'error', text: `${titleOf(list[before], [])} uses these keys too: only the first one in this list works.` };
  if (KEPT_BY_BROWSER.has(keys)) return { tone: 'weak', text: 'Browsers and systems usually keep these keys: they reach WebDE in full screen in Chromium, or on this machine’s own screen.' };
  return null;
}

/** A shortcut's title: its name, else what it does. */
export function titleOf(b: Binding, apps: App[]): string {
  if (b.name?.trim()) return b.name.trim();
  if (b.action === 'send') return b.app ? `Keys to ${appLabel(b.app, apps)}` : 'Send keys to an app';
  if (b.action === 'command') return b.command?.trim() ? `Run ${b.command.trim()}` : 'Run a command';
  return shortcuts.actions.get(b.action)?.label ?? `Unknown action (${b.action})`;
}

const keysText = (keys?: string) => (keys ? keyNames(keys).join('+') : 'no keys');

/** One step, in words: "Send Ctrl+Shift+M to Discord". */
export function stepText(s: Step, apps: App[]): string {
  if (s.action === 'wait') return `wait ${(s.ms ?? 0) / 1000} s`;
  if (s.action === 'send') return `send ${keysText(s.send)} to ${s.app ? appLabel(s.app, apps) : 'an app'}`;
  if (s.action === 'command') return `run ${s.command?.trim() || 'a command'}`;
  const label = shortcuts.actions.get(s.action)?.label ?? s.action;
  return label.charAt(0).toLowerCase() + label.slice(1);
}

/** What a shortcut does, in a line under its title. */
export function detailOf(b: Binding, apps: App[]): string {
  const k = kindOf(b.action);
  if (k === 'send') return `Presses ${keysText(b.send)} in ${b.app ? appLabel(b.app, apps) : 'an app'}, wherever you are`;
  if (k === 'command') return b.name?.trim() ? `Runs ${b.command?.trim() || 'nothing yet'}` : 'Runs a command in the session in front';
  if (k === 'sequence') {
    const steps = (b.steps ?? []).map((s) => stepText(s, apps));
    if (!steps.length) return 'No steps yet';
    const line = steps.join(', then ');
    return line.charAt(0).toUpperCase() + line.slice(1);
  }
  if (b.action === 'switch') return 'Again for the next window; with Shift, backwards';
  return b.name?.trim() ? shortcuts.actions.get(b.action)?.label ?? '' : '';
}

/** Apps to send keys to: the running ones first, then the installed ones
 * (and `current`, wherever it went). */
export function appChoices(s: Session | null, apps: App[], current?: string): [string, string][] {
  const out: [string, string][] = [];
  const seen = new Set<string>();
  const add = (id: string, label: string) => {
    if (!id || seen.has(id.toLowerCase())) return;
    seen.add(id.toLowerCase());
    out.push([id, label]);
  };
  for (const w of s?.appWindows ?? []) {
    if (w.kind !== 'toplevel') continue;
    const app = appOf(windowKey(w), apps);
    const id = app?.id ?? w.appId;
    if (id) add(id, `${app?.name ?? w.appId} (running)`);
  }
  for (const a of [...apps].sort((x, y) => x.name.localeCompare(y.name))) add(a.id, a.name);
  if (current) add(current, appLabel(current, apps));
  return [['', 'Choose an app'], ...out];
}

function Field({ label, optional, hint, children }: { label: string; optional?: boolean; hint?: string; children: ReactNode }) {
  return (
    <div className="sc-field">
      <span className="sc-label">{label}{optional && <span className="sc-optional"> (optional)</span>}</span>
      {children}
      {hint && <span className="sc-hint">{hint}</span>}
    </div>
  );
}

function Note({ note }: { note: { tone: 'error' | 'weak'; text: string } | null }) {
  return note ? <p className={`sc-note k-${note.tone}`}>{note.text}</p> : null;
}

/** What still has to be filled in, if anything. */
function missing(b: Binding): string | null {
  if (!b.keys) return 'Set the keys that run it.';
  if (b.action === 'send' && (!b.app || !b.send)) return 'Choose the keys to press and an app.';
  if (b.action === 'command' && !b.command?.trim()) return 'Write the command to run.';
  if (b.action === 'sequence') {
    if (!b.steps?.length) return 'Add a step.';
    if (b.steps.some((s) => s.action === 'send' && (!s.app || !s.send))) return 'Each “send keys” step needs keys and an app.';
    if (b.steps.some((s) => s.action === 'command' && !s.command?.trim())) return 'Each “run” step needs a command.';
  }
  return null;
}

/** Adds (`index` null) or changes one of the shell's shortcuts. */
export function ShortcutEditor({ initial, index, s, apps, onClose }: {
  initial: Binding; index: number | null; s: Session | null; apps: App[]; onClose: () => void;
}) {
  const [b, setB] = useState<Binding>(initial);
  const set = (x: Partial<Binding>) => setB({ ...b, ...x });
  const kind = kindOf(b.action);
  const list = shortcuts.bindings;
  const todo = missing(b);
  const save = () => {
    const clean: Binding = { ...b, name: b.name?.trim() || undefined, command: b.command?.trim() || undefined };
    shortcuts.set(index === null ? [...list, clean] : list.map((x, i) => (i === index ? clean : x)));
    onClose();
  };
  const remove = () => { if (index !== null) shortcuts.set(list.filter((_, i) => i !== index)); onClose(); };
  const name = <Field label="Name" optional><TextField value={b.name ?? ''} onChange={(name) => set({ name })} aria-label="Name" placeholder={titleOf({ ...b, name: '' }, apps)} /></Field>;
  return (
    <Dialog title={KIND_NAMES[kind]} size={kind === 'sequence' ? 'lg' : 'md'} className="sc-editor" onClose={onClose}
      actions={<>
        {index !== null && <Button variant="plain" className="sc-delete" onClick={remove}>Delete</Button>}
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={!!todo} onClick={save}>{index === null ? 'Add' : 'Save'}</Button>
      </>}>
      <div className={kind === 'sequence' ? 'sc-pair' : undefined}>
        <Field label="When I press">
          <KeyField value={b.keys} label="When I press" onChange={(keys) => set({ keys })} />
          <Note note={b.keys ? bindingNote(b.keys, index, list) : null} />
        </Field>
        {kind === 'sequence' && name}
      </div>
      {kind === 'shell' && (
        <Field label="Do">
          <Select value={b.action} label="Do" options={shellActions()} onChange={(action) => set({ action })} />
        </Field>
      )}
      {kind === 'send' && <>
        <Field label="Press these keys">
          <KeyField value={b.send ?? ''} label="Press these keys" onChange={(send) => set({ send })} />
        </Field>
        <Field label="In" hint="Apps running in this session, then the installed ones. When it isn’t running, nothing happens.">
          <Select value={b.app ?? ''} label="In" options={appChoices(s, apps, b.app)} onChange={(app) => set({ app: app || undefined })} />
        </Field>
        {name}
        <p className="sc-explain">
          {b.app ? appLabel(b.app, apps) : 'The app'} gets the keyboard for a moment, then it comes straight back. Nothing moves on screen.
          The keys are pressed and let go at once, so holding them down doesn’t work. Some games pause for a moment when they lose the keyboard.
        </p>
      </>}
      {kind === 'command' && <>
        <Field label="Run" hint="In the session in front, as a launcher entry would.">
          <TextField className="sc-mono" value={b.command ?? ''} onChange={(command) => set({ command })} aria-label="Run" placeholder="flameshot gui" spellCheck={false} />
        </Field>
        {name}
      </>}
      {kind === 'sequence' && <Steps steps={b.steps ?? []} s={s} apps={apps} onChange={(steps) => set({ steps })} />}
      {todo && <p className="sc-todo k-weak">{todo}</p>}
    </Dialog>
  );
}

/** A sequence's steps: each with its fields, moved and removed in place. */
function Steps({ steps, s, apps, onChange }: { steps: Step[]; s: Session | null; apps: App[]; onChange: (steps: Step[]) => void }) {
  const set = (i: number, x: Partial<Step>) => onChange(steps.map((st, j) => (j === i ? { ...st, ...x } : st)));
  const move = (i: number, by: number) => {
    const next = [...steps];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    onChange(next);
  };
  const actions = shellActions().filter(([id]) => STEP_ACTIONS(id));
  const add: [string, Step][] = [
    ['Shell action', { action: actions[0]?.[0] ?? 'apps' }],
    ['Send keys to an app', { action: 'send' }],
    ['Command', { action: 'command' }],
    ['Wait', { action: 'wait', ms: 300 }],
  ];
  return (
    <Field label="Steps, in order">
      {steps.length > 0 && (
        <ol className="sc-steps">
          {steps.map((st, i) => (
            <li key={i} className="sc-step">
              <span className="sc-step-n" aria-hidden>{i + 1}</span>
              <span className="sc-step-fields">
                {st.action === 'wait' ? <>
                  <span className="sc-step-word">Wait</span>
                  <TextField className="sc-seconds" type="number" min={0} max={MAX_WAIT_MS / 1000} step={0.1} aria-label={`Step ${i + 1}: seconds to wait`}
                    value={String((st.ms ?? 0) / 1000)} onChange={(v) => set(i, { ms: Math.round(Math.min(MAX_WAIT_MS, Math.max(0, Number(v) * 1000 || 0))) })} />
                  <span className="sc-step-word">s</span>
                </> : st.action === 'send' ? <>
                  <span className="sc-step-word">Send</span>
                  <KeyField value={st.send ?? ''} label={`Step ${i + 1}: keys to press`} onChange={(send) => set(i, { send })} />
                  <span className="sc-step-word">to</span>
                  <Select value={st.app ?? ''} label={`Step ${i + 1}: app`} options={appChoices(s, apps, st.app)} onChange={(app) => set(i, { app: app || undefined })} />
                </> : st.action === 'command' ? <>
                  <span className="sc-step-word">Run</span>
                  <TextField className="sc-mono set-grow" value={st.command ?? ''} aria-label={`Step ${i + 1}: command`} spellCheck={false}
                    onChange={(command) => set(i, { command })} />
                </> : (
                  <Select value={st.action} label={`Step ${i + 1}: action`} options={actions} onChange={(action) => set(i, { action })} />
                )}
              </span>
              <span className="sc-step-tools">
                <IconButton icon={ArrowUp} size="sm" label="Move up" disabled={i === 0} onClick={() => move(i, -1)} />
                <IconButton icon={ArrowDown} size="sm" label="Move down" disabled={i === steps.length - 1} onClick={() => move(i, 1)} />
                <IconButton icon={X} size="sm" label="Remove" onClick={() => onChange(steps.filter((_, j) => j !== i))} />
              </span>
            </li>
          ))}
        </ol>
      )}
      <span className="sc-add-step">
        <span className="k-weak">Add a step:</span>
        {add.map(([label, st]) => <Button key={label} size="sm" onClick={() => onChange([...steps, st])}>{label}</Button>)}
      </span>
    </Field>
  );
}

/** An app's own shortcut: its keys, and forgetting the app. */
export function AppShortcutEditor({ s, app, id, apps, onClose }: { s: Session; app: string; id: string; apps: App[]; onClose: () => void }) {
  const entry = s.appShortcuts.find((a) => a.app === app);
  const x = entry?.shortcuts.find((o) => o.id === id);
  const [keys, setKeys] = useState(x?.keys ?? '');
  if (!entry || !x) return null;
  const name = appLabel(app, apps);
  const all = s.appShortcuts.flatMap((a) => a.shortcuts.map((o) => ({ app: a.app, id: o.id, keys: o.keys })));
  const others = all.filter((o) => !(o.app === app && o.id === id));
  return (
    <Dialog title={x.description || x.id} className="sc-editor" onClose={onClose}
      actions={<>
        <Button variant="plain" className="sc-delete" onClick={() => { s.forgetAppShortcuts(app); onClose(); }}>Forget {name}’s shortcuts</Button>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" onClick={() => { s.setAppShortcut(app, id, keys, keysLabel(keys)); onClose(); }}>Save</Button>
      </>}>
      <p className="k-weak">{name} asked for this shortcut. It reaches {name} wherever you are, and held down, it stays held. Forgetting {name}’s shortcuts has it ask again.</p>
      <Field label="Keys">
        <KeyField value={keys} label="Keys" placeholder="None" onChange={setKeys} />
        <Note note={keysNote(keys, others, apps)} />
      </Field>
    </Dialog>
  );
}

/** Keys, or "None" when there aren't any. */
export function KeysOrNone({ keys }: { keys: string }) {
  return keys ? <Kbd keys={keyNames(keys)} /> : <span className="k-weak">None</span>;
}
