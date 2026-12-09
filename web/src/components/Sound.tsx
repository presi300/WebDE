// Sound: one bar widget (and Settings section) for the session's sound
// output and microphone, with a volume for every app playing or recording.

import { useEffect, useState } from 'react';
import type { MixerLevel, MixerStream, MixerTarget, Session } from '../session/Session';
import { audioDevices, audioPref, canPickOutput, devicePrefs, saveDevicePrefs, type DevicePrefs } from '../session/audio';
import { useEmitter } from '../store';
import { AppIcon, Popover, usePopover } from './ui';
import { openSettings } from './WebApps';

const MAX = 150;

/** A speaker glyph showing the level (or muted). */
export function SpeakerIcon({ level, muted, size = 16 }: { level: number; muted: boolean; size?: number }) {
  return (
    <svg className="speaker-icon" viewBox="0 0 16 16" width={size} height={size}>
      <path className="fill" d="M2 6h2.5L8 3v10L4.5 10H2z" />
      {muted
        ? <path d="M10.5 6l4 4M14.5 6l-4 4" />
        : <>
          {level > 0 && <path d="M10.2 6.2a2.6 2.6 0 0 1 0 3.6" />}
          {level > 40 && <path d="M12 4.6a5 5 0 0 1 0 6.8" />}
          {level > 90 && <path d="M13.8 3a7.4 7.4 0 0 1 0 10" />}
        </>}
    </svg>
  );
}

function MicIcon({ muted, size = 16 }: { muted?: boolean; size?: number }) {
  return (
    <svg className="speaker-icon" viewBox="0 0 16 16" width={size} height={size}>
      <path className="fill" d="M6 2.5a2 2 0 0 1 4 0v5a2 2 0 0 1-4 0z" />
      <path d="M3.8 7.2a4.2 4.2 0 0 0 8.4 0M8 11.5V14M5.5 14h5" />
      {muted && <path d="M2.5 2.5l11 11" />}
    </svg>
  );
}

/** Mute button + slider + percentage. */
function Level({ level, onChange, icon, label, disabled }: {
  level: MixerLevel; onChange: (c: Partial<MixerLevel>) => void; icon: 'speaker' | 'mic'; label: string; disabled?: boolean;
}) {
  const muted = level.mute || level.volume === 0;
  return (
    <div className={`mix-level${level.mute ? ' muted' : ''}`}>
      <button className="mix-mute" disabled={disabled} title={level.mute ? `Unmute ${label}` : `Mute ${label}`}
        onClick={() => onChange({ mute: !level.mute })}>
        {icon === 'mic' ? <MicIcon muted={muted} /> : <SpeakerIcon level={level.volume} muted={muted} />}
      </button>
      <input type="range" min={0} max={MAX} step={1} value={Math.min(MAX, level.volume)} disabled={disabled} aria-label={`${label} volume`}
        style={{ '--fill': `${(Math.min(MAX, level.volume) / MAX) * 100}%` } as React.CSSProperties}
        onChange={(e) => onChange({ volume: Number(e.target.value), ...(level.mute ? { mute: false } : {}) })} />
      <span className={`mix-pct${level.volume > 100 ? ' loud' : ''}`}>{Math.round(level.volume)}%</span>
    </div>
  );
}

function Stream({ s, x, target }: { s: Session; x: MixerStream; target: MixerTarget }) {
  return (
    <div className={`mix-app${x.corked ? ' idle' : ''}`}>
      <AppIcon name={x.icon || x.name.toLowerCase()} label={x.name} size={28} />
      <div className="mix-app-body">
        <div className="mix-app-name" title={x.title ? `${x.name} — ${x.title}` : x.name}>
          {x.name}{x.title && <span className="muted"> · {x.title}</span>}
        </div>
        <Level level={x} label={x.name} icon={target === 'source_output' ? 'mic' : 'speaker'} onChange={(c) => s.setVolume(target, c, x.id)} />
      </div>
    </div>
  );
}

/** The whole mixer (bar popover and Settings). */
export function Mixer({ s, full, onClose }: { s: Session; full?: boolean; onClose?: () => void }) {
  useEmitter(s);
  const m = s.mixer;
  if (!s.audioAvailable) return <p className="muted">This session has no sound: WebDE found no PulseAudio or PipeWire server.</p>;
  const canMic = !!navigator.mediaDevices && window.isSecureContext;
  return (
    <div className={`mixer${full ? ' full' : ''}`}>
      <div className="mix-head">
        <span className="mix-title">Sound</span>
        <label className="mix-switch" title="Play the session's sound on this device (muting here doesn't change what other devices hear)">
          <span>Play here</span>
          <button type="button" role="switch" aria-checked={audioPref.on} className={`toggle${audioPref.on ? ' on' : ''}`} onClick={() => s.toggleAudio()}><span /></button>
        </label>
      </div>
      {m?.output && <Level level={m.output} label="sound" icon="speaker" onChange={(c) => s.setVolume('sink', c)} />}
      <div className="mix-list">
        {m?.apps.length ? m.apps.map((x) => <Stream key={x.id} s={s} x={x} target="sink_input" />)
          : <div className="mix-empty muted">No app is playing sound</div>}
      </div>

      <div className="mix-head">
        <span className="mix-title">Microphone</span>
        <label className="mix-switch" title={canMic ? 'Let apps hear this device\'s microphone' : 'The microphone needs a secure page (HTTPS)'}>
          <span>{s.mic.on ? <b className="mix-live">Live</b> : 'Share'}</span>
          <button type="button" role="switch" aria-checked={s.mic.on} disabled={!canMic} className={`toggle${s.mic.on ? ' on' : ''}`} onClick={() => s.toggleMic()}><span /></button>
        </label>
      </div>
      {m?.input && <Level level={m.input} label="the microphone" icon="mic" onChange={(c) => s.setVolume('source', c)} />}
      <div className="mix-list">
        {m?.recording.length ? m.recording.map((x) => <Stream key={x.id} s={s} x={x} target="source_output" />)
          : <div className="mix-empty muted">No app is listening</div>}
      </div>
      {!full && <button className="mix-more" onClick={() => { onClose?.(); openSettings('sound'); }}>Sound settings…</button>}
    </div>
  );
}

