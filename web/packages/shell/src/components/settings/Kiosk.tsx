// Settings → Displays & input → Kiosk: the kiosk (WebDE on the server's
// own screen, a browser on sway, from the login screen's WebDE
// session). Changes apply to sway at once.

import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import type { KioskPointer, KioskSettings } from '@webde/client';
import { Button, IconButton, Panel, Select, Slider, TextField, Toggle } from '@webde/kit';
import { useLabel } from './controls';
import type { Env, SettingDef } from './model';
import { useKiosk } from './state';

/** e.code → xkb keysym name (what sway's bindsym takes). */
function keysym(code: string): string | null {
  let m;
  if ((m = /^Key([A-Z])$/.exec(code))) return m[1].toLowerCase();
  if ((m = /^Digit(\d)$/.exec(code))) return m[1];
  if (/^F\d{1,2}$/.test(code)) return code;
  if ((m = /^Numpad(\d)$/.exec(code))) return `KP_${m[1]}`;
  const map: Record<string, string> = {
    Backspace: 'BackSpace', Delete: 'Delete', Escape: 'Escape', Enter: 'Return', Tab: 'Tab', Space: 'space',
    ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down', Home: 'Home', End: 'End',
    PageUp: 'Prior', PageDown: 'Next', Insert: 'Insert', PrintScreen: 'Print', Pause: 'Pause', ScrollLock: 'Scroll_Lock',
    Minus: 'minus', Equal: 'equal', BracketLeft: 'bracketleft', BracketRight: 'bracketright', Semicolon: 'semicolon',
    Quote: 'apostrophe', Backquote: 'grave', Comma: 'comma', Period: 'period', Slash: 'slash', Backslash: 'backslash',
    NumpadEnter: 'KP_Enter', NumpadAdd: 'KP_Add', NumpadSubtract: 'KP_Subtract', NumpadMultiply: 'KP_Multiply', NumpadDivide: 'KP_Divide',
    AudioVolumeUp: 'XF86AudioRaiseVolume', AudioVolumeDown: 'XF86AudioLowerVolume', AudioVolumeMute: 'XF86AudioMute',
    MediaPlayPause: 'XF86AudioPlay', MediaTrackNext: 'XF86AudioNext', MediaTrackPrevious: 'XF86AudioPrev', Power: 'XF86PowerOff',
  };
  return map[code] ?? null;
}

/** Click, then press a combination: it's shown in sway's syntax. */
function KeyCapture({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [listening, setListening] = useState(false);
  return (
    <span className={`k-field key-capture${listening ? ' listening' : ''}`}>
    <input readOnly aria-label="Keys" value={listening ? 'Press the keys…' : value || 'Click to set'}
      onFocus={() => setListening(true)} onBlur={() => setListening(false)}
      onKeyDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (e.code === 'Escape' && !e.ctrlKey && !e.altKey && !e.metaKey) { (e.target as HTMLInputElement).blur(); return; }
        const k = keysym(e.code);
        if (!k) return; // a modifier on its own, or a key sway can't name here
        const mods = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Mod4'].filter(Boolean);
        onChange([...mods, k].join('+'));
        (e.target as HTMLInputElement).blur();
      }} />
    </span>
  );
}

/** "1920x1080@59.951Hz" → "1920 × 1080 @ 59.95 Hz" */
function modeLabel(m: string) {
  const x = /^(\d+)x(\d+)@([\d.]+)Hz$/.exec(m);
  const hz = Math.round(parseFloat(x?.[3] || '0') * 100) / 100;
  return x ? `${x[1]} × ${x[2]}${hz ? ` @ ${hz} Hz` : ''}` : m;
}

const SCALES: readonly (readonly [string, string])[] = [['0', 'Automatic'], ['1', '100%'], ['1.25', '125%'], ['1.5', '150%'], ['1.75', '175%'], ['2', '200%'], ['2.5', '250%'], ['3', '300%']];

type Pointer = 'mouse' | 'touchpad';

