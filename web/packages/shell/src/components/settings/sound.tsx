// Settings → Sound: the session's mixer, this browser's speakers,
// microphone and camera, and the defaults.

import { useEffect, useState } from 'react';
import { audioDevices, canSendCamera, devicePrefs, kiosk, saveDevicePrefs, type DevicePrefs, type Devices } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, Select, Toggle } from '@webde/kit';
import { Mixer } from '../bar/Sound';
import { appLabel, useApps } from '../dialogs/AppShortcuts';
import { shareAddress } from '../share/Share';
import { serverToggle, useLabel } from './controls';
import type { SettingDef } from './model';
import { useSession } from './state';

/** This browser's sound devices (named once the microphone was shared). */
function useDevices() {
  const s = useSession();
  useEmitter(s);
  const [devices, setDevices] = useState<Devices>({ inputs: [], outputs: [], cameras: [], hasCamera: false });
  useEffect(() => {
    const load = () => audioDevices().then(setDevices);
    load();
    navigator.mediaDevices?.addEventListener?.('devicechange', load);
    return () => navigator.mediaDevices?.removeEventListener?.('devicechange', load);
  }, [s.mic.on, s.camera.on]);
  return devices;
}

/** This browser's sound settings; a change of microphone or its
 * processing restarts a shared microphone. */
function usePrefs(): [DevicePrefs, (p: Partial<DevicePrefs>, restartMic?: boolean) => void] {
  const s = useSession();
  const [prefs, setPrefs] = useState<DevicePrefs>(devicePrefs());
  return [prefs, (p, restartMic = false) => {
    saveDevicePrefs(p);
    setPrefs(devicePrefs());
    if (restartMic) s.restartMic();
  }];
}

const deviceName = (d: MediaDeviceInfo, i: number, kind: string) => d.label || `${kind} ${i + 1}`;

function Speakers() {
  const { outputs } = useDevices();
  const [prefs, update] = usePrefs();
  return <Select value={prefs.output} label={useLabel()} options={[['', 'System default'], ...outputs.map((d, i) => [d.deviceId, deviceName(d, i, 'Speakers')] as const)]}
    onChange={(v) => update({ output: v })} />;
}

function Microphone() {
  const { inputs } = useDevices();
  const [prefs, update] = usePrefs();
  return <Select value={prefs.input} label={useLabel()} options={[['', 'System default'], ...inputs.map((d, i) => [d.deviceId, deviceName(d, i, 'Microphone')] as const)]}
    onChange={(v) => update({ input: v }, true)} />;
}

function CameraChoice() {
  const s = useSession();
  const { cameras } = useDevices();
  const [prefs, update] = usePrefs();
  return <Select value={prefs.camera} label={useLabel()} options={[['', 'System default'], ...cameras.map((d, i) => [d.deviceId, deviceName(d, i, 'Camera')] as const)]}
    onChange={(v) => { update({ camera: v }); s.restartCamera(); }} />;
}

/** The apps that asked for the camera, and the answer they got. */
function CameraApps() {
  const s = useSession();
  useEmitter(s);
  const apps = useApps();
  useEffect(() => { s.askCameraApps(); }, [s]);
  if (!s.cameraApps?.length) return <p className="k-weak">No app has asked for the camera yet.</p>;
  return (
    <div className="camera-apps">
      {s.cameraApps.map((a) => (
        <div key={a.app} className="access-choice">
          <span>{a.app ? appLabel(a.app, apps) : 'Apps without a name'}<small className="k-weak">{a.allowed ? 'Allowed' : 'Not allowed'}</small></span>
          <Button size="sm" onClick={() => s.askCameraApps(a.app)}>Ask again</Button>
        </div>
      ))}
    </div>
  );
}

const processing = (key: 'echoCancellation' | 'noiseSuppression' | 'autoGainControl') => function Processing() {
  const [prefs, update] = usePrefs();
  return <Toggle value={prefs[key]} label={useLabel()} onChange={(v) => update({ [key]: v }, true)} />;
};

/** In a tab of its own: it has to stay open. */
function ShareDevice() {
  return <Button onClick={() => window.open(shareAddress(), 'webde-share')}>Share this device</Button>;
}

