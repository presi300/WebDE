// What's slowing the session down, in words (the session works it out, see
// src/session/slow.rs): as a notice while it lasts, and as the last one for
// Settings.

import { useEffect, useState } from 'react';
import { api, type Session, type Slow, type SlowCause } from '@webde/client';
import { Notice } from '@webde/kit';

/** It still counts as happening this long after (s): shown for a moment,
 * nobody could read it. */
const NOW = 8;

/** The cause: in short, in a sentence (now, then), and what helps. */
const WORDS: Record<SlowCause, { short: string; now: string; then: string; help: string }> = {
  gpu: { short: 'GPU', now: 'The GPU is at its limit', then: 'the GPU was at its limit', help: 'Lower the graphics settings of the game, or the streaming resolution.' },
  cpu: { short: 'CPU', now: 'The CPU is at its limit', then: 'the CPU was at its limit', help: 'Open the system monitor to see which apps use it.' },
  encoder: { short: 'Video encoding', now: 'Video encoding can’t keep up', then: 'video encoding couldn’t keep up', help: 'Lower the resolution or the frame rate under Streaming.' },
  network: { short: 'Connection', now: 'The connection is slow', then: 'the connection was slow', help: 'Lower the streaming quality to use less bandwidth.' },
  browser: { short: 'This browser', now: 'This browser can’t keep up', then: 'this browser couldn’t keep up', help: 'Frames arrive faster than this browser can show them. Lower the resolution or the frame rate under Streaming.' },
  screen: { short: 'This browser', now: 'This browser is skipping frames', then: 'this browser skipped frames', help: 'Frames arrive on time, but some of them don’t reach the screen.' },
  app: { short: 'The app', now: 'The app is drawing slowly', then: 'the app was drawing slowly', help: 'The GPU and the CPU have capacity left, so the app itself is the limit.' },
  webde: { short: 'WebDE', now: 'WebDE was delayed', then: 'WebDE was delayed', help: 'For details, see the WebDE log under About.' },
};
/** A link that isn't full but answers late by itself, as mobile data does. */
const LATE = { short: 'Connection', now: 'The connection is unstable', then: 'the connection was unstable', help: 'Its response time varies a lot, as is common with mobile data. Lowering the quality won’t help much.' };

/** A link answers unevenly if it's usually this much later than its best
 * (ms): Wi-Fi is a few ms, mobile data a hundred or more. */
export const UNEVEN_MS = 50;

export const uneven = (s: Session | null) => (s?.net?.spread_ms ?? 0) >= UNEVEN_MS;

/** The words for what slowed it down. */
function words(s: Session | null, w: Slow) {
  return w.cause === 'network' && !s?.net?.congested && uneven(s) ? LATE : WORDS[w.cause];
}

/** Not sure: the server can't tell how busy its GPU is. */
const APP_UNSURE = 'The GPU could also be at its limit, but the server can’t measure how busy it is.';

const sentence = (w: Slow, text: string) => (w.sure ? text : `${text} (probably)`);

/** The slowdown going on, if any. */
export function slowNow(s: Session | null): Slow | null {
  const w = s?.status === 'open' ? s.net?.slow : null;
  return w && w.ago <= NOW && WORDS[w.cause] ? w : null;
}

export const slowTitle = (w: Slow, s: Session | null = null) => sentence(w, words(s, w).now);
export const slowShort = (w: Slow, s: Session | null = null) => `${words(s, w).short}${w.sure ? '' : ' (probably)'}`;

/** A Tailscale relay as people can read it: a region's code (`fra`), or
 * one of the tailnet's own devices. */
export const relayName = (relay: string) => (relay === 'peer relay' ? 'another device in the tailnet' : `a Tailscale server (${relay})`);

/** How often this browser's path over Tailscale is asked again (ms): it
 * can change while connected (a direct path found, or lost). */
const RELAY_CHECK_MS = 30_000;
let relay: { at: number; via: string | null } = { at: 0, via: null };

/** The Tailscale relay this browser goes through, if any: asked while
 * the connection is what's slow. */
function useRelay(asked: boolean): string | null {
  const [via, setVia] = useState(relay.via);
  useEffect(() => {
    if (!asked || Date.now() - relay.at < RELAY_CHECK_MS) return;
    relay.at = Date.now();
    api.me().then((me) => { relay = { at: Date.now(), via: me.device.tailnet?.relay ?? null }; setVia(relay.via); }, () => {});
  }, [asked]);
  return asked ? via : null;
}

/** The slowdown going on, with what helps. Nothing while all is well. */
export function SlowNotice({ s }: { s: Session | null }) {
  const w = slowNow(s);
  const via = useRelay(w?.cause === 'network');
  if (!w) return null;
  return (
    <Notice tone="warning" title={slowTitle(w, s)}>
      {w.cause === 'app' && !w.sure ? APP_UNSURE : words(s, w).help}
      {via && ` The connection is relayed through ${relayName(via)}, which is slower, because Tailscale found no direct path.`}
    </Notice>
  );
}

/** The same, or else the last one, or that there was none. */
export function SlowLine({ s }: { s: Session }) {
  const w = s.net?.slow;
  if (w === undefined || s.status !== 'open') return null;
  if (slowNow(s)) return <SlowNotice s={s} />;
  if (!w || !WORDS[w.cause]) return <div className="k-weak slow-line">No recent slowdowns.</div>;
  const ago = w.ago < 60 ? `${w.ago} seconds` : w.ago < 120 ? 'a minute' : `${Math.floor(w.ago / 60)} minutes`;
  return <div className="k-weak slow-line">Last slowdown {ago} ago: {sentence(w, words(s, w).then)}.</div>;
}
