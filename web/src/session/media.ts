// What the session's apps play, handed to the browser's Media Session: the
// browser machine's media controls (hardware media keys, the lock screen,
// a phone's notification shade) then work the session's players.
//
// Browsers only give those controls to a page that plays media through an
// <audio>/<video> element; app sound comes through Web Audio. So while an
// app plays, a silent looping <audio> plays too.

import { manager } from './manager';
import type { MediaPlayer, Session } from './Session';

/** KeyboardEvent.code of media keys → media actions. */
export const MEDIA_KEYS: Record<string, string> = {
  MediaPlayPause: 'play_pause',
  MediaPlay: 'play',
  MediaPause: 'pause',
  MediaStop: 'stop',
  MediaTrackNext: 'next',
  MediaTrackPrevious: 'previous',
};

let silence: HTMLAudioElement | null = null;

/** 10 s of silence (shorter media count as sound effects, not players). */
function silentAudio() {
  if (silence) return silence;
  const rate = 8000, n = rate * 10;
  const b = new DataView(new ArrayBuffer(44 + n));
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) b.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); b.setUint32(4, 36 + n, true); str(8, 'WAVE');
  str(12, 'fmt '); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true);
  b.setUint32(24, rate, true); b.setUint32(28, rate, true); b.setUint16(32, 1, true); b.setUint16(34, 8, true);
  str(36, 'data'); b.setUint32(40, n, true);
  for (let i = 0; i < n; i++) b.setUint8(44 + i, 128); // 8-bit PCM: 128 is zero
  silence = new Audio(URL.createObjectURL(new Blob([b], { type: 'audio/wav' })));
  silence.loop = true;
  return silence;
}

/** Where a player is now, in seconds (it moves on while playing). */
export function playerPosition(s: Session, p: MediaPlayer) {
  if (p.position === null) return null;
  const t = p.status === 'Playing' ? (performance.now() - s.mediaAt) / 1000 * (p.rate || 1) : 0;
  return p.length ? Math.min(p.length, p.position + t) : p.position + t;
}

let handlersFor: Session | null = null;

/** Bring the browser's Media Session in step with the active session. */
export function syncMediaSession() {
  const ms = navigator.mediaSession;
  if (!ms) return;
  const s = manager.active;
  const p = s?.media[0];
  if (!s || !p) {
    ms.metadata = null;
    ms.playbackState = 'none';
    silence?.pause();
    return;
  }
  ms.metadata = new MediaMetadata({
    title: p.title || p.app,
    artist: p.artist,
    album: p.album || p.app,
    artwork: p.art ? [{ src: p.art }] : [],
  });
  ms.playbackState = p.status === 'Playing' ? 'playing' : 'paused';
  if (p.status === 'Playing') silentAudio().play().catch(() => { /* no gesture yet: next time */ });
  else silence?.pause();
  try {
    if (p.length && p.position !== null && p.can_seek) ms.setPositionState({ duration: p.length, position: Math.min(p.length, p.position), playbackRate: p.rate || 1 });
    else ms.setPositionState();
  } catch { /* old browsers */ }
  if (handlersFor === s) return;
  handlersFor = s;
  // Each acts on whichever player is first then.
  const act = (a: string) => () => manager.active?.mediaAction(a);
  const set = (k: MediaSessionAction, h: MediaSessionActionHandler | null) => { try { ms.setActionHandler(k, h); } catch { /* unsupported */ } };
  set('play', act('play'));
  set('pause', act('pause'));
  set('stop', act('stop'));
  set('nexttrack', act('next'));
  set('previoustrack', act('previous'));
  set('seekto', (d) => { if (d.seekTime !== undefined) manager.active?.mediaAction('seek', undefined, d.seekTime); });
}

/** Follow the session in front. */
export function installMediaSession() {
  manager.subscribe(() => { if (handlersFor !== manager.active) syncMediaSession(); });
}