/** A pointer setting of the mouse or the touchpad. */
function pointer<K extends keyof KioskPointer>(dev: Pointer, key: K, render: (v: KioskPointer[K], set: (v: KioskPointer[K]) => void, label: string) => React.ReactNode) {
  return function PointerControl() {
    const k = useKiosk();
    const label = useLabel();
    return <>{render(k.settings[dev][key], (v) => k.update((n) => { n[dev][key] = v; }), label)}</>;
  };
}

function pointerDefs(dev: Pointer): SettingDef[] {
  const group = dev === 'mouse' ? 'Kiosk: mouse' : 'Kiosk: touchpad';
  const when = dev === 'mouse' ? (e: Env) => e.kiosk : (e: Env) => e.kiosk && e.touchpad;
  const base = { section: 'input' as const, group, scope: 'kiosk' as const, when };
  const defs: SettingDef[] = [
    {
      ...base, id: `kiosk.${dev}.accel_profile`, label: 'Acceleration', description: 'The pointer moves further when you move the device faster. Turn this off for games and drawing.',
      words: `${dev} pointer`, choices: ['On (adaptive)', 'Off (flat)'],
      Control: pointer(dev, 'accel_profile', (v, set, label) => <Select value={v} label={label} options={[['adaptive', 'On (adaptive)'], ['flat', 'Off (flat)']]} onChange={set} />),
    },
    {
      ...base, id: `kiosk.${dev}.speed`, label: 'Pointer speed', words: `${dev} sensitivity`,
      Control: pointer(dev, 'speed', (v, set, label) => <Slider value={v} min={-1} max={1} step={0.05} label={label} format={(x) => `${x > 0 ? '+' : ''}${x.toFixed(2)}`} onChange={set} />),
    },
    {
      ...base, id: `kiosk.${dev}.scroll_factor`, label: 'Scroll speed', words: `${dev} wheel`,
      Control: pointer(dev, 'scroll_factor', (v, set, label) => <Slider value={v} min={0.25} max={3} step={0.25} label={label} format={(x) => `${x.toFixed(2)}×`} onChange={set} />),
    },
    {
      ...base, id: `kiosk.${dev}.natural_scroll`, label: 'Natural scrolling', description: 'Content moves in the same direction as your fingers.', words: `${dev} reverse invert`,
      Control: pointer(dev, 'natural_scroll', (v, set, label) => <Toggle value={v} label={label} onChange={set} />),
    },
    {
      ...base, id: `kiosk.${dev}.left_handed`, label: 'Left-handed', description: 'Swaps the left and right buttons.', words: `${dev} buttons`,
      Control: pointer(dev, 'left_handed', (v, set, label) => <Toggle value={v} label={label} onChange={set} />),
    },
  ];
  if (dev === 'touchpad') defs.push(
    {
      ...base, id: 'kiosk.touchpad.tap', label: 'Tap to click', words: 'touchpad trackpad',
      Control: pointer(dev, 'tap', (v, set, label) => <Toggle value={v} label={label} onChange={set} />),
    },
    {
      ...base, id: 'kiosk.touchpad.disable_while_typing', label: 'Ignore while typing', words: 'touchpad trackpad palm',
      Control: pointer(dev, 'disable_while_typing', (v, set, label) => <Toggle value={v} label={label} onChange={set} />),
    },
  );
  return defs;
}

type KeyboardKey = keyof KioskSettings['keyboard'];

function keyboardText(key: KeyboardKey, placeholder: string) {
  return function KeyboardText() {
    const k = useKiosk();
    return <TextField value={String(k.settings.keyboard[key])} placeholder={placeholder} aria-label={useLabel()}
      onCommit={(v) => k.update((n) => { (n.keyboard[key] as string) = v.trim(); })} />;
  };
}

