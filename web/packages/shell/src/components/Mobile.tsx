// The shell of a mobile session: a status bar on top (tap it for quick
// settings), a navigation bar below (Back, Home, app switcher, keyboard),
// a home screen with the apps, and the switcher's window cards. Apps fill
// the screen between the bars.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Activity, AppWindow, ChevronLeft, Circle, ClipboardPaste, Keyboard, Maximize, Mic, MicOff, Minimize, Monitor as MonitorIcon, Play as PlayIcon, Power,
  Settings as SettingsIcon, Square, SquareTerminal, Star as StarIcon, Volume2, VolumeX, X, type LucideIcon,
} from 'lucide-react';
import { type App, type Session, type Win, audioPref, Emitter, toasts, manager, launch as launchApp } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, cls, Icon, SearchField, SliderRow, Tile, ToggleTile, WindowCard } from '../kit';
import { WEB_ICONS } from './Windows';
import { logOut } from '../shell/logout';
import { Mixer } from './Sound';
import { shell, timeFormat, useShell } from '../shell/config';
import { Elsewhere, KeyboardButton, RunningApps, SessionList, TrayWidget, addToDesktop, launcherOf, loadApps, pin, useNow } from './bar';
import { AppIcon, openMenu, type MenuItem } from './ui';
import { openMonitor, openSettings } from './WebApps';
import { drawThumbnail } from './thumb';
import { NotificationList } from './Notifications';
import { MediaCard } from './Media';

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
    <div className="m-status"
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
      {s.audioAvailable && <span className={cls('m-ind', !audioPref.on && 'off')} title={audioPref.on ? 'Sound on' : 'Sound off'}><Icon icon={audioPref.on ? Volume2 : VolumeX} size="sm" /></span>}
      {s.mic.on && <span className="m-ind live" title="Microphone on"><Icon icon={Mic} size="sm" /></span>}
      <span className={`conn ${up ? 'up' : 'down'}`} title={up ? 'Connected' : s.status} />
    </div>
  );
}

// ------------------------------------------------------------ navigation bar

