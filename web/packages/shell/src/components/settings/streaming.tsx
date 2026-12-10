// Settings → Streaming: how windows and sound are sent to this browser
// (live numbers, quality, resolution, video, motion, resizing, frame rate,
// bandwidth, sound quality), and the defaults other browsers start with.

import { useEffect, useState } from 'react';
import { AudioWaveform, Gauge, Image as ImageIcon, Music, Sparkles, Volume1, Wifi } from 'lucide-react';
import {
  canDecodeOpus, clampResolution, Emitter, getPath, loadResolution, loadStreamPrefs, manager, ownResolution, saveResolution, saveStreamPrefs,
  type Prefer, type Quality, type Resize, type Sound, type StreamSettings, type VideoEncoder,
} from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, OptionCards, Slider, Stats, Tabs, TextField, type LucideIcon } from '../../kit';
import { serverNumber, serverSelect, useLabel, type Options } from './controls';
import type { SettingDef } from './model';
import { useLoaded, useServer, useSession } from './state';

const DEFAULT_STREAM: StreamSettings = { quality: 'auto', video: 'auto', max_fps: 60, max_kbps: 0, prefer: 'balanced', resize: 'auto', sound: 'high' };

export const QUALITY: readonly { value: Quality; label: string; description: string; icon: LucideIcon }[] = [
  { value: 'auto', label: 'Automatic', description: 'Lossless when the connection allows, lighter when it doesn’t.', icon: Gauge },
  { value: 'lossless', label: 'Lossless', description: 'Every pixel exact. Games get far fewer frames.', icon: ImageIcon },
  { value: 'balanced', label: 'Balanced', description: 'Lossy while things change, then sharpened.', icon: Sparkles },
  { value: 'low', label: 'Low bandwidth', description: 'Strong compression, for slow connections.', icon: Wifi },
];
export const SOUND: readonly { value: Sound; label: string; description: string; icon: LucideIcon }[] = [
  { value: 'high', label: 'High', description: 'Opus at 160 kbit/s. Hard to tell from uncompressed.', icon: Music },
  { value: 'standard', label: 'Standard', description: 'Opus at 96 kbit/s. Good for music and calls.', icon: Volume1 },
  { value: 'low', label: 'Low bandwidth', description: 'Opus at 48 kbit/s, for slow connections.', icon: Wifi },
  { value: 'uncompressed', label: 'Uncompressed', description: 'About 1.5 Mbit/s while something plays.', icon: AudioWaveform },
];
const VIDEO: readonly { value: VideoEncoder; label: string }[] = [
  { value: 'auto', label: 'Automatic' }, { value: 'vaapi', label: 'Hardware' }, { value: 'x264', label: 'Software' }, { value: 'off', label: 'Off' },
];
const PREFER: readonly { value: Prefer; label: string }[] = [
  { value: 'smoothness', label: 'Smoothness' }, { value: 'balanced', label: 'Balanced' }, { value: 'sharpness', label: 'Sharpness' },
];
const RESIZE: readonly { value: Resize; label: string }[] = [
  { value: 'auto', label: 'Automatic' }, { value: 'live', label: 'Live' }, { value: 'pause', label: 'When paused' }, { value: 'release', label: 'On release' },
];
/** Frame rate stops. */
const FPS = [15, 24, 30, 45, 60, 90, 120, 144];
/** Bandwidth stops in kbit/s; 0 (no limit) last. */
const KBPS = [1000, 2000, 5000, 10_000, 20_000, 50_000, 100_000, 0];

