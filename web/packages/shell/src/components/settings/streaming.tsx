// Settings → Streaming: how windows and sound are sent to this browser
// (live numbers, quality, resolution, video, motion, resizing, frame rate,
// bandwidth, sound quality), and the defaults other browsers start with.

import { useEffect, useState } from 'react';
import { AudioWaveform, Music, Volume1, Wifi } from 'lucide-react';
import {
  canDecodeHevc, canDecodeOpus, clampResolution, getPath, ownResolution, streamPrefs,
  type Prefer, type Resize, type Sound, type StreamSettings, type VideoCodec, type VideoEncoder,
} from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, OptionCards, Select, Slider, Stats, Tabs, TextField, Toggle, type LucideIcon } from '../../kit';
import { SlowLine, uneven } from '../Slowdown';
import { serverNumber, serverSelect, serverToggle, useLabel, type Options } from './controls';
import type { SettingDef } from './model';
import { useLoaded, useServer, useSession } from './state';
import { GAMES_QUALITY, QUALITY } from './streamChoices';

const DEFAULT_STREAM: StreamSettings = { quality: 'auto', games_quality: 'same', video: 'auto', codec: 'auto', max_fps: 60, max_kbps: 0, prefer: 'balanced', resize: 'auto', sharp_upscaling: true, sound: 'high' };

