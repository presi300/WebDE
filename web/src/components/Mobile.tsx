// The shell of a mobile session: a status bar on top (tap it for quick
// settings), a navigation bar below (Back, Home, app switcher, keyboard),
// a home screen with the apps, and the switcher's window cards. Apps fill
// the screen between the bars.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { App } from '../api';
import type { Session, Win } from '../session/Session';
import { audioPref } from '../session/audio';
import { Mixer, SpeakerIcon } from './Sound';
import { shell, timeFormat, useShell } from '../shell/config';
import { Emitter, toasts, useEmitter } from '../store';
import { Elsewhere, KeyboardButton, RunningApps, SessionList, TrayWidget, addToDesktop, launcherOf, loadApps, pin, useNow } from './Bar';
import { AppIcon, openMenu, type MenuItem } from './ui';
import { openMonitor, openSettings } from './WebApps';
import { MediaCard } from './Media';
import { logOut } from '../shell/local';
import { manager } from '../session/manager';
import { launch as launchApp } from '../session/apps';

/** The quick settings sheet (pulled down from the status bar). */
const sheet = new (class extends Emitter {
  open = false;
  set(on: boolean) { if (this.open !== on) { this.open = on; this.changed(); } }
})();

const fmtTime = (d: Date) => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', ...timeFormat(shell.get().theme) });

// ------------------------------------------------------------ status bar

export function StatusBar({ s }: { s: Session }) {
  useEmitter(sheet);
  const now = useNow(10_000);
  const focused = s.focusedId !== null && !s.overlay ? s.wins.get(s.focusedId) : undefined;
  const up = s.status === 'open';
  // Pull down (or tap) for quick settings.
  const start = useRef<number | null>(null);
  return (
    <div className="m-status panel"
      onPointerDown={(e) => {
        if ((e.target as Element).closest('button')) return;
        start.current = e.clientY;
      }}
      onPointerUp={(e) => {
        if (start.current === null) return;
        const dy = e.clientY - start.current;
        start.current = null;
        if (dy > 20 || Math.abs(dy) < 8) sheet.set(!sheet.open || dy > 20);
      }}>
      <span className="m-clock">{fmtTime(now)}</span>
      <span className="m-title">{focused ? focused.title : ''}</span>
      <TrayWidget s={s} vertical={false} />
      {s.audioAvailable && <span className={`m-ind${audioPref.on ? '' : ' off'}`}>{audioPref.on ? '🔊' : '🔇'}</span>}
      {s.mic.on && <span className="m-ind live">🎤</span>}
      <span className={`conn ${up ? 'up' : 'down'}`} title={up ? 'connected' : s.status} />
    </div>
  );
}

// ------------------------------------------------------------ navigation bar

export function NavBar({ s }: { s: Session }) {
  const home = s.overlay === 'home' || (!s.overlay && !s.appWindows.length);
  return (
    <nav className="m-nav panel">
      <button className="m-nav-btn" title="Back" onPointerDown={(e) => e.preventDefault()} onClick={() => { sheet.set(false); s.back(); }}>
        <svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7" /></svg>
      </button>
      <button className={`m-nav-btn${home ? ' on' : ''}`} title="Home"
        onClick={() => { sheet.set(false); s.setOverlay(s.overlay === 'home' && s.appWindows.length ? null : 'home'); }}>
        <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="6.5" /></svg>
      </button>
      <button className={`m-nav-btn${s.overlay === 'switcher' ? ' on' : ''}`} title="Open apps"
        onClick={() => { sheet.set(false); s.setOverlay(s.overlay === 'switcher' ? null : 'switcher'); }}>
        <svg viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2" /></svg>
        {s.appWindows.length > 0 && <span className="m-count">{s.appWindows.length}</span>}
      </button>
      <KeyboardButton s={s} className="m-nav-btn" />
    </nav>
  );
}

/** While an app is fullscreen the bars are gone; a handle at the bottom
 * brings the navigation bar back for a few seconds. */
export function FullscreenHandle({ s }: { s: Session }) {
  const [peek, setPeek] = useState(false);
  useEffect(() => {
    if (!peek) return;
    const t = setTimeout(() => setPeek(false), 4000);
    return () => clearTimeout(t);
  }, [peek]);
  return peek
    ? <div className="m-peek" onClick={() => setPeek(false)}><NavBar s={s} /></div>
    : <div className="m-handle" onPointerDown={() => setPeek(true)} />;
}

// ------------------------------------------------------------ home screen

