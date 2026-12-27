// What can be set for games, videos and full-screen windows alone, each as
// for everything else until it's changed: Settings → Streaming and the panel
// over a game (GamePanel.tsx) show the same rows.

import { useEffect, useState, type ComponentType } from 'react';
import { clampResolution, manager, streamPrefs, type GamesStream, type StreamSettings } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, Select, Slider, Tabs, Toggle } from '@webde/kit';
import { CODEC, currentStream, FPS, GAMES_QUALITY, KBPS, kbpsLabel, nearest, QUALITY } from '../settings/streamChoices';

export interface GameSetting {
  key: 'quality' | 'sharp_upscaling' | keyof GamesStream;
  label: string;
  description?: string;
  /** More words Settings finds it by. */
  words: string;
  choices?: readonly string[];
  /** Too wide for beside its label. */
  wide?: boolean;
  Control: ComponentType;
}

/** What this browser streams everything else with, watched. */
function useStream(): StreamSettings {
  useEmitter(streamPrefs);
  useEmitter(manager.active);
  return currentStream();
}

function useGames(): GamesStream {
  useEmitter(streamPrefs);
  return streamPrefs.prefs?.games ?? {};
}

const set = (p: Partial<GamesStream>) => streamPrefs.updateGames(p);

function Quality() {
  const all = useStream();
  const same = QUALITY.find((q) => q.value === all.quality)?.label;
  const options = GAMES_QUALITY.map((q) => [q.value, q.value === 'same' ? `Same (${same})` : q.label] as const);
  return <Select value={all.games_quality ?? 'same'} options={options} label="Quality of games" onChange={(v) => streamPrefs.update({ games_quality: v })} />;
}

/** A slider over a list of values, applied when let go. */
function Stops({ stops, value, label, format, onChange }: { stops: readonly number[]; value: number; label: string; format: (v: number) => string; onChange: (v: number) => void }) {
  const at = nearest(stops, value);
  const [i, setI] = useState(at);
  useEffect(() => setI(at), [at]);
  return <Slider value={i} min={0} max={stops.length - 1} label={label} format={(v) => format(stops[v])} onChange={setI} onCommit={(v) => onChange(stops[v])} />;
}

function FrameRate() {
  const all = useStream(), games = useGames();
  return <Stops stops={FPS} value={games.max_fps ?? all.max_fps} label="Frame rate of games" format={(v) => `${v} fps`} onChange={(max_fps) => set({ max_fps })} />;
}

function Bandwidth() {
  const all = useStream(), games = useGames();
  return <Stops stops={KBPS} value={games.max_kbps ?? all.max_kbps} label="Bandwidth limit of games" format={kbpsLabel} onChange={(max_kbps) => set({ max_kbps })} />;
}

function Resolution() {
  const now = Math.round((useGames().resolution ?? 1) * 100);
  const [pct, setPct] = useState(now);
  useEffect(() => setPct(now), [now]);
  return (
    <Slider value={pct} min={25} max={100} step={5} label="Resolution of games" format={(v) => `${v} %`} onChange={setPct}
      onCommit={(v) => set({ resolution: v === 100 ? undefined : clampResolution(v / 100) })} />
  );
}

function SharpUpscaling() {
  return <Toggle value={useStream().sharp_upscaling ?? true} label="Sharp upscaling" onChange={(v) => streamPrefs.update({ sharp_upscaling: v })} />;
}

function Codec() {
  const all = useStream(), games = useGames();
  return <Tabs value={games.codec ?? all.codec} options={CODEC} label="Video codec of games" onChange={(codec) => set({ codec })} />;
}

export const GAME_SETTINGS: readonly GameSetting[] = [
  { key: 'quality', label: 'Quality', words: 'gaming video movie bitrate compression', choices: GAMES_QUALITY.map((q) => q.label), Control: Quality },
  { key: 'max_fps', label: 'Frame rate', words: 'fps frames per second refresh hz', Control: FrameRate },
  {
    key: 'resolution', label: 'Resolution', description: 'The resolution that’s sent to this browser. The game’s own resolution doesn’t change.',
    words: 'pixels scale blurry performance', wide: true, Control: Resolution,
  },
  {
    key: 'sharp_upscaling', label: 'Sharp upscaling', description: 'Sharpens games that run below the resolution of this screen. Uses AMD FSR 1 on this device’s GPU.',
    words: 'fsr fidelityfx upscale enlarge sharpen resolution blurry', Control: SharpUpscaling,
  },
  { key: 'codec', label: 'Video codec', words: 'hevc h265 h264 codec', choices: CODEC.map((c) => c.label), wide: true, Control: Codec },
  { key: 'max_kbps', label: 'Bandwidth limit', words: 'bitrate data limit network speed mbit', Control: Bandwidth },
];

/** Whether games differ from everything else in it. (Sharp upscaling is only
 * about games: there's no "everything else".) */
function changed(key: GameSetting['key']): boolean {
  if (key === 'sharp_upscaling') return false;
  if (key === 'quality') return (currentStream().games_quality ?? 'same') !== 'same';
  return streamPrefs.prefs?.games?.[key] !== undefined;
}

/** Beside a setting that differs: as everything else again. */
export function ResetGameSetting({ of: { key, label } }: { of: GameSetting }) {
  useEmitter(streamPrefs);
  if (!changed(key)) return null;
  return (
    <Button size="sm" variant="plain" title="Use the same setting as everything else" aria-label={`Reset ${label}`}
      onClick={() => (key === 'quality' ? streamPrefs.update({ games_quality: 'same' }) : set({ [key]: undefined }))}>Reset</Button>
  );
}

export function ResetGames() {
  useEmitter(streamPrefs);
  return <Button title="Use the same settings as everything else" disabled={!GAME_SETTINGS.some((x) => changed(x.key))} onClick={() => { streamPrefs.resetGames(); if (changed('quality')) streamPrefs.update({ games_quality: 'same' }); }}>Reset all</Button>;
}
