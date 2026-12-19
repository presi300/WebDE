// The page that shares this device (/?share): its microphone and speakers,
// for a session that's open on another device. A page of its own, with no
// session in it, so a laptop needs nothing more open in a meeting.

import { useEffect, useLayoutEffect, useState } from 'react';
import { Mic, Volume2 } from 'lucide-react';
import { audioDevices, canPickOutput, devicePrefs, saveDevicePrefs, sharing, type SharedParts } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { applyTheme, Button, cls, Icon, Select, StatusDot, TextField, Toggle, type LucideIcon } from '../../kit';
import { useShell } from '../../shell/config';
import { Toasts } from '../ui';
import { wallpaperCss } from '../Desktop';
import './share.css';

/** Where the page is. */
export const shareAddress = () => `${location.pathname}?share`;
export const isSharePage = new URLSearchParams(location.search).has('share');

/** This browser's microphones and speakers. (Their names are only known
 * once it may use the microphone.) */
function useDevices() {
  const [found, set] = useState<{ inputs: MediaDeviceInfo[]; outputs: MediaDeviceInfo[] }>({ inputs: [], outputs: [] });
  const state = sharing.state;
  useEffect(() => {
    const load = () => audioDevices().then(set);
    load();
    navigator.mediaDevices?.addEventListener?.('devicechange', load);
    return () => navigator.mediaDevices?.removeEventListener?.('devicechange', load);
  }, [state]);
  return found;
}

function Part({ part, icon, label, devices }: { part: keyof SharedParts; icon: LucideIcon; label: string; devices: MediaDeviceInfo[] | null }) {
  const on = sharing.parts[part], used = !!sharing.use?.[part];
  const pref = part === 'microphone' ? 'input' : 'output';
  const [chosen, setChosen] = useState(devicePrefs()[pref]);
  const lost = sharing.state === 'lost';
  const note = !on ? 'Not shared' : lost ? 'Not connected' : used ? (part === 'microphone' ? 'On: apps can hear it' : 'Playing the session’s sound') : sharing.on ? 'Ready' : 'Will be shared';
  const names: [string, string][] = [['', 'System default'], ...(devices ?? []).map((d, i): [string, string] => [d.deviceId, d.label || `${label} ${i + 1}`])];
  return (
    <div className="share-part">
      <Icon icon={icon} />
      <span className="share-part-text">
        <span>{label}</span>
        <small className={cls(used && !lost && part === 'microphone' && 'live')}>{note}</small>
      </span>
      {devices && <Select value={names.some(([v]) => v === chosen) ? chosen : ''} options={names} label={`${label} to share`} onChange={(v) => {
        setChosen(v);
        saveDevicePrefs({ [pref]: v });
        if (part === 'microphone') sharing.restartMic();
      }} />}
      <Toggle value={on} label={`Share the ${label.toLowerCase()}`} onChange={(v) => sharing.set({ [part]: v })} />
    </div>
  );
}

/** `name`: what the server calls this device. */
export function SharePage({ name }: { name: string }) {
  const cfg = useShell();
  useEmitter(sharing);
  useLayoutEffect(() => applyTheme(cfg.theme), [cfg.theme]);
  const { inputs, outputs } = useDevices();
  const [called, setCalled] = useState(sharing.name || name);
  const { on, use, state, parts } = sharing;
  const title = !on || state === 'starting' ? 'Share this device' : state === 'lost' ? 'Can’t reach WebDE' : use ? `In use by ${use.name}` : 'This device is shared';
  useEffect(() => { document.title = on ? `${title} – WebDE` : 'Share this device – WebDE'; }, [on, title]);
  // Closing the tab ends a meeting's sound: the browser asks first.
  useEffect(() => {
    if (!use) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [use]);
  const shared = on && state !== 'starting';
  return (
    <div className="share-page" style={{ background: wallpaperCss(cfg.theme.wallpaper) }}>
      <main className="k-panel share-card">
        <header>
          <h1>{shared && <StatusDot tone={state === 'lost' ? 'warning' : use ? 'critical' : 'ok'} label={state === 'lost' ? 'Not connected' : use ? 'In use' : 'Ready'} showLabel={false} />}{title}</h1>
          <p aria-live="polite">{!shared ? 'Use its microphone and speakers in a session that’s open on another device.'
            : state === 'lost' ? 'Trying again. If it takes longer than a minute, the session goes on without this device.'
              : use ? `Chosen on ${use.by || 'another device'}. Only one session can use this device at a time.`
                : `No session is using it. On the other device, open the sound menu and choose ${called}.`}</p>
        </header>
        {!shared && <label className="share-name"><span>Name</span><TextField value={called} onChange={setCalled} maxLength={60} /></label>}
        <div>
          <Part part="microphone" icon={Mic} label="Microphone" devices={inputs} />
          <Part part="speakers" icon={Volume2} label="Speakers" devices={canPickOutput() ? outputs : null} />
        </div>
        <p>{shared ? 'Keep this page open. Closing it stops sharing.' : 'Your browser asks for permission first. Nothing is sent until a session uses this device.'}</p>
        <div className="share-actions">
          {shared ? <Button variant="danger" onClick={() => sharing.stop()}>Stop sharing</Button> : <>
            <Button variant="plain" onClick={() => { location.href = location.pathname; }}>Back to sessions</Button>
            <Button variant="primary" disabled={state === 'starting' || !(parts.microphone || parts.speakers)}
              onClick={() => { sharing.set({ name: called.trim() || name }); sharing.start(); }}>Start sharing</Button>
          </>}
        </div>
      </main>
      <Toasts />
    </div>
  );
}