function SessionMixer() {
  return <Mixer s={useSession()} full />;
}

export const sound: SettingDef[] = [
  {
    id: 'sound.mixer', section: 'sound', group: 'Volume', scope: 'session', layout: 'bare', label: 'Volume mixer',
    description: 'The volumes are the same on every device that shows the session.',
    words: 'mixer mute speakers loud quiet microphone mic share live recording apps playing', Control: SessionMixer,
  },
  {
    id: 'sound.output', section: 'sound', group: 'This device', scope: 'browser', label: 'Speakers', words: 'output headphones audio device',
    when: (e) => e.pickOutput, Control: Speakers,
  },
  {
    id: 'sound.input', section: 'sound', group: 'This device', scope: 'browser', label: 'Microphone',
    description: 'Device names appear after you allow microphone access.', words: 'mic input audio device', Control: Microphone,
  },
  {
    id: 'sound.camera', section: 'sound', group: 'This device', scope: 'browser', label: 'Camera',
    description: 'Device names appear after you allow camera access.', words: 'webcam video meeting', when: () => canSendCamera(), Control: CameraChoice,
  },
  {
    id: 'sound.echoCancellation', section: 'sound', group: 'This device', scope: 'browser', label: 'Echo cancellation',
    description: 'Keeps the sound of your speakers out of the microphone. Not needed with headphones.', words: 'mic microphone', Control: processing('echoCancellation'),
  },
  {
    id: 'sound.noiseSuppression', section: 'sound', group: 'This device', scope: 'browser', label: 'Noise suppression',
    description: 'Removes background noise from the microphone.', words: 'mic microphone', Control: processing('noiseSuppression'),
  },
  {
    id: 'sound.autoGain', section: 'sound', group: 'This device', scope: 'browser', label: 'Automatic gain',
    description: 'Keeps your voice at an even volume. Turn this off to record music.', words: 'mic microphone gain agc', Control: processing('autoGainControl'),
  },
  {
    id: 'sound.share', section: 'sound', group: 'This device', scope: 'browser', label: 'Share with another device',
    description: 'Use the microphone, speakers and camera of this device in a session that’s open on another device.', words: 'meeting call remote laptop headset earbuds bluetooth',
    when: () => !kiosk, Control: ShareDevice,
  },
  {
    id: 'session.audio', section: 'sound', group: 'Sessions', label: 'Sound in sessions',
    description: 'Gives each new session its own virtual speakers and microphone.', words: 'audio pulseaudio pipewire',
    ...serverToggle('session.audio'),
  },
  {
    id: 'session.camera', section: 'sound', group: 'Sessions', label: 'Camera in sessions',
    description: 'Lets apps in new sessions use the camera of this device or of another one. Requires PipeWire.', words: 'webcam video pipewire meeting',
    ...serverToggle('session.camera'),
  },
  {
    id: 'sound.cameraApps', section: 'sound', group: 'Sessions', scope: 'session', layout: 'stacked', label: 'Camera permissions',
    description: 'Apps that have asked to use the camera. Choose Ask again to be asked the next time.', words: 'webcam permission allow privacy portal', Control: CameraApps,
  },
  {
    id: 'browser.sound', section: 'sound', group: 'Defaults for other browsers', advanced: true, label: 'Play sound',
    description: 'Whether a new browser plays the session’s sound.', words: 'audio default',
    ...serverToggle('browser.sound'),
  },
  {
    id: 'browser.echo_cancellation', section: 'sound', group: 'Defaults for other browsers', advanced: true, label: 'Echo cancellation', words: 'mic microphone default',
    ...serverToggle('browser.echo_cancellation'),
  },
  {
    id: 'browser.noise_suppression', section: 'sound', group: 'Defaults for other browsers', advanced: true, label: 'Noise suppression', words: 'mic microphone default',
    ...serverToggle('browser.noise_suppression'),
  },
  {
    id: 'browser.auto_gain', section: 'sound', group: 'Defaults for other browsers', advanced: true, label: 'Automatic gain', words: 'mic microphone gain default',
    ...serverToggle('browser.auto_gain'),
  },
];