/** Bar widget: speaker showing the level; scroll to change it, middle
 * click to mute; a red dot while the microphone is shared. */
export function SoundWidget({ s }: { s: Session | null }) {
  useEmitter(s);
  const [anchor, toggle, close] = usePopover();
  if (!s?.audioAvailable) return null;
  const out = s.mixer?.output;
  const muted = !audioPref.on || !!out?.mute;
  const title = !audioPref.on ? 'Sound: not playing on this device' : out ? `Sound: ${out.mute ? 'muted' : `${Math.round(out.volume)}%`}` : 'Sound';
  return (
    <>
      <button className={`bar-btn icon sound-btn${muted ? ' off' : ''}${anchor ? ' open' : ''}`} data-popover-anchor
        title={`${title}${s.mic.on ? ' · microphone shared' : ''}\nScroll to change the volume, middle-click to mute`}
        onClick={toggle}
        onAuxClick={(e) => { if (e.button === 1 && out) { e.preventDefault(); s.setVolume('sink', { mute: !out.mute }); } }}
        onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }}
        onWheel={(e) => {
          if (!out) return;
          const v = Math.max(0, Math.min(100, Math.round((out.volume + (e.deltaY < 0 ? 5 : -5)) / 5) * 5));
          if (v !== out.volume || out.mute) s.setVolume('sink', { volume: v, ...(out.mute ? { mute: false } : {}) });
        }}>
        <SpeakerIcon level={out?.volume ?? 100} muted={muted} size={18} />
        {s.mic.on && <span className="mic-dot" />}
      </button>
      {anchor && <Popover anchor={anchor} onClose={close} className="sound-popover"><Mixer s={s} onClose={close} /></Popover>}
    </>
  );
}

/** Settings → Sound: the mixer, and this device's speakers and microphone. */
export function SoundSettings({ s }: { s: Session }) {
  const [prefs, setPrefs] = useState<DevicePrefs>({ ...devicePrefs });
  const [devices, setDevices] = useState<{ inputs: MediaDeviceInfo[]; outputs: MediaDeviceInfo[] }>({ inputs: [], outputs: [] });
  useEmitter(s);
  useEffect(() => {
    const load = () => audioDevices().then(setDevices);
    load();
    navigator.mediaDevices?.addEventListener?.('devicechange', load);
    return () => navigator.mediaDevices?.removeEventListener?.('devicechange', load);
  }, [s.mic.on]);
  const update = (p: Partial<DevicePrefs>, restartMic = false) => {
    saveDevicePrefs(p);
    setPrefs({ ...devicePrefs });
    if (restartMic) s.restartMic();
  };
  const name = (d: MediaDeviceInfo, i: number, kind: string) => d.label || `${kind} ${i + 1}`;
  return (
    <>
      <h2>Sound</h2>
      <p className="muted">Volumes are the session's: every device connected to it hears the same mix. The devices and microphone processing below are for <b>this browser</b>.</p>
      <Mixer s={s} full />
      <h3>This device</h3>
      {canPickOutput() && (
        <label className="set-row">
          <span className="set-label">Speakers</span>
          <span className="set-control">
            <select value={prefs.output} onChange={(e) => update({ output: e.target.value })}>
              <option value="">System default</option>
              {devices.outputs.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{name(d, i, 'Speakers')}</option>)}
            </select>
          </span>
        </label>
      )}
      <label className="set-row">
        <span className="set-label">Microphone{!devices.inputs.some((d) => d.label) && <small>Names appear once the microphone has been shared</small>}</span>
        <span className="set-control">
          <select value={prefs.input} onChange={(e) => update({ input: e.target.value }, true)}>
            <option value="">System default</option>
            {devices.inputs.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{name(d, i, 'Microphone')}</option>)}
          </select>
        </span>
      </label>
      {([
        ['echoCancellation', 'Echo cancellation', 'Keeps the speakers out of the microphone (headphones don\'t need it)'],
        ['noiseSuppression', 'Noise suppression', 'Filters out background noise'],
        ['autoGainControl', 'Automatic level', 'Evens out how loud you are; off for music'],
      ] as const).map(([k, label, hint]) => (
        <label key={k} className="set-row">
          <span className="set-label">{label}<small>{hint}</small></span>
          <span className="set-control">
            <button type="button" role="switch" aria-checked={prefs[k]} className={`toggle${prefs[k] ? ' on' : ''}`}
              onClick={(e) => { e.preventDefault(); update({ [k]: !prefs[k] }, true); }}><span /></button>
          </span>
        </label>
      ))}
    </>
  );
}