export const SOUND: readonly { value: Sound; label: string; description: string; icon: LucideIcon }[] = [
  { value: 'high', label: 'High', description: 'Opus at 160 kbit/s. Hard to tell from uncompressed.', icon: Music },
  { value: 'standard', label: 'Standard', description: 'Opus at 96 kbit/s. Good for music and calls.', icon: Volume1 },
  { value: 'low', label: 'Low bandwidth', description: 'Opus at 48 kbit/s, for slow connections.', icon: Wifi },
  { value: 'uncompressed', label: 'Uncompressed', description: 'About 1.5 Mbit/s while something plays.', icon: AudioWaveform },
];
const VIDEO: readonly { value: VideoEncoder; label: string }[] = [
  { value: 'auto', label: 'Automatic' }, { value: 'vaapi', label: 'Hardware' }, { value: 'x264', label: 'Software' }, { value: 'off', label: 'Off' },
];
const CODEC: readonly { value: VideoCodec; label: string }[] = [
  { value: 'auto', label: 'Automatic' }, { value: 'h264', label: 'H.264' }, { value: 'hevc', label: 'HEVC' },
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
const own = streamPrefs;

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

/** The session's numbers right now, as tiles, and what slows it down. */
function Live() {
  const s = useSession();
  useEmitter(s);
  const n = s.net;
  const kbps = s.stats.kbps;
  // Each tile: label, value, a word beside it, and what that word means in full.
  const tiles: [string, string, string?, string?][] = [
    ['Frame rate', `${s.stats.fps} fps`, s.stats.video ? (s.stats.hevc ? 'HEVC' : 'H.264') : undefined, s.stats.video ? 'Sent as video' : undefined],
    ['Received', kbps < 1024 ? `${kbps.toFixed(0)} KiB/s` : `${(kbps / 1024).toFixed(1)} MiB/s`],
    // What WebDE plans with, not a speed test: it finds out more only when
    // there's more to send.
    ['Connection', n ? (n.bw_kbps >= 1000 ? `${(n.bw_kbps / 1000).toFixed(1)} Mbit/s` : `${n.bw_kbps} kbit/s`) : '…', n?.congested ? 'full' : 'estimate'],
    ['Latency', n ? `${n.rtt_ms.toFixed(0)} ms` : '…', n && uneven(s) ? 'uneven' : undefined, n ? `At best ${n.min_rtt_ms.toFixed(0)} ms` : undefined],
  ];
  return (
    <div className="set-now">
      <Stats className="set-live" look="plain" items={tiles.map(([label, value, note, full]) => ({ label, value: <>{value}{note && <span className="set-live-note" title={full}>{note}</span>}</> }))} />
      <SlowLine s={s} />
    </div>
  );
}

function QualityCards() {
  const eff = useStream();
  return <OptionCards value={eff.quality} options={QUALITY} columns={2} look="compact" label={useLabel()} onChange={(v) => own.update({ quality: v })} />;
}

function GamesQualitySelect() {
  const eff = useStream();
  return <Select value={eff.games_quality ?? 'same'} options={pairs(GAMES_QUALITY)} label={useLabel()} onChange={(v) => own.update({ games_quality: v })} />;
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

/** Which codec video is sent in. Browsers that can't decode HEVC, or
 * whose decoder kept failing, get H.264 whatever is chosen, and say so. */
function CodecTabs() {
  const eff = useStream();
  const s = useSession();
  useEmitter(s);
  const [hevc, setHevc] = useState<boolean | null>(null);
  useEffect(() => { canDecodeHevc().then(setHevc); }, []);
  const why = hevc === false ? 'This browser can’t decode HEVC' : s.hevcFailed ? 'This browser couldn’t decode HEVC after all' : null;
  return (
    <>
      <Tabs value={eff.codec} options={CODEC} label={useLabel()} onChange={(v) => own.update({ codec: v })} />
      {why && eff.codec !== 'h264' && <p className="k-weak set-note">{why}, so video comes as H.264.</p>}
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

function SharpUpscaling() {
  const eff = useStream();
  return <Toggle value={eff.sharp_upscaling ?? true} label={useLabel()} onChange={(v) => own.update({ sharp_upscaling: v })} />;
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
const SHARP_HINT = 'Gives full-screen games and videos crisper edges when they have fewer pixels than this screen (AMD FSR 1, on this device’s GPU). It doesn’t change the resolution a game runs at. Most Windows games arrive at full size, so it only helps them while Resolution is below 100 %.';
const RESIZE_HINT = 'Automatic is live on the server and on fast networks, otherwise when the pointer pauses. Live redraws while you drag, which lags on slow networks.';

export const streaming: SettingDef[] = [
  {
    id: 'stream.live', section: 'streaming', group: HERE, scope: 'none', layout: 'stacked', label: 'Right now',
    description: 'The session shown in this tab.', words: 'monitor fps latency ping bandwidth statistics slow stutter lag gpu cpu', Control: Live,
  },
  {
    id: 'stream.own.quality', section: 'streaming', group: HERE, scope: 'browser', layout: 'stacked', label: 'Quality',
    description: 'How much the picture is compressed while it moves. Once it’s still, it’s sharpened until it’s exact. The figures are for 2560 × 1440 at 60 fps.',
    words: 'image compression lossless lossy sharp blurry bitrate', choices: QUALITY.map((q) => q.label), Control: QualityCards,
  },
  {
    id: 'stream.own.games_quality', section: 'streaming', group: HERE, scope: 'browser', label: 'Games and full screen',
    description: 'Quality of games, videos and full-screen windows.', words: 'gaming video movie bitrate compression',
    choices: GAMES_QUALITY.map((q) => q.label), Control: GamesQualitySelect,
  },
  {
    id: 'stream.own.resolution', section: 'streaming', group: HERE, scope: 'browser', label: 'Resolution',
    description: 'The share of this screen’s pixels windows are sent at. Lower is lighter to send, and softer. To make a game run faster, lower the resolution in the game itself.',
    words: 'hidpi retina scale pixels dpi render resolution performance games', Control: Resolution,
  },
  {
    id: 'stream.own.sharp_upscaling', section: 'streaming', group: HERE, scope: 'browser', label: 'Sharp upscaling',
    description: SHARP_HINT, words: 'fsr fidelityfx upscale enlarge sharpen games video resolution blurry', Control: SharpUpscaling,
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
    description: 'Games and videos are sent as video. Hardware uses the GPU (VAAPI); only it makes HEVC.', words: 'h264 encoder hardware vaapi gpu x264 games',
    choices: VIDEO.map((x) => x.label), Control: segmented('video', VIDEO),
  },
  {
    id: 'stream.own.codec', section: 'streaming', group: HERE, scope: 'browser', layout: 'stacked', label: 'Video codec',
    description: 'HEVC needs less data than H.264, most of all on slow connections. Automatic uses it for games, videos and full screen, where the server’s GPU and this browser can.',
    words: 'hevc h265 h.265 h264 h.264 codec compression games slow', choices: CODEC.map((x) => x.label), Control: CodecTabs,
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
    ...serverSelect('stream.quality', pairs(QUALITY), 'auto', { lossless: 'best' }),
  },
  {
    id: 'stream.games_quality', section: 'streaming', group: DEFAULTS, advanced: true, label: 'Games and full screen', words: 'default quality video',
    ...serverSelect('stream.games_quality', pairs(GAMES_QUALITY), 'same'),
  },
  {
    id: 'stream.resolution', section: 'streaming', group: DEFAULTS, advanced: true, label: 'Resolution', words: 'default hidpi',
    scope: 'server', keys: ['stream.resolution'], Control: DefaultResolution,
  },
  {
    id: 'stream.sharp_upscaling', section: 'streaming', group: DEFAULTS, advanced: true, label: 'Sharp upscaling', words: 'default fsr games',
    ...serverToggle('stream.sharp_upscaling'),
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
    id: 'stream.codec', section: 'streaming', group: DEFAULTS, advanced: true, label: 'Video codec', words: 'default hevc h265 h264',
    ...serverSelect('stream.codec', pairs(CODEC), 'auto'),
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
