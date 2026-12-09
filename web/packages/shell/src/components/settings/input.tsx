// Settings → Displays & input: how windows are streamed to this browser,
// the keyboard, tests for keys and the mouse, and (in the kiosk) this
// machine's own screen.

import { useEffect, useRef, useState } from 'react';
import {
  Emitter, EVDEV, keyPrefs, loadResolution, loadStreamPrefs, manager, ownResolution, saveResolution, saveStreamPrefs,
  type CmdKey, type Prefer, type Resize, type Resolution, type StreamSettings,
} from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, Panel, Select, TextField } from '../../kit';
import { StreamMonitor } from '../Desktop';
import { kiosk } from '../Kiosk';
import { serverNumber, serverSelect, serverText, useLabel, type Options } from './controls';
import type { SettingDef } from './model';
import { useLoaded, useSession } from './state';

export const QUALITY: Options<StreamSettings['quality']> = [
  ['auto', 'Automatic: lossless when the link allows'],
  ['lossless', 'Lossless: pixel-exact (games get far fewer frames)'],
  ['balanced', 'Balanced: lossy for big changes, then sharpened'],
  ['low', 'Low bandwidth: strong compression'],
];
const VIDEO: Options<StreamSettings['video']> = [
  ['auto', 'Automatic (hardware if available)'],
  ['vaapi', 'Hardware (VAAPI)'],
  ['x264', 'Software (x264)'],
  ['off', 'Off: never use video'],
];
const PREFER: Options<Prefer> = [['smoothness', 'Prefer smoothness'], ['balanced', 'Balanced'], ['sharpness', 'Prefer sharpness']];
const RESIZE: Options<Resize> = [['auto', 'Automatic'], ['live', 'Live'], ['pause', 'When the pointer pauses'], ['release', 'On release']];
const RESOLUTION: Options<Resolution> = [['device', 'Full (screen pixels)'], ['standard', 'Standard (1×, lighter)']];
const FPS: Options<string> = [['15', '15 fps'], ['24', '24 fps'], ['30', '30 fps'], ['60', '60 fps'], ['90', '90 fps'], ['120', '120 fps'], ['144', '144 fps']];
const KBPS: [string, number][] = [['1 Mbit', 1000], ['5 Mbit', 5000], ['20 Mbit', 20000], ['None', 0]];

const PREFER_HINT = 'Smoothness: scrolling and animations go to video at once. Balanced: video for scrolling and animations, sharp again shortly after. Sharpness: video only for lasting motion, sharp again quickly';
const RESIZE_HINT = 'Automatic: live on this machine and on a fast network, otherwise when the pointer pauses. Live: the app redraws as you drag (laggy on a slow network)';
const DEFAULT_STREAM: StreamSettings = { quality: 'auto', video: 'auto', max_fps: 60, max_kbps: 0, prefer: 'balanced', resize: 'auto' };

/** This browser's streaming choices (over the server's defaults). */
const own = new (class extends Emitter {
  prefs = loadStreamPrefs();
  resolution = loadResolution();
  update(p: Partial<StreamSettings>) {
    this.prefs = { ...(this.prefs || {}), ...p };
    saveStreamPrefs(this.prefs);
    for (const x of manager.sessions.values()) x.sendStreamPrefs();
    this.changed();
  }
  setResolution(r: Resolution) {
    saveResolution(r);
    this.resolution = r;
    for (const x of manager.sessions.values()) x.sendOutput();
    this.changed();
  }
  reset() {
    this.prefs = null;
    saveStreamPrefs(null);
    saveResolution(null);
    this.resolution = loadResolution();
    // The host keeps a viewer's settings until told otherwise.
    for (const x of manager.sessions.values()) { x.sendStreamPrefs(); x.sendOutput(); }
    this.changed();
  }
})();

/** What this browser streams with: what the session says it uses, the
 * server's defaults, this browser's choices on top. */
function useStream(): StreamSettings {
  const s = useSession();
  const server = useLoaded().server;
  useEmitter(s);
  useEmitter(own);
  return { ...(s.net?.prefs || server?.info.effective.stream || DEFAULT_STREAM), ...(own.prefs || {}) };
}

function streamSelect<K extends 'quality' | 'video' | 'prefer' | 'resize'>(key: K, options: Options<NonNullable<StreamSettings[K]> & string>, fallback: NonNullable<StreamSettings[K]> & string): Pick<SettingDef, 'Control' | 'choices'> {
  return {
    choices: options.map(([, l]) => l),
    Control: () => {
      const eff = useStream();
      return <Select value={(eff[key] as typeof fallback) || fallback} options={options} label={useLabel()} onChange={(v) => own.update({ [key]: v })} />;
    },
  };
}

