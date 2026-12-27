// Sound: one bar widget (and the mixer in Settings) for the session's sound
// output, microphone and camera, with a volume for every app playing or
// recording.

import { type MixerLevel, type MixerStream, type MixerTarget, type Session } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Mic, MicOff, ScreenShare, Video, Volume, Volume1, Volume2, VolumeX } from 'lucide-react';
import type { ReactNode } from 'react';
import { Icon, Popover, SliderRow, usePopover, type LucideIcon } from '@webde/kit';
import { AppIcon } from '../ui';
import { openSettings } from '../WebApps';
import { SoundDevices } from './SoundDevices';

const MAX = 150;

/** A speaker showing the level (or muted). */
export function SpeakerIcon({ level, muted, size = 16 }: { level: number; muted: boolean; size?: number }) {
  const I = muted ? VolumeX : level <= 0 ? Volume : level <= 50 ? Volume1 : Volume2;
  return <Icon icon={I} size={size} />;
}

const pct = (v: number) => `${Math.round(v)}%`;

/** A level (the session's, or an app's): its name, mute and volume. A
 * change of volume unmutes it. */
function Level({ level, onChange, mic, label, media, detail, disabled, className }: {
  level: MixerLevel; onChange: (c: Partial<MixerLevel>) => void; mic?: boolean; label: string; media?: ReactNode; detail?: ReactNode; disabled?: boolean; className?: string;
}) {
  const speaker = level.volume <= 0 ? Volume : level.volume <= 50 ? Volume1 : Volume2;
  return (
    <SliderRow className={className} media={media} label={label} detail={detail} value={level.volume} min={0} max={MAX} format={pct} warnAbove={100}
      muted={level.mute} onMute={(m) => onChange({ mute: m })} muteIcon={mic ? Mic : speaker} mutedIcon={mic ? MicOff : VolumeX} disabled={disabled}
      onChange={(v) => onChange({ volume: v, ...(level.mute ? { mute: false } : {}) })} />
  );
}

function Stream({ s, x, target }: { s: Session; x: MixerStream; target: MixerTarget }) {
  return (
    <Level className={x.corked ? 'mix-idle' : undefined} level={x} label={x.name} detail={x.title || undefined} mic={target === 'source_output'}
      media={<AppIcon name={x.icon || x.name.toLowerCase()} label={x.name} size={28} />} onChange={(c) => s.setVolume(target, c, x.id)} />
  );
}

/** What apps can hear or see of someone now, through this device or another:
 * the microphone while it's on, the camera while an app uses it. */
export function live(s: Session): { label: string; icon: LucideIcon }[] {
  return [
    ...(s.cameraUsed && s.place('camera') !== 'off' ? [{ label: 'Camera on', icon: Video }] : []),
    ...(s.place('microphone') !== 'off' ? [{ label: 'Microphone on', icon: Mic }] : []),
  ];
}

/** Those, on the bar. */
export function Live({ s, vertical }: { s: Session; vertical: boolean }) {
  return live(s).map(({ label, icon }) => <span key={label} className="live-mark" aria-label={label}><Icon icon={icon} size="sm" />{!vertical && label}</span>);
}

/** A button on the bar while an app shares this device's screen. */
export function ScreenShared({ s, vertical }: { s: Session; vertical: boolean }) {
  if (!s.sharesScreen) return null;
  return (
    <button className="live-mark live-stop" onClick={() => s.stopScreens()} aria-label="Stop sharing your screen" title="An app is sharing your screen. Click to stop.">
      <Icon icon={ScreenShare} size="sm" />{!vertical && 'Stop sharing'}
    </button>
  );
}

/** The whole mixer (bar popover and Settings). */
export function Mixer({ s, full, onClose }: { s: Session; full?: boolean; onClose?: () => void }) {
  useEmitter(s);
  const m = s.mixer;
  if (!s.audioAvailable) return <>{s.cameraAvailable && <SoundDevices s={s} />}<p className="k-weak">This session has no sound, because WebDE didn’t find a PulseAudio or PipeWire server.</p></>;
  return (
    <div className={`mixer${full ? ' full' : ''}`}>
      <SoundDevices s={s} />
      <div className="mix-head"><span className="mix-title">Sound</span></div>
      {m?.output && <Level level={m.output} label="All apps" onChange={(c) => s.setVolume('sink', c)} />}
      <div className="mix-list">
        {m?.apps.length ? m.apps.map((x) => <Stream key={x.id} s={s} x={x} target="sink_input" />)
          : <div className="mix-empty k-weak">No apps are playing sound.</div>}
      </div>

      <div className="mix-head"><span className="mix-title">Microphone</span></div>
      {m?.input && <Level level={m.input} label="All apps" mic onChange={(c) => s.setVolume('source', c)} />}
      <div className="mix-list">
        {m?.recording.length ? m.recording.map((x) => <Stream key={x.id} s={s} x={x} target="source_output" />)
          : <div className="mix-empty k-weak">No apps are using the microphone.</div>}
      </div>
      {!full && <button className="mix-more" onClick={() => { onClose?.(); openSettings('sound'); }}>Sound settings…</button>}
    </div>
  );
}

/** Bar widget: speaker showing the level; scroll to change it, middle
 * click to mute; says when the microphone is on. */
export function SoundWidget({ s, vertical }: { s: Session | null; vertical: boolean }) {
  useEmitter(s);
  const [anchor, toggle, close] = usePopover();
  // (Without sound, the camera's choice is still here.)
  if (!s) return null;
  if (!(s.audioAvailable || s.cameraAvailable)) return <ScreenShared s={s} vertical={vertical} />;
  const out = s.mixer?.output;
  const silent = s.place('speakers') === 'off', marks = live(s);
  const muted = silent || !!out?.mute;
  const title = !s.audioAvailable ? 'Camera' : silent ? 'Sound: not playing on this device' : out ? `Sound: ${out.mute ? 'muted' : `${Math.round(out.volume)}%`}` : 'Sound';
  return (
    <>
      <ScreenShared s={s} vertical={vertical} />
      <button className={`bar-btn${marks.length && !vertical ? '' : ' icon'} sound-btn${muted ? ' off' : ''}${anchor ? ' open' : ''}`}
        title={`${[title, ...marks.map((m) => m.label)].join('\n')}${out ? '\nScroll to change the volume, middle-click to mute' : ''}`}
        onClick={toggle}
        onAuxClick={(e) => { if (e.button === 1 && out) { e.preventDefault(); s.setVolume('sink', { mute: !out.mute }); } }}
        onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }}
        onWheel={(e) => {
          if (!out) return;
          const v = Math.max(0, Math.min(100, Math.round((out.volume + (e.deltaY < 0 ? 5 : -5)) / 5) * 5));
          if (v !== out.volume || out.mute) s.setVolume('sink', { volume: v, ...(out.mute ? { mute: false } : {}) });
        }}>
        {s.audioAvailable ? <SpeakerIcon level={out?.volume ?? 100} muted={muted} size={18} /> : <Icon icon={Video} size={18} />}
        <Live s={s} vertical={vertical} />
      </button>
      {anchor && <Popover anchor={anchor} onClose={close} className="sound-popover" label="Sound"><Mixer s={s} onClose={close} /></Popover>}
    </>
  );
}