export function HomeScreen({ s }: { s: Session }) {
  const now = useNow(10_000);
  const pinned = useShell().pinned;
  const [apps, setApps] = useState<App[] | null>(null);
  const [q, setQ] = useState('');
  useEffect(() => { loadApps().then(setApps); }, []);
  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!apps) return [];
    return t ? apps.filter((a) => (a.name + ' ' + a.exec + ' ' + a.comment).toLowerCase().includes(t)) : apps;
  }, [apps, q]);
  const launch = (name: string, cmd: string, icon?: string) => {
    launchApp(s, cmd, name, icon).then((started) => { if (started) toasts.show(`Starting ${name}…`, 2500); });
    setQ('');
    // The app's window hides the home screen when it appears.
  };
  const appMenu = (a: App): MenuItem[] => [
    { label: 'Open', icon: '▶', action: () => launch(a.name, launcherOf(a).cmd, a.icon || a.id) },
    { label: 'Add to favourites', icon: '★', action: () => pin(launcherOf(a)) },
    { label: 'Add to the desktop (desktop sessions)', icon: '🖥', action: () => addToDesktop(launcherOf(a)) },
  ];
  return (
    <div className="m-home">
      <div className="m-home-head">
        <div className="m-home-time">{fmtTime(now)}</div>
        <div className="m-home-date">{now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}</div>
        <form onSubmit={(e) => { e.preventDefault(); const a = list[0]; if (a) launch(a.name, launcherOf(a).cmd, a.icon || a.id); else if (q.trim()) launch(q.trim(), q.trim()); }}>
          <input className="search m-search" placeholder="Search apps or run a command" value={q} spellCheck={false}
            autoComplete="off" autoCapitalize="off" enterKeyHint="go" onChange={(e) => setQ(e.target.value)} />
        </form>
      </div>
      <div className="m-grid-scroll">
        {!q && pinned.length > 0 && <>
          <div className="m-section">Favourites</div>
          <div className="m-grid">
            {pinned.map((p) => (
              <button key={p.id} className="m-app" onClick={() => launch(p.name, p.cmd, p.icon)}>
                <AppIcon name={p.icon} label={p.name} size={48} /><span>{p.name}</span><Elsewhere cmd={p.cmd} icon={p.icon} dot />
              </button>
            ))}
          </div>
          <div className="m-section">All apps</div>
        </>}
        <div className="m-grid">
          {!apps && <div className="muted pad">Loading apps…</div>}
          {apps && !list.length && q.trim() && (
            <button className="m-app" onClick={() => launch(q.trim(), q.trim())}>
              <span className="icon-fallback" style={{ width: 48, height: 48 }}>❯</span><span>Run “{q.trim()}”</span>
            </button>
          )}
          {list.map((a) => (
            <button key={a.id} className="m-app" title={a.comment} onClick={() => launch(a.name, launcherOf(a).cmd, a.icon || a.id)}
              onContextMenu={(e) => openMenu(e, appMenu(a))}>
              <AppIcon name={a.icon || a.id} label={a.name} size={48} /><span>{a.name}</span><Elsewhere cmd={launcherOf(a).cmd} icon={a.icon || a.id} dot />
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------ app switcher

export function Switcher({ s }: { s: Session }) {
  const wins = s.appWindows;
  return (
    <div className="m-switcher" onClick={(e) => { if (e.target === e.currentTarget) s.setOverlay(null); }}>
      {!wins.length && <div className="m-empty">No apps are open</div>}
      <div className="m-cards">
        {wins.map((w) => <Card key={w.id} s={s} w={w} />)}
      </div>
      {wins.length > 1 && <button className="m-clear" onClick={() => { for (const w of wins) s.close(w); }}>Close all</button>}
    </div>
  );
}

/** A window's card: a still of it. Swipe it sideways to close it. */
function Card({ s, w }: { s: Session; w: Win }) {
  const thumb = useRef<HTMLCanvasElement>(null);
  const [dx, setDx] = useState(0);
  const drag = useRef<{ x: number; id: number } | null>(null);
  useLayoutEffect(() => {
    const src = w.surface?.canvas, c = thumb.current;
    if (!src || !c || !src.width || !src.height) return;
    // The window geometry part of the buffer (no CSD shadow).
    const g = w.geo, k = src.width / Math.max(1, w.surf?.w || src.width);
    const sx = (g?.x || 0) * k, sy = (g?.y || 0) * k;
    const sw = g ? g.w * k : src.width, sh = g ? g.h * k : src.height;
    const scale = Math.min(1, 480 / sw);
    c.width = Math.max(1, Math.round(sw * scale));
    c.height = Math.max(1, Math.round(sh * scale));
    c.getContext('2d')?.drawImage(src, sx, sy, sw, sh, 0, 0, c.width, c.height);
  }, [w]);
  const gone = Math.abs(dx) > 110;
  return (
    <div className={`m-card${gone ? ' gone' : ''}`} style={{ transform: `translateX(${dx}px)`, opacity: 1 - Math.min(0.7, Math.abs(dx) / 250) }}
      onPointerDown={(e) => { drag.current = { x: e.clientX, id: e.pointerId }; e.currentTarget.setPointerCapture(e.pointerId); }}
      onPointerMove={(e) => { if (drag.current?.id === e.pointerId) setDx(e.clientX - drag.current.x); }}
      onPointerUp={() => {
        if (!drag.current) return;
        drag.current = null;
        if (gone) s.close(w);
        else if (Math.abs(dx) < 8) s.show(w);
        setDx(0);
      }}
      onPointerCancel={() => { drag.current = null; setDx(0); }}>
      <div className="m-card-head">
        {w.kind === 'web' ? <span className="glyph">⚙</span> : <AppIcon src={w.icon} name={w.icon ? undefined : w.appId} label={w.title} size={18} />}
        <span className="m-card-title">{w.title}</span>
        <button className="m-card-close" title="Close" onPointerDown={(e) => e.stopPropagation()} onClick={() => s.close(w)}>×</button>
      </div>
      <div className="m-card-body" style={{ aspectRatio: `${s.width} / ${s.height}` }}>
        {w.kind === 'web' ? <span className="glyph big">⚙</span> : <canvas ref={thumb} />}
      </div>
    </div>
  );
}

// ------------------------------------------------------------ quick settings

export function QuickSettings({ s }: { s: Session }) {
  useEmitter(sheet);
  const [part, setPart] = useState<'apps' | 'sessions' | 'sound' | null>(null);
  if (!sheet.open) return null;
  const close = () => sheet.set(false);
  const fs = !!document.fullscreenElement;
  const tile = (on: boolean, icon: string, label: string, act: () => void, disabled = false) => (
    <button className={`m-tile${on ? ' on' : ''}`} disabled={disabled} onPointerDown={(e) => e.preventDefault()} onClick={act}><span className="m-tile-icon">{icon}</span><span>{label}</span></button>
  );
  return (
    <div className="m-sheet-backdrop" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="m-sheet panel">
        {s.media[0] && <div className="m-media"><MediaCard s={s} p={s.media[0]} /></div>}
        <div className="m-tiles">
          {tile(audioPref.on, audioPref.on ? '🔊' : '🔇', 'Sound', () => s.toggleAudio(), !s.audioAvailable)}
          {tile(s.mic.on, '🎤', 'Microphone', () => s.toggleMic(), !s.audioAvailable || !navigator.mediaDevices)}
          {tile(false, '📋', 'Paste to apps', () => { s.syncClipboardFromBrowser(true); close(); })}
          {tile(s.vkbd, '⌨', 'Keyboard', () => { s.showKeyboard(!s.vkbd); close(); })}
          {tile(fs, '⛶', 'Full screen', () => {
            if (fs) document.exitFullscreen().catch(() => {});
            else document.documentElement.requestFullscreen?.().catch(() => toasts.show('full screen is not available here'));
            close();
          })}
          {tile(false, '⚙', 'Settings', () => { openSettings(); close(); })}
          {tile(false, '📈', 'Monitor', () => { openMonitor(); close(); })}
          {manager.canLogout && tile(false, '⏻', 'Log out', () => { close(); logOut(); })}
        </div>
        {s.audioAvailable && s.mixer?.output && (
          <div className="m-volume">
            <SpeakerIcon level={s.mixer.output.volume} muted={!audioPref.on || s.mixer.output.mute} size={20} />
            <input type="range" min={0} max={100} value={Math.min(100, s.mixer.output.volume)} aria-label="Volume"
              style={{ '--fill': `${Math.min(100, s.mixer.output.volume)}%` } as React.CSSProperties}
              onChange={(e) => s.setVolume('sink', { volume: Number(e.target.value), mute: false })} />
          </div>
        )}
        <div className="m-sheet-row">
          {s.audioAvailable && <button className={part === 'sound' ? 'open' : ''} onClick={() => setPart(part === 'sound' ? null : 'sound')}>Sound</button>}
          <button className={part === 'apps' ? 'open' : ''} onClick={() => setPart(part === 'apps' ? null : 'apps')}>Running apps</button>
          <button className={part === 'sessions' ? 'open' : ''} onClick={() => setPart(part === 'sessions' ? null : 'sessions')}>Sessions</button>
        </div>
        {part === 'sound' && <div className="m-sheet-part"><Mixer s={s} /></div>}
        {part === 'apps' && <div className="m-sheet-part"><RunningApps s={s} /></div>}
        {part === 'sessions' && <div className="m-sheet-part"><SessionList close={close} /></div>}
        <div className="m-sheet-foot muted small">
          {s.name} · {s.status === 'open' ? `${s.stats.fps} fps · ${s.stats.kbps.toFixed(0)} KiB/s` : s.status}
        </div>
        <div className="m-sheet-grip" onClick={close} />
      </div>
    </div>
  );
}
