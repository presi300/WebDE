// Media controls: what the session's apps play (MPRIS players).

import { useEffect, useState } from 'react';
import type { MediaPlayer, Session } from '../session/Session';
import { playerPosition } from '../session/media';
import { useEmitter } from '../store';
import { AppIcon, Popover, usePopover } from './ui';

const ICON = {
  prev: <svg viewBox="0 0 16 16" width="14" height="14"><path d="M3 3h2v10H3zM14 3v10L6 8z" /></svg>,
  next: <svg viewBox="0 0 16 16" width="14" height="14"><path d="M11 3h2v10h-2zM2 3v10l8-5z" /></svg>,
  play: <svg viewBox="0 0 16 16" width="14" height="14"><path d="M4 2.5v11l9.5-5.5z" /></svg>,
  pause: <svg viewBox="0 0 16 16" width="14" height="14"><path d="M3.5 2.5h3v11h-3zM9.5 2.5h3v11h-3z" /></svg>,
};

/** Play/pause and skip buttons for a player. */
export function MediaButtons({ s, p, big }: { s: Session; p: MediaPlayer; big?: boolean }) {
  const playing = p.status === 'Playing';
  const keep = (e: React.PointerEvent) => e.preventDefault(); // focus stays with the app
  return (
    <span className={`media-buttons${big ? ' big' : ''}`}>
      <button title="Previous" disabled={!p.can_prev} onPointerDown={keep} onClick={() => s.mediaAction('previous', p)}>{ICON.prev}</button>
      <button className="media-play" title={playing ? 'Pause' : 'Play'} disabled={playing ? !p.can_pause : !p.can_play}
        onPointerDown={keep} onClick={() => s.mediaAction('play_pause', p)}>{playing ? ICON.pause : ICON.play}</button>
      <button title="Next" disabled={!p.can_next} onPointerDown={keep} onClick={() => s.mediaAction('next', p)}>{ICON.next}</button>
    </span>
  );
}

const time = (t: number) => {
  const m = Math.floor(t / 60), sec = Math.floor(t % 60);
  return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
};

/** A player: cover, what's playing, progress, buttons. */
export function MediaCard({ s, p }: { s: Session; p: MediaPlayer }) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (p.status !== 'Playing' || !p.length) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [p.status, p.length]);
  const pos = playerPosition(s, p);
  return (
    <div className="media-card">
      <div className="media-art">{p.art ? <img src={p.art} alt="" draggable={false} /> : <AppIcon name={p.desktop || p.app.toLowerCase()} label={p.app} size={36} />}</div>
      <div className="media-info">
        <div className="media-title" title={p.title}>{p.title || p.app}</div>
        <div className="media-artist muted">{[p.artist, p.app].filter(Boolean).join(' · ')}</div>
        {p.length && pos !== null ? (
          <div className="media-progress">
            <span>{time(pos)}</span>
            <input type="range" min={0} max={p.length} step={1} value={pos} disabled={!p.can_seek}
              onChange={(e) => s.mediaAction('seek', p, Number(e.target.value))} />
            <span>{time(p.length)}</span>
          </div>
        ) : null}
        <MediaButtons s={s} p={p} big />
      </div>
    </div>
  );
}

/** Bar widget: the first player's title and buttons; more in a popover. */
export function MediaWidget({ s, vertical }: { s: Session | null; vertical: boolean }) {
  useEmitter(s);
  const [anchor, toggle, close] = usePopover();
  const p = s?.media[0];
  if (!s || !p) return null;
  return (
    <div className={`media-widget${p.status === 'Playing' ? ' playing' : ''}`}>
      <button className="bar-btn media-now" data-popover-anchor title={[p.title, p.artist, p.app].filter(Boolean).join(' — ')} onClick={toggle}>
        {p.art ? <img className="media-thumb" src={p.art} alt="" draggable={false} /> : <span className="media-note">♪</span>}
        {!vertical && <span className="media-label">{p.title || p.app}</span>}
      </button>
      {!vertical && <MediaButtons s={s} p={p} />}
      {anchor && <Popover anchor={anchor} onClose={close} className="media-popover">
        {s.media.map((x) => <MediaCard key={x.id} s={s} p={x} />)}
      </Popover>}
    </div>
  );
}
