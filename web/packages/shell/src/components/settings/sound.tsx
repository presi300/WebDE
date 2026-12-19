// Settings → Sound: the session's mixer, this browser's speakers and
// microphone, and the defaults.

import { useEffect, useState } from 'react';
import { audioDevices, devicePrefs, kiosk, saveDevicePrefs, type DevicePrefs } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, Select, Toggle } from '../../kit';
import { Mixer } from '../bar/Sound';
import { shareAddress } from '../share/Share';
import { serverToggle, useLabel } from './controls';
import type { SettingDef } from './model';
import { useSession } from './state';

/** This browser's sound devices (named once the microphone was shared). */
function useDevices() {
  const s = useSession();
  useEmitter(s);
  const [devices, setDevices] = useState<{ inputs: MediaDeviceInfo[]; outputs: MediaDeviceInfo[] }>({ inputs: [], outputs: [] });
  useEffect(() => {
    const load = () => audioDevices().then(setDevices);
    load();
    navigator.mediaDevices?.addEventListener?.('devicechange', load);
    return () => navigator.mediaDevices?.removeEventListener?.('devicechange', load);
  }, [s.mic.on]);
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
    description: 'Every device connected to the session hears the same mix.',
    words: 'mixer mute speakers loud quiet microphone mic share live recording apps playing', Control: SessionMixer,
  },
  {
    id: 'sound.output', section: 'sound', group: 'This device', scope: 'browser', label: 'Speakers', words: 'output headphones audio device',
    when: (e) => e.pickOutput, Control: Speakers,
  },
  {
    id: 'sound.input', section: 'sound', group: 'This device', scope: 'browser', label: 'Microphone',
    description: 'Device names appear once you allow microphone access.', words: 'mic input audio device', Control: Microphone,
  },
  {
    id: 'sound.echoCancellation', section: 'sound', group: 'This device', scope: 'browser', label: 'Echo cancellation',
    description: 'Stops the speakers from echoing into the microphone. Not needed with headphones.', words: 'mic microphone', Control: processing('echoCancellation'),
  },
  {
    id: 'sound.noiseSuppression', section: 'sound', group: 'This device', scope: 'browser', label: 'Noise suppression',
    description: 'Filters out background noise.', words: 'mic microphone', Control: processing('noiseSuppression'),
  },
  {
    id: 'sound.autoGain', section: 'sound', group: 'This device', scope: 'browser', label: 'Automatic gain',
    description: 'Keeps your voice at an even volume. Turn it off for music.', words: 'mic microphone gain agc', Control: processing('autoGainControl'),
  },
  {
    id: 'sound.share', section: 'sound', group: 'This device', scope: 'browser', label: 'Share with another device',
    description: 'Use this device’s microphone and speakers in a session that’s open on another device.', words: 'meeting call remote laptop headset earbuds bluetooth',
    when: () => !kiosk, Control: ShareDevice,
  },
  {
    id: 'session.audio', section: 'sound', group: 'Sessions', label: 'Sound in sessions',
    description: 'A virtual speaker and microphone in each new session.', words: 'audio pulseaudio pipewire',
    ...serverToggle('session.audio'),
  },
  {
    id: 'browser.sound', section: 'sound', group: 'Defaults for other browsers', advanced: true, label: 'Play sound',
    description: 'Whether a browser plays the session’s sound until it’s changed there.', words: 'audio default',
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
