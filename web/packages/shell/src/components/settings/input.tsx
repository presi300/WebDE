// Settings → Displays & input: the keyboard, tests for keys and the mouse,
// and (in the kiosk) this machine's own screen. Shortcuts (shortcuts.tsx)
// and streaming (streaming.tsx) are sections of their own.

import { useEffect, useRef, useState } from 'react';
import { EVDEV, keyPrefs, manager, type CmdKey } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Kbd, Panel, Select } from '@webde/kit';
import { kiosk } from './Kiosk';
import { serverSelect, serverText, useLabel } from './controls';
import type { SettingDef } from './model';

function CommandKey() {
  useEmitter(keyPrefs);
  return <Select<CmdKey> value={keyPrefs.value.cmd} label={useLabel()} options={[['ctrl', 'Ctrl (as on a Mac)'], ['super', 'Super']]} onChange={(v) => keyPrefs.set({ cmd: v })} />;
}

function MacKeys() {
  return (
    <Panel className="set-prose">
      <p>macOS shortcuts are translated into their Linux equivalents:</p>
      <ul className="keys-list">
        <li><Kbd mac keys={['⌘']} /> + key → <Kbd mac keys={['Ctrl']} /> + key (copy, paste, save…), or in terminals <Kbd mac keys={['Ctrl', 'Shift']} /> + key</li>
        <li><Kbd mac keys={['⌘', '←']} /> / <Kbd mac keys={['⌘', '→']} /> → <Kbd mac keys={['Home']} /> / <Kbd mac keys={['End']} />; <Kbd mac keys={['⌘', '↑']} /> / <Kbd mac keys={['⌘', '↓']} /> → start or end of the document</li>
        <li><Kbd mac keys={['⌥', '←']} /> / <Kbd mac keys={['⌥', '→']} /> → move by word; <Kbd mac keys={['⌥', '⌫']} /> deletes a word, <Kbd mac keys={['⌘', '⌫']} /> deletes to the start of the line</li>
        <li><Kbd mac keys={['⌃']} /> Control remains Ctrl (<Kbd mac keys={['⌃', 'C']} /> interrupts a program in a terminal); <Kbd mac keys={['⌥']} /> Option becomes Alt</li>
      </ul>
      <p className="k-weak">macOS reserves <Kbd mac keys={['⌘', 'Q']} />, <Kbd mac keys={['⌘', 'Tab']} />, <Kbd mac keys={['⌘', 'Space']} />, and the browser reserves <Kbd mac keys={['⌘', 'W']} />/<Kbd mac keys={['T']} />/<Kbd mac keys={['N']} />. In full screen, Chromium-based browsers pass more of these to apps.</p>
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
        {moved.n ? `Moved ${moved.x}, ${moved.y} in ${moved.n} events (largest step ${moved.max})` : 'Click to capture the mouse'}
      </div>
      <pre>{log.join('\n') || ' '}</pre>
      {last && <p className="k-weak">The browser last refused an app’s request because: {last}</p>}
    </Panel>
  );
}

const DEFAULTS = 'Defaults for other browsers';

export const input: SettingDef[] = [
  {
    id: 'keys.cmd', section: 'input', group: 'Keyboard', scope: 'browser', label: 'Command (⌘) key', description: 'What the Command key on a Mac keyboard does.',
    words: 'mac macos apple meta super shortcuts', choices: ['Ctrl (as on a Mac)', 'Super'], Control: CommandKey,
  },
  {
    id: 'keys.mac', section: 'input', group: 'Keyboard', scope: 'none', layout: 'bare', label: 'macOS shortcuts in apps',
    words: 'mac command option copy paste', when: (e) => e.macShortcuts, Control: MacKeys,
  },
  {
    id: 'keyboard.layout', section: 'input', group: 'Keyboard', label: 'Keyboard layout for apps',
    description: 'Choose the layout of your physical keyboard. Separate several layouts with commas, such as us,de. Applies to new sessions.', words: 'xkb language keymap qwerty azerty qwertz',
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
    description: 'Shows what the browser reports for each key you press. Use this if keys don’t reach apps.', words: 'keyboard debug keycode', Control: KeyTest,
  },
  {
    id: 'mouse.capture', section: 'input', group: 'Tests', scope: 'none', advanced: true, layout: 'stacked', label: 'Mouse capture test',
    description: 'Games capture the mouse. Click the box to check that this browser allows it and to see the movement it reports. Press Esc to release the mouse.',
    words: 'pointer lock games debug raw input', Control: CaptureTest,
  },
  {
    id: 'browser.command_key', section: 'input', group: DEFAULTS, advanced: true, label: 'Command (⌘) key', words: 'default mac',
    ...serverSelect('browser.command_key', [['auto', 'Ctrl on Macs'], ['ctrl', 'Ctrl (as on a Mac)'], ['super', 'Super']], 'auto'),
  },
  ...kiosk,
];