function Fps() {
  const eff = useStream();
  return <Select value={String(eff.max_fps)} options={FPS} label={useLabel()} onChange={(v) => own.update({ max_fps: Number(v) })} />;
}

function Bandwidth() {
  const eff = useStream();
  return (
    <span className="set-inline">
      <TextField className="set-number" type="number" min={0} value={String(eff.max_kbps)} aria-label={useLabel()}
        onCommit={(v) => own.update({ max_kbps: Math.max(0, Number(v) || 0) })} />
      <span className="k-weak">kbit/s</span>
      {KBPS.map(([l, v]) => <Button key={l} size="sm" variant="plain" active={eff.max_kbps === v} onClick={() => own.update({ max_kbps: v })}>{l}</Button>)}
    </span>
  );
}

function OwnResolution() {
  useEmitter(own);
  return <Select value={own.resolution} options={RESOLUTION} label={useLabel()} disabled={devicePixelRatio <= 1} onChange={(v) => own.setResolution(v)} />;
}

function UseDefaults() {
  useEmitter(own);
  return <Button disabled={!own.prefs && !ownResolution()} onClick={() => own.reset()}>Use the server defaults</Button>;
}

function Live() {
  return <Panel><StreamMonitor /></Panel>;
}

function CommandKey() {
  useEmitter(keyPrefs);
  return <Select<CmdKey> value={keyPrefs.value.cmd} label={useLabel()} options={[['ctrl', 'Ctrl, Mac-style'], ['super', 'Super']]} onChange={(v) => keyPrefs.set({ cmd: v })} />;
}