export function NavBar({ s }: { s: Session }) {
  const home = s.overlay === 'home' || (!s.overlay && !s.appWindows.length);
  return (
    <nav className="m-nav">
      <button className="m-nav-btn" title="Back" aria-label="Back" onPointerDown={(e) => e.preventDefault()} onClick={() => { sheet.set(false); s.back(); }}>
        <Icon icon={ChevronLeft} size={24} />
      </button>
      <button className={`m-nav-btn${home ? ' on' : ''}`} title="Home"
        onClick={() => { sheet.set(false); s.setOverlay(s.overlay === 'home' && s.appWindows.length ? null : 'home'); }}>
        <Icon icon={Circle} size={20} />
      </button>
      <button className={`m-nav-btn${s.overlay === 'switcher' ? ' on' : ''}`} title="Open apps"
        onClick={() => { sheet.set(false); s.setOverlay(s.overlay === 'switcher' ? null : 'switcher'); }}>
        <Icon icon={Square} size={18} />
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
    { label: 'Open', icon: PlayIcon, action: () => launch(a.name, launcherOf(a).cmd, a.icon || a.id) },
    { label: 'Add to favourites', icon: StarIcon, action: () => pin(launcherOf(a)) },
    { label: 'Add to the desktop', icon: MonitorIcon, action: () => addToDesktop(launcherOf(a)) },
  ];
  return (
    <div className="m-home">
      <div className="m-home-head">
        <div className="m-home-time">{fmtTime(now)}</div>
        <div className="m-home-date">{now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}</div>
        <SearchField className="m-search" placeholder="Search apps, or type a command" value={q} spellCheck={false}
          autoComplete="off" autoCapitalize="off" enterKeyHint="go" onChange={setQ}
          onEnter={() => { const a = list[0]; if (a) launch(a.name, launcherOf(a).cmd, a.icon || a.id); else if (q.trim()) launch(q.trim(), q.trim()); }} />
      </div>
      <div className="m-grid-scroll">
        {!q && pinned.length > 0 && <>
          <div className="m-section">Favourites</div>
          <div className="m-grid">
            {pinned.map((p) => (
              <Tile key={p.id} size="lg" className="m-app" label={p.name} onOpen={() => launch(p.name, p.cmd, p.icon)}
                media={<AppIcon name={p.icon} label={p.name} size={48} />} badge={<Elsewhere cmd={p.cmd} icon={p.icon} dot />} />
            ))}
          </div>
          <div className="m-section">All apps</div>
        </>}
        <div className="m-grid">
          {!apps && <div className="k-weak pad">Loading apps…</div>}
          {apps && !list.length && q.trim() && (
            <Tile size="lg" className="m-app" label={`Run “${q.trim()}”`} onOpen={() => launch(q.trim(), q.trim())}
              media={<span className="m-run-icon"><Icon icon={SquareTerminal} size={26} /></span>} />
          )}
          {list.map((a) => (
            <Tile key={a.id} size="lg" className="m-app" title={a.comment} label={a.name} onOpen={() => launch(a.name, launcherOf(a).cmd, a.icon || a.id)}
              onContextMenu={(e) => openMenu(e, appMenu(a))}
              media={<AppIcon name={a.icon || a.id} label={a.name} size={48} />} badge={<Elsewhere cmd={launcherOf(a).cmd} icon={a.icon || a.id} dot />} />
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
      {!wins.length && <div className="m-empty">No apps are open.</div>}
      <div className="m-cards">
        {wins.map((w) => <Card key={w.id} s={s} w={w} />)}
      </div>
      {wins.length > 1 && <Button className="m-clear" icon={X} onClick={() => { for (const w of wins) s.close(w); }}>Close all</Button>}
    </div>
  );
}

const webIcon = (w: Win): LucideIcon => WEB_ICONS[w.web?.app ?? ''] ?? AppWindow;

/** A window's card (WindowCard): tap it to show the window, swipe it
 * sideways to close it. The pointer is only captured once it's a swipe, so
 * taps stay clicks. */
function Card({ s, w }: { s: Session; w: Win }) {
  const thumb = useRef<HTMLCanvasElement>(null);
  const [dx, setDx] = useState(0);
  const drag = useRef<{ x: number; id: number; swiped: boolean } | null>(null);
  const swiped = useRef(false);
  useLayoutEffect(() => { if (thumb.current) drawThumbnail(w, thumb.current, 480); }, [w]);
  const gone = Math.abs(dx) > 110;
  const end = () => { drag.current = null; setDx(0); setTimeout(() => { swiped.current = false; }, 0); };
  return (
    <div className={`m-card${gone ? ' gone' : ''}`} style={{ transform: `translateX(${dx}px)`, opacity: 1 - Math.min(0.7, Math.abs(dx) / 250) }}
      onPointerDown={(e) => { drag.current = { x: e.clientX, id: e.pointerId, swiped: false }; }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (d?.id !== e.pointerId) return;
        const by = e.clientX - d.x;
        if (!d.swiped && Math.abs(by) < 8) return;
        if (!d.swiped) { d.swiped = swiped.current = true; e.currentTarget.setPointerCapture(e.pointerId); }
        setDx(by);
      }}
      onPointerUp={() => { if (drag.current?.swiped && gone) s.close(w); end(); }}
      onPointerCancel={end}>
      <WindowCard title={w.title} onOpen={() => { if (!swiped.current) s.show(w); }} onClose={() => s.close(w)}
        icon={w.kind === 'web' ? <Icon icon={webIcon(w)} size={16} /> : <AppIcon src={w.icon} name={w.icon ? undefined : w.appId} label={w.title} size={18} />}
        still={<span className="m-card-body" style={{ aspectRatio: `${s.width} / ${s.height}` }}>
          {w.kind === 'web' ? <Icon icon={webIcon(w)} size={40} className="m-card-glyph" /> : <canvas ref={thumb} />}
        </span>} />
    </div>
  );
}

// ------------------------------------------------------------ quick settings

export function QuickSettings({ s }: { s: Session }) {
  useEmitter(sheet);
  const [part, setPart] = useState<'apps' | 'sessions' | 'sound' | 'notices' | null>(null);
  if (!sheet.open) return null;
  const close = () => sheet.set(false);
  const fs = !!document.fullscreenElement;
  /** A setting that's on or off (`on`), or an action (`on` null). */
  const tile = (on: boolean | null, icon: LucideIcon, label: string, act: () => void, disabled = false) => (
    <ToggleTile className="m-tile" on={on ?? undefined} icon={icon} label={label} disabled={disabled} onChange={act}
      state={on === null ? undefined : disabled ? 'Not available' : on ? 'On' : 'Off'} />
  );
  return (
    <div className="m-sheet-backdrop" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="m-sheet">
        {s.media[0] && <div className="m-media"><MediaCard s={s} p={s.media[0]} /></div>}
        <div className="m-tiles">
          {tile(audioPref.on, audioPref.on ? Volume2 : VolumeX, 'Sound', () => s.toggleAudio(), !s.audioAvailable)}
          {tile(s.mic.on, s.mic.on ? Mic : MicOff, 'Microphone', () => s.toggleMic(), !s.audioAvailable || !navigator.mediaDevices)}
          {tile(null, ClipboardPaste, 'Paste to apps', () => { s.syncClipboardFromBrowser(true); close(); })}
          {tile(s.vkbd, Keyboard, 'Keyboard', () => { s.showKeyboard(!s.vkbd); close(); })}
          {tile(fs, fs ? Minimize : Maximize, 'Full screen', () => {
            if (fs) document.exitFullscreen().catch(() => {});
            else document.documentElement.requestFullscreen?.().catch(() => toasts.show('Full screen isn\'t available here.', 5000, 'critical'));
            close();
          })}
          {tile(null, SettingsIcon, 'Settings', () => { openSettings(); close(); })}
          {tile(null, Activity, 'Monitor', () => { openMonitor(); close(); })}
          {manager.canLogout && tile(null, Power, 'Log out', () => { close(); logOut(); })}
        </div>
        {s.audioAvailable && s.mixer?.output && (
          <SliderRow className="m-volume" label="Volume" value={Math.min(100, s.mixer.output.volume)} format={(v) => `${Math.round(v)}%`}
            muted={s.mixer.output.mute} onMute={(m) => s.setVolume('sink', { mute: m })}
            onChange={(v) => s.setVolume('sink', { volume: v, mute: false })} />
        )}
        <div className="m-sheet-row">
          {s.audioAvailable && <Button active={part === 'sound'} onClick={() => setPart(part === 'sound' ? null : 'sound')}>Sound</Button>}
          <Button active={part === 'apps'} onClick={() => setPart(part === 'apps' ? null : 'apps')}>Running apps</Button>
          <Button active={part === 'sessions'} onClick={() => setPart(part === 'sessions' ? null : 'sessions')}>Sessions</Button>
          <Button active={part === 'notices'} onClick={() => setPart(part === 'notices' ? null : 'notices')}>
            Notifications{s.notificationList.length > 0 && ` (${s.notificationList.length})`}
          </Button>
        </div>
        {part === 'sound' && <div className="m-sheet-part"><Mixer s={s} /></div>}
        {part === 'apps' && <div className="m-sheet-part"><RunningApps s={s} /></div>}
        {part === 'sessions' && <div className="m-sheet-part"><SessionList close={close} /></div>}
        {part === 'notices' && <div className="m-sheet-part"><NotificationList s={s} close={close} /></div>}
        <div className="m-sheet-foot k-weak">
          {s.name} · {s.status === 'open' ? `${s.stats.fps} fps · ${s.stats.kbps.toFixed(0)} KiB/s` : s.status}
        </div>
        <div className="m-sheet-grip" onClick={close} />
      </div>
    </div>
  );
}