const pairs = <T extends string>(o: readonly { value: T; label: string }[]): Options<T> => o.map((x) => [x.value, x.label] as const);
const kbpsLabel = (v: number) => (v === 0 ? 'No limit' : v >= 1000 ? `${v / 1000} Mbit/s` : `${v} kbit/s`);
const nearest = (stops: number[], v: number) => stops.reduce((best, s, i) => (Math.abs(s - v) < Math.abs(stops[best] - v) ? i : best), 0);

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
  setResolution(r: number) {
    saveResolution(r);
    this.resolution = loadResolution();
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

// ------------------------------------------------------------ this browser

/** The session's numbers right now, as tiles. */
function Live() {
  const s = useSession();
  useEmitter(s);
  const n = s.net;
  const kbps = s.stats.kbps;
  const tiles: [string, string, string?][] = [
    ['Frame rate', `${s.stats.fps} fps`, s.stats.video ? 'video' : undefined],
    ['Received', kbps < 1024 ? `${kbps.toFixed(0)} KiB/s` : `${(kbps / 1024).toFixed(1)} MiB/s`],
    ['Connection', n ? (n.bw_kbps >= 1000 ? `${(n.bw_kbps / 1000).toFixed(1)} Mbit/s` : `${n.bw_kbps} kbit/s`) : '…', n?.congested ? 'congested' : undefined],
    ['Latency', n ? `${n.rtt_ms.toFixed(0)} ms` : '…'],
  ];
  return <Stats className="set-live" look="plain" items={tiles.map(([label, value, note]) => ({ label, value: <>{value}{note && <span className="set-live-note">{note}</span>}</> }))} />;
}

function QualityCards() {
  const eff = useStream();
  return <OptionCards value={eff.quality} options={QUALITY} columns={2} look="compact" label={useLabel()} onChange={(v) => own.update({ quality: v })} />;
}

/** How sound is sent. Browsers that can't decode Opus get it
 * uncompressed whatever is chosen, and say so. */
function SoundCards() {
  const eff = useStream();
  const [opus, setOpus] = useState<boolean | null>(null);
  useEffect(() => { canDecodeOpus().then(setOpus); }, []);
  return (
    <>
      <OptionCards value={eff.sound} options={SOUND} columns={2} look="compact" label={useLabel()} onChange={(v) => own.update({ sound: v })} />
      {opus === false && <p className="k-weak set-note">This browser can’t decode Opus, so sound comes uncompressed.</p>}
    </>
  );
}

function segmented<K extends 'video' | 'prefer' | 'resize'>(key: K, options: readonly { value: NonNullable<StreamSettings[K]> & string; label: string }[]) {
  return function Segmented() {
    const eff = useStream();
    return <Tabs value={eff[key] as NonNullable<StreamSettings[K]> & string} options={options} label={useLabel()} onChange={(v) => own.update({ [key]: v })} />;
  };
}

/** A share of the screen's pixels, 25 % to 100 %, applied when let go
 * (each change makes every app draw again). */
function Resolution() {
  const s = useSession();
  useEmitter(own);
  const [pct, setPct] = useState(Math.round(own.resolution * 100));
  useEffect(() => setPct(Math.round(own.resolution * 100)), [own.resolution]);
  const w = Math.round(s.width * devicePixelRatio), h = Math.round(s.height * devicePixelRatio);
  const f = pct / 100;
  return (
    <span className="set-resolution">
      <Slider value={pct} min={25} max={100} step={5} label={useLabel()} format={(v) => `${v} %`} onChange={setPct}
        onCommit={(v) => { if (clampResolution(v / 100) !== own.resolution) own.setResolution(v / 100); }} />
      <span className="k-weak">{Math.round(w * f)} × {Math.round(h * f)} of {w} × {h}</span>
    </span>
  );
}

function Fps() {
  const eff = useStream();
  const [i, setI] = useState(nearest(FPS, eff.max_fps));
  useEffect(() => setI(nearest(FPS, eff.max_fps)), [eff.max_fps]);
  return <span className="set-resolution"><Slider value={i} min={0} max={FPS.length - 1} label={useLabel()} format={(v) => `${FPS[v]} fps`} onChange={setI}
    onCommit={(v) => own.update({ max_fps: FPS[v] })} /></span>;
}

function Bandwidth() {
  const eff = useStream();
  const at = KBPS.indexOf(eff.max_kbps);
  const [i, setI] = useState(at < 0 ? nearest(KBPS.slice(0, -1), eff.max_kbps) : at);
  useEffect(() => { const a = KBPS.indexOf(eff.max_kbps); setI(a < 0 ? nearest(KBPS.slice(0, -1), eff.max_kbps) : a); }, [eff.max_kbps]);
  return (
    <span className="set-bandwidth">
      <Slider value={i} min={0} max={KBPS.length - 1} label={useLabel()} format={(v) => kbpsLabel(KBPS[v])} onChange={setI}
        onCommit={(v) => own.update({ max_kbps: KBPS[v] })} />
      <TextField className="set-number" type="number" min={0} value={eff.max_kbps ? String(eff.max_kbps) : ''} placeholder="No limit" aria-label="Bandwidth limit in kbit/s"
        onCommit={(v) => own.update({ max_kbps: Math.max(0, Number(v) || 0) })} />
      <span className="k-weak">kbit/s</span>
    </span>
  );
}

function UseDefaults() {
  useEmitter(own);
  return <Button disabled={!own.prefs && !ownResolution()} onClick={() => own.reset()}>Use the server defaults</Button>;
}

// ------------------------------------------------------------ defaults

/** The default resolution for other browsers, 25 % to 100 %. */
function DefaultResolution() {
  const s = useServer();
  const raw = getPath(s.draft, 'stream.resolution');
  const v = typeof raw === 'number' ? raw : raw === 'standard' ? 0.5 : 1;
  return <Slider value={Math.round(v * 100)} min={25} max={100} step={5} label={useLabel()} format={(x) => `${x} %`} onChange={(x) => s.set('stream.resolution', x / 100)} />;
}

const HERE = 'This browser';
const DEFAULTS = 'Defaults for other browsers';

export const STREAMING_GROUPS = {
  [HERE]: 'How windows and sound are sent to this browser. Changes apply at once to every session in this tab.',
  [DEFAULTS]: 'What each browser starts with, until it chooses for itself.',
};

const PREFER_HINT = 'Smoothness switches to video as soon as something scrolls or animates. Balanced uses video while things move and sharpens shortly after. Sharpness uses video only for long motion.';
const RESIZE_HINT = 'Automatic is live on the server and on fast networks, otherwise when the pointer pauses. Live redraws while you drag, which lags on slow networks.';

export const streaming: SettingDef[] = [
  {
    id: 'stream.live', section: 'streaming', group: HERE, scope: 'none', layout: 'stacked', label: 'Right now',
    description: 'The session shown in this tab.', words: 'monitor fps latency ping bandwidth statistics', Control: Live,
  },
  {
    id: 'stream.own.quality', section: 'streaming', group: HERE, scope: 'browser', layout: 'stacked', label: 'Quality',
    words: 'image compression lossless lossy sharp blurry', choices: QUALITY.map((q) => q.label), Control: QualityCards,
  },
  {
    id: 'stream.own.resolution', section: 'streaming', group: HERE, scope: 'browser', label: 'Resolution',
    description: 'The share of this screen’s pixels windows are sent at. Lower is lighter to send and softer; good for games.',
    words: 'hidpi retina scale pixels dpi render resolution performance games', Control: Resolution,
  },
  {
    id: 'stream.own.max_fps', section: 'streaming', group: HERE, scope: 'browser', label: 'Maximum frame rate', description: 'Per window.',
    words: 'fps frames per second refresh hz', Control: Fps,
  },
  {
    id: 'stream.own.max_kbps', section: 'streaming', group: HERE, scope: 'browser', layout: 'stacked', label: 'Bandwidth limit',
    words: 'bitrate data limit network speed kbps mbit', Control: Bandwidth,
  },
  {
    id: 'stream.own.video', section: 'streaming', group: HERE, scope: 'browser', layout: 'stacked', label: 'Video encoder',
    description: 'Games and videos are sent as H.264 video. Hardware uses the GPU (VAAPI).', words: 'h264 encoder hardware vaapi gpu x264 games',
    choices: VIDEO.map((x) => x.label), Control: segmented('video', VIDEO),
  },
  {
    id: 'stream.own.prefer', section: 'streaming', group: HERE, scope: 'browser', layout: 'stacked', label: 'Motion', description: PREFER_HINT,
    words: 'scrolling animation motion smooth sharp', choices: PREFER.map((x) => x.label), Control: segmented('prefer', PREFER),
  },
  {
    id: 'stream.own.resize', section: 'streaming', group: HERE, scope: 'browser', layout: 'stacked', label: 'Window resizing', description: RESIZE_HINT,
    words: 'resize drag live', choices: RESIZE.map((x) => x.label), Control: segmented('resize', RESIZE),
  },
  {
    id: 'stream.own.sound', section: 'streaming', group: HERE, scope: 'browser', layout: 'stacked', label: 'Sound quality',
    description: 'How much the session’s sound is compressed (Opus). Lower uses less of the connection.',
    words: 'audio sound opus compression bitrate music uncompressed pcm', choices: SOUND.map((x) => x.label), Control: SoundCards,
  },
  {
    id: 'stream.own.reset', section: 'streaming', group: HERE, scope: 'browser', label: 'This browser’s streaming settings',
    description: 'Use the server’s defaults again.', words: 'reset defaults', Control: UseDefaults,
  },
  {
    id: 'stream.quality', section: 'streaming', group: DEFAULTS, advanced: true, label: 'Quality', words: 'default compression',
    ...serverSelect('stream.quality', pairs(QUALITY), 'auto'),
  },
  {
    id: 'stream.resolution', section: 'streaming', group: DEFAULTS, advanced: true, label: 'Resolution', words: 'default hidpi',
    scope: 'server', keys: ['stream.resolution'], Control: DefaultResolution,
  },
  {
    id: 'stream.max_fps', section: 'streaming', group: DEFAULTS, advanced: true, label: 'Maximum frame rate', words: 'default fps',
    ...serverNumber('stream.max_fps', 1, 240, 60),
  },
  {
    id: 'stream.max_kbps', section: 'streaming', group: DEFAULTS, advanced: true, label: 'Bandwidth limit (kbit/s)', description: '0 for no limit.',
    words: 'default bitrate', ...serverNumber('stream.max_kbps', 0, 10_000_000, 0),
  },
  {
    id: 'stream.video', section: 'streaming', group: DEFAULTS, advanced: true, label: 'Video encoder', words: 'default h264 vaapi x264',
    ...serverSelect('stream.video', pairs(VIDEO), 'auto'),
  },
  {
    id: 'stream.prefer', section: 'streaming', group: DEFAULTS, advanced: true, label: 'Motion', words: 'default',
    ...serverSelect('stream.prefer', pairs(PREFER), 'balanced'),
  },
  {
    id: 'stream.sound', section: 'streaming', group: DEFAULTS, advanced: true, label: 'Sound quality', words: 'default audio opus',
    ...serverSelect('stream.sound', pairs(SOUND), 'high'),
  },
  {
    id: 'stream.resize', section: 'streaming', group: DEFAULTS, advanced: true, label: 'Window resizing', words: 'default',
    ...serverSelect('stream.resize', pairs(RESIZE), 'auto'),
  },
];
