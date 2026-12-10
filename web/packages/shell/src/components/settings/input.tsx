// Settings → Displays & input: the keyboard, the shell's shortcuts, tests
// for keys and the mouse,
// and (in the kiosk) this machine's own screen. Streaming is its own
// section (streaming.tsx).

import { useEffect, useRef, useState } from 'react';
import { EVDEV, keyPrefs, manager, shortcuts, type Binding, type CmdKey } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { X, Plus } from 'lucide-react';
import { Button, IconButton, Kbd, KeyField, Panel, Select, TextField } from '../../kit';
import { KEPT_BY_BROWSER } from '../../shell/shortcuts';
import { kiosk } from '../Kiosk';
import { serverSelect, serverText, useLabel } from './controls';
import type { SettingDef } from './model';

function CommandKey() {
  useEmitter(keyPrefs);
  return <Select<CmdKey> value={keyPrefs.value.cmd} label={useLabel()} options={[['ctrl', 'Ctrl, Mac-style'], ['super', 'Super']]} onChange={(v) => keyPrefs.set({ cmd: v })} />;
}

function MacKeys() {
  return (
    <Panel className="set-prose">
      <p>Apps get macOS shortcuts in Linux terms:</p>
      <ul className="keys-list">
        <li><Kbd mac keys={['⌘']} /> + key → <Kbd mac keys={['Ctrl']} /> + key (copy, paste, save…); in terminals <Kbd mac keys={['Ctrl', 'Shift']} /> + key</li>
        <li><Kbd mac keys={['⌘', '←']} /> / <Kbd mac keys={['⌘', '→']} /> → <Kbd mac keys={['Home']} /> / <Kbd mac keys={['End']} />; <Kbd mac keys={['⌘', '↑']} /> / <Kbd mac keys={['⌘', '↓']} /> → start / end of the document</li>
        <li><Kbd mac keys={['⌥', '←']} /> / <Kbd mac keys={['⌥', '→']} /> → by word; <Kbd mac keys={['⌥', '⌫']} /> deletes a word, <Kbd mac keys={['⌘', '⌫']} /> to the start of the line</li>
        <li><Kbd mac keys={['⌃']} /> Control stays Ctrl (<Kbd mac keys={['⌃', 'C']} /> interrupts in a terminal); <Kbd mac keys={['⌥']} /> Option is Alt</li>
      </ul>
      <p className="k-weak">macOS keeps <Kbd mac keys={['⌘', 'Q']} />, <Kbd mac keys={['⌘', 'Tab']} />, <Kbd mac keys={['⌘', 'Space']} />, and the browser <Kbd mac keys={['⌘', 'W']} />/<Kbd mac keys={['T']} />/<Kbd mac keys={['N']} />; in full screen Chromium browsers hand over more of them.</p>
    </Panel>
  );
}

function KeyTest() {
  const [log, setLog] = useState<string[]>([]);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current!;
    const add = (line: string) => setLog((l) => [line, ...l].slice(0, 14));
    const mods = (e: KeyboardEvent) => ['ctrlKey', 'shiftKey', 'altKey', 'metaKey'].filter((m) => (e as any)[m]).map((m) => m.slice(0, -3)).join('+');
    const key = (e: KeyboardEvent) => add(`${e.type} key=${JSON.stringify(e.key)} code=${e.code || '""'} keyCode=${e.keyCode}${e.isComposing ? ' composing' : ''}${e.repeat ? ' repeat' : ''} ${mods(e)} → ${EVDEV[e.code] ?? 'no keycode'}`);
    const comp = (e: CompositionEvent) => add(`${e.type} ${JSON.stringify(e.data)}`);
    const input = (e: Event) => add(`input ${(e as InputEvent).inputType} ${JSON.stringify((e as InputEvent).data)}`);
    el.addEventListener('keydown', key);
    el.addEventListener('keyup', key);
    for (const t of ['compositionstart', 'compositionupdate', 'compositionend'] as const) el.addEventListener(t, comp);
    el.addEventListener('input', input);
    return () => {
      el.removeEventListener('keydown', key);
      el.removeEventListener('keyup', key);
      for (const t of ['compositionstart', 'compositionupdate', 'compositionend'] as const) el.removeEventListener(t, comp);
      el.removeEventListener('input', input);
    };
  }, []);
  return (
    <Panel className="set-test">
      <span className="k-field k-textarea"><textarea ref={ref} rows={2} placeholder="Click here and press keys" spellCheck={false} aria-label="Key test" /></span>
      <pre>{log.join('\n') || ' '}</pre>
      <p className="k-weak">{navigator.userAgent}</p>
    </Panel>
  );
}

