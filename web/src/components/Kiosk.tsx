// Settings → This screen: the kiosk (WebDE on this machine's own screen, a
// browser on sway, from the login screen's WebDE session). Changes apply
// to sway at once.

import { useEffect, useRef, useState } from 'react';
import { api, type KioskInfo, type KioskPointer, type KioskSettings } from '../api';
import { toasts } from '../store';
import { Field, Row, Select, Toggle } from './WebApps';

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
    <input className={`key-capture${listening ? ' listening' : ''}`} readOnly value={listening ? 'Press the keys…' : value || 'Click to set'}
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
  );
}

/** "1920x1080@59.951Hz" → "1920 × 1080 @ 59.95 Hz" */
function modeLabel(m: string) {
  const x = /^(\d+)x(\d+)@([\d.]+)Hz$/.exec(m);
  const hz = Math.round(parseFloat(x?.[3] || '0') * 100) / 100;
  return x ? `${x[1]} × ${x[2]}${hz ? ` @ ${hz} Hz` : ''}` : m;
}

const SCALES: [string, string][] = [['0', 'Automatic'], ['1', '100%'], ['1.25', '125%'], ['1.5', '150%'], ['1.75', '175%'], ['2', '200%'], ['2.5', '250%'], ['3', '300%']];

function PointerSettings({ p, touchpad, set }: { p: KioskPointer; touchpad?: boolean; set: (c: Partial<KioskPointer>) => void }) {
  return (
    <>
      <Row label="Acceleration" hint={p.accel_profile === 'flat' ? 'The pointer moves exactly as far as the device (games, drawing)' : 'Faster movements go further'}>
        <Select value={p.accel_profile} options={[['adaptive', 'On (adaptive)'], ['flat', 'Off (flat)']]} onChange={(v) => set({ accel_profile: v })} />
      </Row>
      <Row label="Speed" hint={`${p.speed > 0 ? '+' : ''}${p.speed.toFixed(2)}`}>
        <input type="range" min={-1} max={1} step={0.05} value={p.speed} onChange={(e) => set({ speed: Number(e.target.value) })} />
      </Row>
      <Row label="Scroll speed" hint={`${p.scroll_factor.toFixed(2)}×`}>
        <input type="range" min={0.25} max={3} step={0.25} value={p.scroll_factor} onChange={(e) => set({ scroll_factor: Number(e.target.value) })} />
      </Row>
      <Row label="Natural scrolling" hint="Content follows your fingers"><Toggle value={p.natural_scroll} onChange={(v) => set({ natural_scroll: v })} /></Row>
      <Row label="Left-handed" hint="Swaps the buttons"><Toggle value={p.left_handed} onChange={(v) => set({ left_handed: v })} /></Row>
      {touchpad && <>
        <Row label="Tap to click"><Toggle value={p.tap} onChange={(v) => set({ tap: v })} /></Row>
        <Row label="Ignore while typing"><Toggle value={p.disable_while_typing} onChange={(v) => set({ disable_while_typing: v })} /></Row>
      </>}
    </>
  );
}