function keyboardSlider(key: 'repeat_delay' | 'repeat_rate', min: number, max: number, step: number, format: (v: number) => string) {
  return function KeyboardSlider() {
    const k = useKiosk();
    return <Slider value={k.settings.keyboard[key]} min={min} max={max} step={step} label={useLabel()} format={format}
      onChange={(v) => k.update((n) => { n.keyboard[key] = v; })} />;
  };
}

function Status() {
  const k = useKiosk();
  return (
    <div className="set-prose">
      {!k.info.available && <p><b>The kiosk isn’t running.</b> Changes apply the next time it starts.</p>}
      {k.error && <p className="k-error">{k.error}</p>}
      {k.info.available && !k.error && <p className="k-weak">The kiosk is running. Changes apply immediately.</p>}
    </div>
  );
}

function Screens() {
  const k = useKiosk();
  const outputs = k.info.outputs || [];
  if (!outputs.length) return <p className="k-weak">{k.info.available ? 'No screens found.' : 'Displays are listed here while the kiosk is running.'}</p>;
  const outCfg = (name: string) => k.settings.outputs.find((o) => o.name === name);
  const setOutput = (name: string, c: Partial<KioskSettings['outputs'][number]>) => k.update((n) => {
    let o = n.outputs.find((x) => x.name === name);
    if (!o) { o = { name, mode: '', scale: 0, adaptive_sync: false, enabled: true }; n.outputs.push(o); }
    Object.assign(o, c);
  }, true);
  const enabledCount = outputs.filter((o) => outCfg(o.name)?.enabled !== false).length;
  return (
    <div className="set-stack">
      {outputs.map((o) => {
        const c = outCfg(o.name);
        const enabled = c?.enabled !== false;
        const name = o.description.replace(/\bUnknown\b/g, '').trim() || o.name;
        return (
          <Panel key={o.name} className="set-output">
            <div className="set-output-head"><b>{name}</b> <span className="k-weak">{o.name}{o.current ? `, ${modeLabel(o.current)}` : ''}</span></div>
            <div className="set-output-row"><span>On</span>
              <Toggle value={enabled} label={`${name}: on`} disabled={enabled && enabledCount <= 1} onChange={(v) => setOutput(o.name, { enabled: v })} /></div>
            <div className="set-output-row"><span>Resolution and refresh rate</span>
              <Select value={c?.mode || ''} disabled={!enabled} label={`${name}: resolution`}
                options={[['', 'Preferred'], ...o.modes.map((m) => [m, modeLabel(m)] as const)]} onChange={(v) => setOutput(o.name, { mode: v })} /></div>
            <div className="set-output-row"><span>Scale <span className="k-weak">(now {Math.round(o.scale * 100)}%)</span></span>
              <Select value={String(c?.scale || 0)} disabled={!enabled} label={`${name}: scale`} options={SCALES} onChange={(v) => setOutput(o.name, { scale: Number(v) })} /></div>
            <div className="set-output-row"><span>Variable refresh rate <span className="k-weak">(FreeSync, Adaptive-Sync)</span></span>
              <Toggle value={!!c?.adaptive_sync} label={`${name}: variable refresh rate`} disabled={!enabled} onChange={(v) => setOutput(o.name, { adaptive_sync: v })} /></div>
          </Panel>
        );
      })}
    </div>
  );
}

function Shortcuts() {
  const k = useKiosk();
  return (
    <div className="set-stack">
      {k.settings.shortcuts.map((sc, i) => (
        <div key={i} className="kiosk-shortcut">
          <KeyCapture value={sc.keys} onChange={(v) => k.update((n) => { n.shortcuts[i].keys = v; })} />
          <Select value={sc.action} label="Action" options={[['logout', 'Log out'], ['screen_off', 'Turn the screen off or on'], ['command', 'Run a command']]}
            onChange={(v) => k.update((n) => { n.shortcuts[i].action = v; })} />
          {sc.action === 'command' && <TextField value={sc.command} placeholder="Command" aria-label="Command" onCommit={(v) => k.update((n) => { n.shortcuts[i].command = v; })} />}
          <IconButton icon={X} size="sm" label="Remove" onClick={() => k.update((n) => { n.shortcuts.splice(i, 1); })} />
        </div>
      ))}
      <div className="set-actions">
        <Button size="sm" icon={Plus} onClick={() => k.update((n) => { n.shortcuts.push({ keys: '', action: 'screen_off', command: '' }); })}>Add a shortcut</Button>
      </div>
      <p className="k-weak">Ctrl+Alt+F1 to F12 always switch to the server’s text consoles.</p>
    </div>
  );
}

