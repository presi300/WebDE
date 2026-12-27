// Settings → Streaming: how windows and sound are sent to this browser
// (live numbers, quality, resolution, video, motion, resizing, frame rate,
// bandwidth, sound quality), and the defaults other browsers start with.

import { useEffect, useState } from 'react';
import { AudioWaveform, Music, Volume1, Wifi } from 'lucide-react';
import {
  canDecodeHevc, canDecodeOpus, clampResolution, getPath, ownResolution, streamPrefs,
  type Prefer, type Resize, type Sound, type StreamSettings, type VideoEncoder,
} from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, OptionCards, Slider, Stats, Tabs, TextField, type LucideIcon } from '@webde/kit';
import { bits } from '../monitor/data';
import { SlowLine, uneven } from '../Slowdown';
import { serverNumber, serverSelect, serverToggle, useLabel, type Options } from './controls';
import type { SettingDef } from './model';
import { useLoaded, useServer, useSession } from './state';
import { CODEC, DEFAULT_STREAM, ENCODER_USED, FPS, GAMES_QUALITY, KBPS, kbpsLabel, nearest, QUALITY, sentAs } from './streamChoices';
import { GAME_SETTINGS, ResetGames, ResetGameSetting, type GameSetting } from '../games/rows';

export const SOUND: readonly { value: Sound; label: string; description: string; icon: LucideIcon }[] = [
  { value: 'high', label: 'High', description: '160 kbit/s. Sounds nearly identical to uncompressed.', icon: Music },
  { value: 'standard', label: 'Standard', description: '96 kbit/s. Good for music and calls.', icon: Volume1 },
  { value: 'low', label: 'Low bandwidth', description: '48 kbit/s. Suits slow connections.', icon: Wifi },
  { value: 'uncompressed', label: 'Uncompressed', description: 'About 1,500 kbit/s while sound is playing.', icon: AudioWaveform },
];
const VIDEO: readonly { value: VideoEncoder; label: string }[] = [
  { value: 'auto', label: 'Automatic' }, { value: 'vaapi', label: 'VAAPI' }, { value: 'vulkan', label: 'Vulkan' }, { value: 'x264', label: 'Software' }, { value: 'off', label: 'Off' },
];
const PREFER: readonly { value: Prefer; label: string }[] = [
  { value: 'smoothness', label: 'Smoothness' }, { value: 'balanced', label: 'Balanced' }, { value: 'sharpness', label: 'Sharpness' },
];
const RESIZE: readonly { value: Resize; label: string }[] = [
  { value: 'auto', label: 'Automatic' }, { value: 'live', label: 'Live' }, { value: 'pause', label: 'When paused' }, { value: 'release', label: 'On release' },
];
const pairs = <T extends string>(o: readonly { value: T; label: string }[]): Options<T> => o.map((x) => [x.value, x.label] as const);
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
    ['Frame rate', `${s.stats.fps} fps`],
    ['Sent as', sentAs(s) ?? 'Pictures'],
    ['Received', bits(kbps * 1024)],
    // What WebDE plans with, not a speed test: it finds out more only when
    // there's more to send.
    ['Connection (estimated)', n ? (n.bw_kbps >= 1000 ? `${(n.bw_kbps / 1000).toFixed(1)} Mbit/s` : `${n.bw_kbps} kbit/s`) : '…', n?.congested ? 'full' : undefined, 'All of the connection is in use'],
    ['Latency', n ? `${n.rtt_ms.toFixed(0)} ms` : '…', n && uneven(s) ? 'uneven' : undefined, n ? `Lowest recently: ${n.min_rtt_ms.toFixed(0)} ms` : undefined],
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

/** How sound is sent. Browsers that can't decode Opus get it
 * uncompressed whatever is chosen, and say so. */
