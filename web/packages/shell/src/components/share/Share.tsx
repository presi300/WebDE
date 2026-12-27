// The page that shares this device (/?share): its microphone, speakers
// and camera, for a session that's open on another device. A page of its own, with no
// session in it, so a laptop needs nothing more open in a meeting.

import { useEffect, useState } from 'react';
import { Mic, Video, Volume2 } from 'lucide-react';
import { audioDevices, canPickOutput, devicePrefs, named, saveDevicePrefs, sharing, type Devices, type SharedParts } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, cls, Icon, Select, StatusDot, TextField, Toggle, type LucideIcon } from '@webde/kit';
import { useShell } from '../../shell/config';
import { useTheme } from '../../shell/panels';
import { Toasts } from '../ui';
import { wallpaperCss } from '../../shell/wallpapers';
import './share.css';

/** Where the page is. */
export const shareAddress = () => `${location.pathname}?share`;
export const isSharePage = new URLSearchParams(location.search).has('share');

/** This browser's microphones, speakers and cameras. (Their names are only
 * known once it may use them.) */
function useDevices() {
  const [found, set] = useState<Devices>({ inputs: [], outputs: [], cameras: [], hasCamera: false });
  const state = sharing.state;
  useEffect(() => {
    const load = () => audioDevices().then(set);
    load();
    navigator.mediaDevices?.addEventListener?.('devicechange', load);
    return () => navigator.mediaDevices?.removeEventListener?.('devicechange', load);
  }, [state]);
  return found;
}

const PREF = { microphone: 'input', speakers: 'output', camera: 'camera' } as const;
/** While it's used, and apps hear or see someone. */
const USED = { microphone: 'On. Apps can hear it.', speakers: 'Playing the session’s sound', camera: 'On. An app is using it.' };

function Part({ part, icon, label, devices }: { part: keyof SharedParts; icon: LucideIcon; label: string; devices: MediaDeviceInfo[] | null }) {
  const on = sharing.parts[part], used = !!sharing.use?.[part];
  const pref = PREF[part];
  // The camera is on only while an app wants it.
  const waits = part === 'camera' && used && !sharing.filming;
  const [chosen, setChosen] = useState(devicePrefs()[pref]);
  const lost = sharing.state === 'lost';
  const note = !on ? 'Not shared' : lost ? 'Not connected' : waits ? 'Off until an app uses it' : used ? USED[part] : sharing.on ? 'Ready' : 'Shared after you start';
  const names: [string, string][] = [['', 'System default'], ...(devices ?? []).map((d, i): [string, string] => [d.deviceId, d.label || `${label} ${i + 1}`])];
  return (
    <div className="share-part">
      <Icon icon={icon} />
      <span className="share-part-text">
        <span>{label}</span>
        <small className={cls(used && !lost && !waits && part !== 'speakers' && 'live')}>{note}</small>
      </span>
      {devices && <Select value={names.some(([v]) => v === chosen) ? chosen : ''} options={names} label={`${label} to share`} onChange={(v) => {
        setChosen(v);
        saveDevicePrefs({ [pref]: v });
        if (part === 'microphone') sharing.restartMic();
        else if (part === 'camera') sharing.restartCamera();
      }} />}
      <Toggle value={on} label={`Share the ${label.toLowerCase()}`} onChange={(v) => sharing.set({ [part]: v })} />
    </div>
  );
}

/** `name`: what the server calls this device. */
export function SharePage({ name }: { name: string }) {
  const cfg = useShell();
  useEmitter(sharing);
  useTheme(cfg.theme);
  const { inputs, outputs, cameras } = useDevices();
  const [called, setCalled] = useState(sharing.name || name);
  const { on, use, state, hasCamera } = sharing;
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
          <p aria-live="polite">{!shared ? `Use the ${named({ microphone: true, speakers: true, camera: hasCamera })} of this device in a session that’s open on another device.`
            : state === 'lost' ? 'Reconnecting… If this takes longer than a minute, the session continues without this device.'
              : use ? `Selected on ${use.by || 'another device'}. Only one session can use this device at a time.`
                : `No session is using this device yet. On the other device, open the sound menu and choose ${called}.`}</p>
        </header>
        {!shared && <label className="share-name"><span>Name</span><TextField value={called} onChange={setCalled} maxLength={60} /></label>}
        <div>
          <Part part="microphone" icon={Mic} label="Microphone" devices={inputs} />
          <Part part="speakers" icon={Volume2} label="Speakers" devices={canPickOutput() ? outputs : null} />
          {hasCamera && <Part part="camera" icon={Video} label="Camera" devices={cameras} />}
        </div>
        <p>{shared ? 'Keep this page open. Sharing stops when you close it.' : 'Your browser will ask for permission. Nothing is sent until a session uses this device.'}</p>
        <div className="share-actions">
          {shared ? <Button variant="danger" onClick={() => sharing.stop()}>Stop sharing</Button> : <>
            <Button variant="plain" onClick={() => { location.href = location.pathname; }}>Back to sessions</Button>
            <Button variant="primary" disabled={state === 'starting' || !named(sharing.shares)}
              onClick={() => { sharing.set({ name: called.trim() || name }); sharing.start(); }}>Start sharing</Button>
          </>}
        </div>
      </main>
      <Toasts />
    </div>
  );
}