const onKiosk = (e: Env) => e.kiosk;
const KEYBOARD = 'Kiosk: keyboard';
/** The headings of these settings, in order. */
export const KIOSK_GROUPS = ['Kiosk', 'Kiosk: mouse', 'Kiosk: touchpad', KEYBOARD, 'Kiosk: displays'];

/** Settings for the kiosk (the server's own screen) and what's plugged into it. */
export const kiosk: SettingDef[] = [
  {
    id: 'kiosk.status', section: 'input', group: 'Kiosk', scope: 'kiosk', when: onKiosk, layout: 'stacked',
    label: 'The kiosk', description: 'The kiosk shows WebDE on the server’s own screen. These settings are for that screen and for the mouse and keyboard connected to the server.',
    words: 'kiosk local monitor sway', Control: Status,
  },
  ...pointerDefs('mouse'),
  ...pointerDefs('touchpad'),
  {
    id: 'kiosk.keyboard.layout', section: 'input', group: KEYBOARD, scope: 'kiosk', when: onKiosk, label: 'Layout',
    description: 'Used when you type in WebDE itself. Apps use the layout set under Keyboard layout for apps. Separate several layouts with commas, such as us,de.', words: 'xkb keymap language',
    Control: keyboardText('layout', 'system default'),
  },
  { id: 'kiosk.keyboard.variant', section: 'input', group: KEYBOARD, scope: 'kiosk', when: onKiosk, label: 'Variant', words: 'xkb dvorak', Control: keyboardText('variant', 'none') },
  {
    id: 'kiosk.keyboard.options', section: 'input', group: KEYBOARD, scope: 'kiosk', when: onKiosk, label: 'Options',
    description: 'XKB options, such as grp:alt_shift_toggle or caps:escape.', words: 'xkb caps lock', Control: keyboardText('options', 'none'),
  },
  {
    id: 'kiosk.keyboard.repeat_delay', section: 'input', group: KEYBOARD, scope: 'kiosk', when: onKiosk, label: 'Repeat delay',
    description: 'How long a key is held before it repeats.', words: 'key repeat hold',
    Control: keyboardSlider('repeat_delay', 150, 1000, 25, (v) => `${v} ms`),
  },
  {
    id: 'kiosk.keyboard.repeat_rate', section: 'input', group: KEYBOARD, scope: 'kiosk', when: onKiosk, label: 'Repeat rate', words: 'key repeat speed',
    Control: keyboardSlider('repeat_rate', 5, 60, 1, (v) => `${v} per second`),
  },
  {
    id: 'kiosk.screens', section: 'input', group: 'Kiosk: displays', scope: 'kiosk', when: onKiosk, layout: 'bare', label: 'Displays',
    words: 'monitor screen resolution refresh rate hz scale scaling hidpi freesync vrr adaptive sync output turn off',
    Control: Screens,
  },
];

/** On the Keyboard shortcuts page, after the shell's. */
export const kioskShortcuts: SettingDef[] = [
  {
    id: 'kiosk.shortcuts', section: 'shortcuts', group: 'Kiosk', scope: 'kiosk', when: onKiosk, layout: 'stacked', label: 'Kiosk shortcuts',
    description: 'These work on the kiosk’s own keyboard, even in full screen. The kiosk handles them before WebDE and apps do, so they’re separate from the list above.',
    words: 'keybindings hotkeys log out screen off command', Control: Shortcuts,
  },
];