export function KioskSettingsPage() {
  const [info, setInfo] = useState<KioskInfo | null>(null);
  const [k, setK] = useState<KioskSettings | null>(null);
  const [error, setError] = useState('');
  const timer = useRef(0);
  const load = () => api.kiosk().then((i) => { setInfo(i); setK(i.settings); }, (e) => setError(String(e?.message || e)));
  useEffect(() => { load(); }, []);

  // Applied shortly after the last change (sliders send many).
  const update = (fn: (k: KioskSettings) => void, refresh = false) => {
    setK((old) => {
      const next = structuredClone(old!);
      fn(next);
      clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        api.saveKiosk(next).then(() => { setError(''); if (refresh) setTimeout(load, 800); }, (e) => {
          setError(String(e?.message || e));
          toasts.show('this screen: settings not applied');
        });
      }, 250);
      return next;
    });
  };

  if (error && !k) return <><h2>This screen</h2><p className="error">{error}</p></>;
  if (!info || !k) return <p className="muted">Loading…</p>;
  const hasTouchpad = info.inputs?.some((i) => i.type === 'touchpad');
  const outputs = info.outputs || [];
  const outCfg = (name: string) => k.outputs.find((o) => o.name === name);
  const setOutput = (name: string, c: Partial<KioskSettings['outputs'][number]>) => update((n) => {
    let o = n.outputs.find((x) => x.name === name);
    if (!o) { o = { name, mode: '', scale: 0, adaptive_sync: false, enabled: true }; n.outputs.push(o); }
    Object.assign(o, c);
  }, true);
  const enabledCount = outputs.filter((o) => outCfg(o.name)?.enabled !== false).length;

  return (
    <>
      <h2>This screen</h2>
      <p className="muted">
        This machine shows WebDE on its own screen (the login screen's WebDE session). These settings are for that screen
        and the mouse and keyboard plugged into it; they apply at once.
        {!info.available && <> <b>It isn't running right now</b>: changes apply when it next starts.</>}
      </p>
      {error && <p className="error">{error}</p>}

      <h3>Mouse</h3>
      <PointerSettings p={k.mouse} set={(c) => update((n) => Object.assign(n.mouse, c))} />

      {hasTouchpad && <>
        <h3>Touchpad</h3>
        <PointerSettings p={k.touchpad} touchpad set={(c) => update((n) => Object.assign(n.touchpad, c))} />
      </>}

      <h3>Keyboard</h3>
      <Row label="Layout" hint="For typing into WebDE itself; apps use the layout under System → Keyboard. Several: us,de">
        <Field value={k.keyboard.layout} placeholder="system default" width={140} onCommit={(v) => update((n) => { n.keyboard.layout = v.trim(); })} />
      </Row>
      <Row label="Variant"><Field value={k.keyboard.variant} placeholder="none" width={140} onCommit={(v) => update((n) => { n.keyboard.variant = v.trim(); })} /></Row>
      <Row label="Options" hint="e.g. grp:alt_shift_toggle, caps:escape"><Field value={k.keyboard.options} placeholder="none" width={200} onCommit={(v) => update((n) => { n.keyboard.options = v.trim(); })} /></Row>
      <Row label="Repeat delay" hint={`${k.keyboard.repeat_delay} ms before a held key repeats`}>
        <input type="range" min={150} max={1000} step={25} value={k.keyboard.repeat_delay} onChange={(e) => update((n) => { n.keyboard.repeat_delay = Number(e.target.value); })} />
      </Row>
      <Row label="Repeat rate" hint={`${k.keyboard.repeat_rate} per second`}>
        <input type="range" min={5} max={60} step={1} value={k.keyboard.repeat_rate} onChange={(e) => update((n) => { n.keyboard.repeat_rate = Number(e.target.value); })} />
      </Row>

      <h3>Screens</h3>
      {!outputs.length && <p className="muted">{info.available ? 'No screens found.' : 'Shown while this screen is in use.'}</p>}
      {outputs.map((o) => {
        const c = outCfg(o.name);
        const enabled = c?.enabled !== false;
        return (
          <div key={o.name} className="card kiosk-output">
            <div className="kiosk-output-head"><b>{o.description.replace(/\bUnknown\b/g, '').trim() || o.name}</b> <span className="muted">{o.name}{o.current ? ` · ${modeLabel(o.current)}` : ''}</span></div>
            <Row label="On">
              <Toggle value={enabled} disabled={enabled && enabledCount <= 1} onChange={(v) => setOutput(o.name, { enabled: v })} />
            </Row>
            <Row label="Resolution and refresh rate">
              <Select value={c?.mode || ''} disabled={!enabled}
                options={[['', 'Preferred'], ...o.modes.map((m): [string, string] => [m, modeLabel(m)])]}
                onChange={(v) => setOutput(o.name, { mode: v })} />
            </Row>
            <Row label="Scale" hint={`Now ${Math.round(o.scale * 100)}%`}>
              <Select value={String(c?.scale || 0)} disabled={!enabled} options={SCALES} onChange={(v) => setOutput(o.name, { scale: Number(v) })} />
            </Row>
            <Row label="Variable refresh rate" hint="FreeSync / Adaptive-Sync, where the screen has it">
              <Toggle value={!!c?.adaptive_sync} disabled={!enabled} onChange={(v) => setOutput(o.name, { adaptive_sync: v })} />
            </Row>
          </div>
        );
      })}

      <h3>Shortcuts</h3>
      <p className="muted">Keys this screen's keyboard handles itself, before WebDE and its apps see them (even in full screen).</p>
      {k.shortcuts.map((sc, i) => (
        <div key={i} className="kiosk-shortcut">
          <KeyCapture value={sc.keys} onChange={(v) => update((n) => { n.shortcuts[i].keys = v; })} />
          <Select value={sc.action} options={[['logout', 'Log out'], ['screen_off', 'Screen off / on'], ['command', 'Run a command']]}
            onChange={(v) => update((n) => { n.shortcuts[i].action = v; })} />
          {sc.action === 'command' && <Field value={sc.command} placeholder="command" onCommit={(v) => update((n) => { n.shortcuts[i].command = v; })} />}
          <button className="icon-btn" title="Remove" onClick={() => update((n) => { n.shortcuts.splice(i, 1); })}>✕</button>
        </div>
      ))}
      <div className="row">
        <button onClick={() => update((n) => { n.shortcuts.push({ keys: '', action: 'screen_off', command: '' }); })}>Add a shortcut</button>
      </div>
      <p className="muted small">Ctrl+Alt+F1…F12 switch to the machine's text consoles, as always.</p>
    </>
  );
}
