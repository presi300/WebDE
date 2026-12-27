// The shell: bars around the desktop, the sessions of this tab, and the
// overlays (menus, dialogs, toasts).

import { AuthHost } from './components/dialogs/Auth';
import { lazy, Suspense, useLayoutEffect, useRef, useState } from 'react';
import { manager } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { useShell, type Edge } from './shell/config';
import { Button, MessageCard } from '@webde/kit';
import { Bar, SessionList } from './components/bar';
import { Desktop } from './components/Desktop';
import { SessionDesktop } from './components/windows/SessionDesktop';
import { OwnTabOffer } from './components/windows/OwnTab';
import { WindowSwitcher } from './components/windows/WindowSwitcher';
import { Laptop, Layers } from 'lucide-react';
import { ContextMenuHost, DialogHost, Toasts } from './components/ui';
import { shareAddress } from './components/share/Share';
import { installed } from './shell/installed';
import { useTheme } from './shell/panels';
import { screenshot } from './components/screenshot/state';
import { Notifications } from './components/Notifications';
import { OverGame } from './components/games/Over';
import { TourHost } from './components/tour/TourHost';
import { WidgetPicker } from './components/widgets/Board';
import { FullscreenHandle, HomeScreen, NavBar, QuickSettings, StatusBar, Switcher } from './components/Mobile';

// Seldom needed: loaded when first shown.
const Capture = lazy(() => import('./components/screenshot/Capture'));

export function App() {
  const cfg = useShell();
  useEmitter(manager);
  useTheme(cfg.theme);
  const sessions = [...manager.sessions.values()];
  const shown = manager.active;
  useEmitter(shown);
  useEmitter(screenshot);
  useEmitter(installed);
  // A fullscreen app in front: bars hide (the app gets the whole screen)
  // and slide in over it when the pointer reaches their edge.
  const hide = !!shown?.fullscreenShown;
  // Installed as an app, the page can reach into the window's title bar: the
  // top bar sits there, or a strip to move the window by.
  const inTitle = installed.titleBar && !hide;
  const mobile = !!shown && (shown.mobile || !!manager.info(shown.id)?.mobile);
  // A mobile session shows its home screen until an app opens.
  const home = !!shown && mobile && (shown.overlay === 'home' || (!shown.overlay && !shown.appWindows.length && shown.status === 'open'));
  const hosts = <>
    {shown && <OverGame s={shown} phone={mobile} />}
    <WidgetPicker />
    <ContextMenuHost />
    <DialogHost />
    <Toasts />
    <Notifications />
    <AuthHost />
    <WindowSwitcher />
    {shown && <OwnTabOffer key={shown.id} s={shown} />}
    {shown && <TourHost s={shown} kind={mobile ? 'phone' : 'desktop'} ready={!hide && (!mobile || home)} />}
    {shown && screenshot.open && <Suspense fallback={null}><Capture s={shown} /></Suspense>}
  </>;
  useLayoutEffect(() => { document.documentElement.classList.toggle('mobile', mobile); }, [mobile]);
  // A mobile session: a phone's shell instead of bars and a desktop.
  if (shown && mobile) {
    const s = shown;
    return (
      <div className={`shell mobile${hide ? ' fullscreen' : ''}`}>
        {inTitle && <TitleStrip name={s.name} />}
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
    const list = cfg.bars.filter((b) => b.edge === edge).map((b, i) => <Bar key={b.id} bar={b} inTitle={inTitle && edge === 'top' && i === 0} />);
    return hide ? (list.length ? <AutoHide edge={edge}>{list}</AutoHide> : null) : list;
  };
  return (
    <div className="shell">
      {inTitle && !cfg.bars.some((b) => b.edge === 'top') && <TitleStrip name={shown?.name} />}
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

/** The title bar of WebDE's own window, when no bar is there to fill it. */
function TitleStrip({ name }: { name?: string }) {
  return <div className="panel title-strip">{name ?? 'WebDE'}</div>;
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
    <MessageCard icon={Layers} title="Choose a session" soft className="picker">
      <p>Sessions keep running on the server when they aren’t open. Open one here, or start a new one.</p>
      <SessionList big />
      <Button variant="plain" icon={Laptop} className="picker-share" title="Use this device’s microphone, speakers and camera in a session on another device" onClick={() => { location.href = shareAddress(); }}>Share this device</Button>
    </MessageCard>
  );
}