function CaptureTest() {
  const [log, setLog] = useState<string[]>([]);
  const [moved, setMoved] = useState({ x: 0, y: 0, n: 0, max: 0 });
  const ref = useRef<HTMLDivElement>(null);
  const add = (l: string) => setLog((x) => [`${new Date().toLocaleTimeString()} ${l}`, ...x].slice(0, 10));
  useEffect(() => {
    const el = ref.current!;
    const change = () => add(document.pointerLockElement === el ? 'captured' : 'released');
    const error = () => add('pointerlockerror event');
    const move = (e: PointerEvent) => {
      if (document.pointerLockElement !== el) return;
      setMoved((m) => ({ x: m.x + e.movementX, y: m.y + e.movementY, n: m.n + 1, max: Math.max(m.max, Math.abs(e.movementX) + Math.abs(e.movementY)) }));
    };
    document.addEventListener('pointerlockchange', change);
    document.addEventListener('pointerlockerror', error);
    el.addEventListener('pointermove', move);
    return () => {
      document.removeEventListener('pointerlockchange', change);
      document.removeEventListener('pointerlockerror', error);
      el.removeEventListener('pointermove', move);
    };
  }, []);
  const capture = async () => {
    const el = ref.current as HTMLDivElement & { requestPointerLock(o?: { unadjustedMovement?: boolean }): Promise<void> | void };
    setMoved({ x: 0, y: 0, n: 0, max: 0 });
    try {
      await el.requestPointerLock({ unadjustedMovement: true });
      add('granted (raw movement)');
    } catch (e: any) {
      add(`raw movement refused: ${e?.name}: ${e?.message}`);
      try {
        await el.requestPointerLock();
        add('granted (accelerated movement)');
      } catch (e2: any) {
        add(`refused: ${e2?.name}: ${e2?.message}`);
      }
    }
  };
  const last = manager.active?.lockError;
  return (
    <Panel className="set-test">
      <div ref={ref} className="capture-box" onClick={capture}>
        {moved.n ? `moved ${moved.x}, ${moved.y} in ${moved.n} events (largest step ${moved.max})` : 'Click to capture the mouse'}
      </div>
      <pre>{log.join('\n') || ' '}</pre>
      {last && <p className="k-weak">Last refusal for an app: {last}</p>}
    </Panel>
  );
}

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

const DEFAULTS = 'Defaults for other browsers';

export const input: SettingDef[] = [
  {
    id: 'keys.cmd', section: 'input', group: 'Keyboard', scope: 'browser', label: 'Command (⌘) key', description: 'On Mac keyboards.',
    words: 'mac macos apple meta super shortcuts', choices: ['Ctrl, Mac-style', 'Super'], Control: CommandKey,
  },
  {
    id: 'keys.shortcuts', section: 'input', group: 'Keyboard', scope: 'browser', layout: 'stacked', label: 'Shell shortcuts',
    description: 'Keys the shell handles itself. Any other key goes to the app, so removing a shortcut gives its keys back to apps.',
    words: 'keybindings hotkeys keys super launcher apps alt tab switch windows close maximize minimize fullscreen command', Control: ShellShortcuts,
  },
  {
    id: 'keys.mac', section: 'input', group: 'Keyboard', scope: 'none', layout: 'bare', label: 'macOS shortcuts in apps',
    words: 'mac command option copy paste', when: (e) => e.macShortcuts, Control: MacKeys,
  },
  {
    id: 'keyboard.layout', section: 'input', group: 'Keyboard', label: 'Keyboard layout for apps',
    description: 'Match the keyboard you type on. For several, separate them with commas (us,de). New sessions use it.', words: 'xkb language keymap qwerty azerty qwertz',
    ...serverText('keyboard.layout', 'us'),
  },
  {
    id: 'keyboard.variant', section: 'input', group: 'Keyboard', label: 'Layout variant', words: 'xkb dvorak colemak keymap',
    ...serverText('keyboard.variant', 'e.g. dvorak'),
  },
  {
    id: 'keyboard.options', section: 'input', group: 'Keyboard', label: 'Layout options', words: 'xkb caps lock compose',
    ...serverText('keyboard.options', 'e.g. ctrl:nocaps'),
  },
  {
    id: 'keys.test', section: 'input', group: 'Tests', scope: 'none', advanced: true, layout: 'stacked', label: 'Key test',
    description: 'If keys don’t reach apps, type here to see what the browser reports.', words: 'keyboard debug keycode', Control: KeyTest,
  },
  {
    id: 'mouse.capture', section: 'input', group: 'Tests', scope: 'none', advanced: true, layout: 'stacked', label: 'Mouse capture test',
    description: 'Games capture the mouse. Click the box to check that this browser allows it and to see the movement it reports. Esc releases it.',
    words: 'pointer lock games debug raw input', Control: CaptureTest,
  },
  {
    id: 'browser.command_key', section: 'input', group: DEFAULTS, advanced: true, label: 'Command (⌘) key', words: 'default mac',
    ...serverSelect('browser.command_key', [['auto', 'Ctrl on Macs'], ['ctrl', 'Ctrl, Mac-style'], ['super', 'Super']], 'auto'),
  },
  ...kiosk,
];