function SoundCards() {
  const eff = useStream();
  const [opus, setOpus] = useState<boolean | null>(null);
  useEffect(() => { canDecodeOpus().then(setOpus); }, []);
  return (
    <>
      <OptionCards value={eff.sound} options={SOUND} columns={2} look="compact" label={useLabel()} onChange={(v) => own.update({ sound: v })} />
      {opus === false && <p className="k-weak set-note">This browser can’t decode Opus, so sound is sent uncompressed.</p>}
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
  const why = hevc === false ? 'This browser can’t decode HEVC' : s.hevcFailed ? 'This browser failed to decode HEVC' : null;
  return (
    <>
      <Tabs value={eff.codec} options={CODEC} label={useLabel()} onChange={(v) => own.update({ codec: v })} />
      {why && eff.codec !== 'h264' && <p className="k-weak set-note">{why}, so video is sent as H.264.</p>}
    </>
  );
}

/** What encodes video, and what really does at the moment: the one chosen
 * may not work on this server. */
function EncoderTabs() {
  const eff = useStream();
  const used = useSession().net?.encoder;
  return (
    <>
      <Tabs value={eff.video} options={VIDEO} label={useLabel()} onChange={(v) => own.update({ video: v })} />
      {used !== undefined && eff.video !== 'off' && (
        <p className="k-weak set-note">
          {used ? <>In use now: <b>{ENCODER_USED[used]}</b>.</> : 'No video is being sent. The encoder in use appears here while a game or video plays.'}
        </p>
      )}
    </>
  );
}

function segmented<K extends 'prefer' | 'resize'>(key: K, options: readonly { value: NonNullable<StreamSettings[K]> & string; label: string }[]) {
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
  return <Button disabled={!own.prefs && !ownResolution()} onClick={() => own.reset()}>Use server defaults</Button>;
}

// ------------------------------------------------------------ defaults

/** The default resolution for other browsers, 25 % to 100 %. */
function DefaultResolution() {
  const s = useServer();
  const raw = getPath(s.draft, 'stream.resolution');
  const v = typeof raw === 'number' ? raw : raw === 'standard' ? 0.5 : 1;
  return <Slider value={Math.round(v * 100)} min={25} max={100} step={5} label={useLabel()} format={(x) => `${x} %`} onChange={(x) => s.set('stream.resolution', x / 100)} />;
}

const GAMES = 'Games, videos and full screen';
const DEFAULTS = 'Defaults';

const PREFER_HINT = 'When to switch from sharp pictures to video. Smoothness switches as soon as something moves. Balanced switches while things move and sharpens soon after. Sharpness only switches for long motion.';
const RESIZE_HINT = 'When an app redraws as you resize its window. Live redraws while you drag, which can lag on slow networks. Automatic uses Live on fast networks, and otherwise waits until the pointer pauses.';

/** One of the games' settings here, with its way back. */
const gameSetting = (g: GameSetting): SettingDef => ({
  id: g.key === 'quality' ? 'stream.own.games_quality' : g.key === 'sharp_upscaling' ? 'stream.own.sharp_upscaling' : `stream.games.${g.key}`,
  section: 'streaming', group: GAMES, scope: 'browser', label: g.label, description: g.description, words: `games gaming full screen ${g.words}`, choices: g.choices,
  Control: () => <span className="set-game"><ResetGameSetting of={g} /><g.Control /></span>,
});

export const streaming: SettingDef[] = [
  {
    id: 'stream.live', section: 'streaming', group: 'Performance', scope: 'none', layout: 'stacked', label: 'Performance',
    description: 'Live statistics for the session in this tab.', words: 'monitor fps latency ping bandwidth statistics slow stutter lag gpu cpu', Control: Live,
  },
  {
    id: 'stream.own.quality', section: 'streaming', group: 'Picture', scope: 'browser', layout: 'stacked', label: 'Quality',
    description: 'How much moving pictures are compressed. Still pictures are always sharpened until they’re exact. Bandwidth figures are for 2560 × 1440 at 60 fps.',
    words: 'image compression lossless lossy sharp blurry bitrate', choices: QUALITY.map((q) => q.label), Control: QualityCards,
  },
  {
    id: 'stream.own.resolution', section: 'streaming', group: 'Picture', scope: 'browser', label: 'Resolution',
    description: 'A lower resolution uses less bandwidth but looks softer. To make a game run faster, lower the resolution in the game itself.',
    words: 'hidpi retina scale pixels dpi render resolution performance games', Control: Resolution,
  },
  {
    id: 'stream.own.max_fps', section: 'streaming', group: 'Picture', scope: 'browser', label: 'Maximum frame rate', description: 'The limit for each window.',
    words: 'fps frames per second refresh hz', Control: Fps,
  },
  {
    id: 'stream.own.max_kbps', section: 'streaming', group: 'Picture', scope: 'browser', layout: 'stacked', label: 'Bandwidth limit',
    words: 'bitrate data limit network speed kbps mbit', Control: Bandwidth,
  },
  {
    id: 'stream.own.video', section: 'streaming', group: 'Picture', advanced: true, scope: 'browser', layout: 'stacked', label: 'Video encoder',
    description: 'What compresses games and videos on the server. VAAPI and Vulkan use the GPU, which HEVC requires.', words: 'h264 encoder hardware vaapi vulkan gpu cpu x264 nvidia amd intel games',
    choices: VIDEO.map((x) => x.label), Control: EncoderTabs,
  },
  {
    id: 'stream.own.codec', section: 'streaming', group: 'Picture', advanced: true, scope: 'browser', layout: 'stacked', label: 'Video codec',
    description: 'HEVC uses less bandwidth than H.264. Automatic uses HEVC for games, videos and full-screen windows if the server’s GPU and this browser support it.',
    words: 'hevc h265 h.265 h264 h.264 codec compression games slow', choices: CODEC.map((x) => x.label), Control: CodecTabs,
  },
  {
    id: 'stream.own.prefer', section: 'streaming', group: 'Picture', advanced: true, scope: 'browser', layout: 'stacked', label: 'Motion', description: PREFER_HINT,
    words: 'scrolling animation motion smooth sharp', choices: PREFER.map((x) => x.label), Control: segmented('prefer', PREFER),
  },
  {
    id: 'stream.own.resize', section: 'streaming', group: 'Picture', advanced: true, scope: 'browser', layout: 'stacked', label: 'Window resizing', description: RESIZE_HINT,
    words: 'resize drag live', choices: RESIZE.map((x) => x.label), Control: segmented('resize', RESIZE),
  },
  {
    id: 'stream.own.sound', section: 'streaming', group: 'Sound', scope: 'browser', layout: 'stacked', label: 'Sound quality',
    description: 'How much the session’s sound and your microphone are compressed. Lower quality uses less bandwidth.',
    words: 'audio sound microphone opus compression bitrate music uncompressed pcm', choices: SOUND.map((x) => x.label), Control: SoundCards,
  },
  {
    id: 'stream.own.reset', section: 'streaming', group: DEFAULTS, scope: 'browser', label: 'Reset this browser’s settings',
    description: 'Replaces the streaming settings of this browser with the server’s defaults.', words: 'reset defaults', Control: UseDefaults,
  },
  ...GAME_SETTINGS.map(gameSetting),
  {
    id: 'stream.games.reset', section: 'streaming', group: GAMES, scope: 'browser', label: 'Reset game settings',
    description: 'Uses the same settings for games as for everything else.', words: 'reset defaults games', Control: ResetGames,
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
    id: 'stream.max_kbps', section: 'streaming', group: DEFAULTS, advanced: true, label: 'Bandwidth limit', description: 'Set to 0 for no limit.',
    words: 'default bitrate', ...serverNumber('stream.max_kbps', 0, 10_000_000, 0, 'kbit/s'),
  },
  {
    id: 'stream.video', section: 'streaming', group: DEFAULTS, advanced: true, label: 'Video encoder', words: 'default h264 hardware vaapi vulkan x264',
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
