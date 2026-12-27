// Choices of how windows are streamed, named for people: Settings and the
// quick settings both offer them.

import { Gauge, Gem, Scale, Sparkles, Wifi } from 'lucide-react';
import { effectiveStreamPrefs, manager, type EncoderUsed, type GamesQuality, type Quality, type Session, type StreamSettings, type VideoCodec } from '@webde/client';
import type { LucideIcon } from '@webde/kit';

/** Picture quality, from automatic to the lightest. */
export const QUALITY: readonly { value: Quality; label: string; description: string; icon: LucideIcon }[] = [
  { value: 'auto', label: 'Automatic', description: 'Adjusts to your connection.', icon: Gauge },
  { value: 'best', label: 'Best', description: 'Up to 150 Mbit/s in games. Suits the kiosk and wired networks.', icon: Gem },
  { value: 'high', label: 'High', description: 'Up to 100 Mbit/s in games. Suits fast Wi-Fi.', icon: Sparkles },
  { value: 'balanced', label: 'Balanced', description: 'Up to 50 Mbit/s in games. Suits most networks.', icon: Scale },
  { value: 'low', label: 'Data saver', description: 'Up to 10 Mbit/s in games. Suits slow or metered connections.', icon: Wifi },
];

/** The quality of games, videos and full-screen windows. */
export const GAMES_QUALITY: readonly { value: GamesQuality; label: string }[] = [{ value: 'same', label: 'Same as Quality' }, ...QUALITY];

export const CODEC: readonly { value: VideoCodec; label: string }[] = [
  { value: 'auto', label: 'Automatic' }, { value: 'h264', label: 'H.264' }, { value: 'hevc', label: 'HEVC' },
];

/** The encoders as they're named in a sentence. */
export const ENCODER_USED: Record<EncoderUsed, string> = { vaapi: 'VAAPI', vulkan: 'Vulkan', x264: 'software' };

/** How the video arriving now is made: its codec, and what encodes it if the
 * session tells. Null while only pictures come. */
export function sentAs(s: Session): string | null {
  if (!s.stats.video) return null;
  const codec = s.stats.hevc ? 'HEVC' : 'H.264', encoder = s.net?.encoder;
  return encoder ? `${codec} (${ENCODER_USED[encoder]})` : codec;
}

/** Frame rate stops. */
export const FPS = [15, 24, 30, 45, 60, 90, 120, 144];
/** Bandwidth stops in kbit/s; 0 (no limit) last. */
export const KBPS = [1000, 2000, 5000, 10_000, 20_000, 50_000, 100_000, 0];
export const kbpsLabel = (v: number) => (v === 0 ? 'No limit' : v >= 1000 ? `${v / 1000} Mbit/s` : `${v} kbit/s`);

/** The stop closest to `v`. (0 is no limit where it's a stop: only 0 is
 * close to it.) */
export function nearest(stops: readonly number[], v: number): number {
  const exact = stops.indexOf(v);
  if (exact >= 0) return exact;
  return stops.reduce((best, s, i) => (s !== 0 && Math.abs(s - v) < Math.abs(stops[best] - v) ? i : best), 0);
}

export const DEFAULT_STREAM: StreamSettings = { quality: 'auto', games_quality: 'same', video: 'auto', codec: 'auto', max_fps: 60, max_kbps: 0, prefer: 'balanced', resize: 'auto', sharp_upscaling: true, sound: 'high' };

/** What this browser streams with: what the session in front says it uses,
 * then the server's defaults with this browser's choices on top. */
export const currentStream = (): StreamSettings => ({ ...DEFAULT_STREAM, ...manager.active?.net?.prefs, ...effectiveStreamPrefs() });
