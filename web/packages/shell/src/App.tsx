// The shell: bars around the desktop, the sessions of this tab, and the
// overlays (menus, dialogs, toasts).

import { AuthHost } from './components/Auth';
import { useLayoutEffect, useRef, useState } from 'react';
import { manager } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { useShell, type Edge, type Theme } from './shell/config';
import { Bar, SessionList } from './components/Bar';
import { Desktop } from './components/Desktop';
import { SessionDesktop } from './components/SessionDesktop';
import { ContextMenuHost, DialogHost, Notifications, Toasts } from './components/ui';
import { FullscreenHandle, HomeScreen, NavBar, QuickSettings, StatusBar, Switcher } from './components/Mobile';

function applyTheme(t: Theme) {
  const root = document.documentElement;
  root.classList.toggle('light', t.mode === 'light');
  root.classList.toggle('no-blur', !t.blur);
  root.classList.toggle('no-anim', t.animations === false);
  if (t.fontFamily) root.style.setProperty('--font-family', `${t.fontFamily}, system-ui, sans-serif`);
  else root.style.removeProperty('--font-family');
  root.style.setProperty('--accent', t.accent);
  root.style.setProperty('--radius', `${t.radius}px`);
  root.style.setProperty('--font-size', `${t.fontSize}px`);
}

export function App() {
  const cfg = useShell();
  useEmitter(manager);
  useLayoutEffect(() => applyTheme(cfg.theme), [cfg.theme]);
  const sessions = [...manager.sessions.values()];
  const shown = manager.active;
  useEmitter(shown);
  // A fullscreen app in front: bars hide (the app gets the whole screen)
  // and slide in over it when the pointer reaches their edge.
  const hide = !!shown?.fullscreenShown;
  const hosts = <>
    <ContextMenuHost />
    <DialogHost />
    <Toasts />
    <Notifications />
    <AuthHost />
  </>;
  const mobile = !!shown && (shown.mobile || !!manager.info(shown.id)?.mobile);
  useLayoutEffect(() => { document.documentElement.classList.toggle('mobile', mobile); }, [mobile]);
  // A mobile session: a phone's shell instead of bars and a desktop.
  if (shown && mobile) {
    const s = shown;
    const home = s.overlay === 'home' || (!s.overlay && !s.appWindows.length && s.status === 'open');
    return (
      <div className={`shell mobile${hide ? ' fullscreen' : ''}`}>
        {!hide && <StatusBar s={s} />}
        <div className="middle">
          <main className="desktop-area">
            <Desktop bare />
            {sessions.map((x) => <SessionDesktop key={x.id} s={x} shown={x === s} />)}
            {home && <HomeScreen s={s} />}
            {s.overlay === 'switcher' && <Switcher s={s} />}
            <QuickSettings s={s} />
          </main>
        </div>
        {hide ? <FullscreenHandle s={s} /> : <NavBar s={s} />}
        {hosts}
      </div>
    );
  }
  const bars = (edge: Edge) => {
    const list = cfg.bars.filter((b) => b.edge === edge).map((b) => <Bar key={b.id} bar={b} />);
    return hide ? (list.length ? <AutoHide edge={edge}>{list}</AutoHide> : null) : list;
  };
  return (
    <div className="shell">
      <div className="edge top">{bars('top')}</div>
      <div className="middle">
        <div className="edge left">{bars('left')}</div>
        <main className="desktop-area">
          <Desktop />
          {sessions.map((s) => <SessionDesktop key={s.id} s={s} shown={s === shown} />)}
          {!shown && manager.loaded && <SessionPicker />}
        </main>
        <div className="edge right">{bars('right')}</div>
      </div>
      <div className="edge bottom">{bars('bottom')}</div>
      {hosts}
    </div>
  );
}

function AutoHide({ edge, children }: { edge: Edge; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const timer = useRef(0);
  const show = () => { clearTimeout(timer.current); setOpen(true); };
  const hideSoon = () => { clearTimeout(timer.current); timer.current = window.setTimeout(() => setOpen(false), 400); };
  return (
    <>
      <div className={`hot-zone ${edge}`} onPointerEnter={show} />
      <div className={`autohide ${edge}${open ? ' open' : ''}`} onPointerEnter={show} onPointerLeave={hideSoon}>{children}</div>
    </>
  );
}

function SessionPicker() {
  return (
    <div className="session-notice blocking soft">
      <div className="panel notice-card picker">
        <h2>Choose a session</h2>
        <p className="muted">Sessions keep running on the server when no tab shows them. Open one here, or start a new one.</p>
        <SessionList big />
      </div>
    </div>
  );
}