function MacKeys() {
  return (
    <Panel className="set-prose">
      <p>Apps get macOS shortcuts in Linux terms:</p>
      <ul className="keys-list">
        <li><kbd>⌘</kbd> + key → <kbd>Ctrl</kbd> + key (copy, paste, save…); in terminals <kbd>Ctrl</kbd>+<kbd>Shift</kbd> + key</li>
        <li><kbd>⌘</kbd><kbd>←</kbd> / <kbd>⌘</kbd><kbd>→</kbd> → <kbd>Home</kbd> / <kbd>End</kbd>; <kbd>⌘</kbd><kbd>↑</kbd> / <kbd>⌘</kbd><kbd>↓</kbd> → start / end of the document</li>
        <li><kbd>⌥</kbd><kbd>←</kbd> / <kbd>⌥</kbd><kbd>→</kbd> → by word; <kbd>⌥</kbd><kbd>⌫</kbd> deletes a word, <kbd>⌘</kbd><kbd>⌫</kbd> to the start of the line</li>
        <li><kbd>⌃</kbd> Control stays Ctrl (<kbd>⌃</kbd><kbd>C</kbd> interrupts in a terminal); <kbd>⌥</kbd> Option is Alt</li>
      </ul>
      <p className="k-weak">macOS keeps <kbd>⌘</kbd><kbd>Q</kbd>, <kbd>⌘</kbd><kbd>Tab</kbd>, <kbd>⌘</kbd><kbd>Space</kbd>, and the browser <kbd>⌘</kbd><kbd>W</kbd>/<kbd>T</kbd>/<kbd>N</kbd>; in full screen Chromium browsers hand over more of them.</p>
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

const STREAM = 'Streaming to this browser';
const DEFAULTS = 'Streaming defaults for other browsers';

export const input: SettingDef[] = [
  {
    id: 'stream.own.quality', section: 'input', group: STREAM, scope: 'browser', label: 'Quality', words: 'image compression lossless lossy sharp blurry',
    ...streamSelect('quality', QUALITY, 'auto'),
  },
  {
    id: 'stream.own.video', section: 'input', group: STREAM, scope: 'browser', label: 'Video for busy windows',
    description: 'Games and videos are sent as H.264', words: 'h264 encoder hardware vaapi gpu x264 games',
    ...streamSelect('video', VIDEO, 'auto'),
  },
  {
    id: 'stream.own.resolution', section: 'input', group: STREAM, scope: 'browser', label: 'Resolution',
    description: 'On high-DPI screens: full streams the screen’s own pixels; standard streams 1×, a little softer but far less to send',
    words: 'hidpi retina scale pixels dpi', choices: RESOLUTION.map(([, l]) => l), Control: OwnResolution,
  },
  {
    id: 'stream.own.prefer', section: 'input', group: STREAM, scope: 'browser', label: 'When windows move', description: PREFER_HINT,
    words: 'scrolling animation motion smooth sharp',
    ...streamSelect('prefer', PREFER, 'balanced'),
  },
  {
    id: 'stream.own.resize', section: 'input', group: STREAM, scope: 'browser', label: 'Resizing windows', description: RESIZE_HINT,
    words: 'resize drag live',
    ...streamSelect('resize', RESIZE, 'auto'),
  },
  {
    id: 'stream.own.max_fps', section: 'input', group: STREAM, scope: 'browser', label: 'Frame rate cap', description: 'For each window',
    words: 'fps frames per second refresh hz', choices: FPS.map(([, l]) => l), Control: Fps,
  },
  {
    id: 'stream.own.max_kbps', section: 'input', group: STREAM, scope: 'browser', label: 'Bandwidth cap', description: '0: adapt to the link',
    words: 'bitrate data limit network speed kbps mbit', Control: Bandwidth,
  },
  {
    id: 'stream.own.reset', section: 'input', group: STREAM, scope: 'browser', label: 'This browser’s streaming settings',
    description: 'Go back to what the server sets for every browser', words: 'reset defaults', Control: UseDefaults,
  },
  {
    id: 'stream.live', section: 'input', group: STREAM, scope: 'none', advanced: true, layout: 'stacked', label: 'Live statistics',
    description: 'Frame rate, bandwidth and latency of the session in front. Lossy updates are sharpened to lossless once a window settles.',
    words: 'monitor fps latency ping bandwidth debug', Control: Live,
  },
  {
    id: 'keys.cmd', section: 'input', group: 'Keyboard', scope: 'browser', label: 'Command (⌘) key', description: 'On Mac keyboards',
    words: 'mac macos apple meta super shortcuts', choices: ['Ctrl, Mac-style', 'Super'], Control: CommandKey,
  },
  {
    id: 'keys.mac', section: 'input', group: 'Keyboard', scope: 'none', layout: 'bare', label: 'macOS shortcuts in apps',
    words: 'mac command option copy paste', when: (e) => e.macShortcuts, Control: MacKeys,
  },
  {
    id: 'keyboard.layout', section: 'input', group: 'Keyboard', label: 'Keyboard layout for apps',
    description: 'For new sessions; match the browser’s keyboard. Several: us,de', words: 'xkb language keymap qwerty azerty qwertz',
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
    description: 'Type here to see what the browser reports, if keys don’t reach apps', words: 'keyboard debug keycode', Control: KeyTest,
  },
  {
    id: 'mouse.capture', section: 'input', group: 'Tests', scope: 'none', advanced: true, layout: 'stacked', label: 'Mouse capture test',
    description: 'Games capture the mouse (pointer lock). Click the box to see whether this browser allows it, and what movement it reports. Esc lets go.',
    words: 'pointer lock games debug raw input', Control: CaptureTest,
  },
  {
    id: 'stream.quality', section: 'input', group: DEFAULTS, advanced: true, label: 'Quality', words: 'default compression',
    ...serverSelect('stream.quality', QUALITY, 'auto'),
  },
  {
    id: 'stream.video', section: 'input', group: DEFAULTS, advanced: true, label: 'Video', words: 'default h264 vaapi x264',
    ...serverSelect('stream.video', VIDEO, 'auto'),
  },
  {
    id: 'stream.resolution', section: 'input', group: DEFAULTS, advanced: true, label: 'Resolution', words: 'default hidpi',
    ...serverSelect('stream.resolution', RESOLUTION, 'device'),
  },
  {
    id: 'stream.prefer', section: 'input', group: DEFAULTS, advanced: true, label: 'When windows move', words: 'default',
    ...serverSelect('stream.prefer', PREFER, 'balanced'),
  },
  {
    id: 'stream.resize', section: 'input', group: DEFAULTS, advanced: true, label: 'Resizing windows', words: 'default',
    ...serverSelect('stream.resize', RESIZE, 'auto'),
  },
  {
    id: 'stream.max_fps', section: 'input', group: DEFAULTS, advanced: true, label: 'Frame rate cap', words: 'default fps',
    ...serverNumber('stream.max_fps', 1, 240, 60),
  },
  {
    id: 'stream.max_kbps', section: 'input', group: DEFAULTS, advanced: true, label: 'Bandwidth cap (kbit/s)', description: '0: none',
    words: 'default bitrate', ...serverNumber('stream.max_kbps', 0, 10_000_000, 0),
  },
  {
    id: 'browser.command_key', section: 'input', group: DEFAULTS, advanced: true, label: 'Command (⌘) key', words: 'default mac',
    ...serverSelect('browser.command_key', [['auto', 'Ctrl on a Mac'], ['ctrl', 'Ctrl, Mac-style'], ['super', 'Super']], 'auto'),
  },
  ...kiosk,
];

