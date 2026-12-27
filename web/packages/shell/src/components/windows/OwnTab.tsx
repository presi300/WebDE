// A window in a browser tab of its own: the page such a tab shows (the
// window and nothing else, with a small bar that comes when asked for), and
// the desktop's offer to open a full-screen app that way.

import { useEffect, useRef, useState } from 'react';
import { AppWindow, CircleStop, Expand, Gamepad2, Minimize, SquareArrowOutUpRight, Undo2, X } from 'lucide-react';
import { OverGame } from '../games/Over';
import { gamePanel } from '../games/state';
import { WidgetPicker } from '../widgets/Board';
import { iconUrl, kiosk, manager, toasts, toggleFullscreen, type Session, type Win } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, cls, Icon, IconButton, MessageCard } from '@webde/kit';
import { shell, useShell } from '../../shell/config';
import { useTheme } from '../../shell/panels';
import { AuthHost } from '../dialogs/Auth';
import { ContextMenuHost, DialogHost, Toasts } from '../ui';
import { SessionDesktop } from './SessionDesktop';

/** Whether "Open in its own tab" makes sense here: not in the kiosk, which
 * has no tabs. */
export const offersOwnTab = (s: Session, w: Win) => !kiosk && s.canHaveTab(w);

// ------------------------------------------------------------ the tab's page

/** The bar shows this long at first, so it's known to be there. */
const CONTROLS_FIRST_MS = 5000;
/** The pointer has to leave the bar for this long before it goes. */
const CONTROLS_HIDE_MS = 600;
/** The bar comes when the pointer reaches the top edge this close to the
 * middle; elsewhere on the edge apps have tabs and menus. */
const CONTROLS_REACH = 160;
/** A finger can't touch the very edge. */
const TOUCH_EDGE = 12;

export function OwnTab() {
  const cfg = useShell();
  useEmitter(manager);
  useTheme(cfg.theme);
  const s = manager.active;
  useEmitter(s);
  const w = s && s.ownWindow !== null ? s.wins.get(s.ownWindow) : undefined;

  useEffect(() => { document.title = w?.title || 'WebDE'; }, [w?.title]);
  const icon = w && (w.icon || (w.appId ? iconUrl(w.appId) : ''));
  useEffect(() => {
    const link = document.querySelector<HTMLLinkElement>('link[rel=icon]');
    if (!icon || !link) return;
    link.removeAttribute('type');
    link.href = icon;
  }, [icon]);

  return (
    <div className="shell own-tab">
      <div className="middle">
        <main className="desktop-area">
          {s && <SessionDesktop s={s} shown notice={<OwnTabNotice s={s} />} />}
        </main>
      </div>
      {s && w && s.status === 'open' && <Controls s={s} w={w} />}
      {s && w && <OverGame s={s} />}
      <WidgetPicker />
      <ContextMenuHost />
      <DialogHost />
      <Toasts />
      <AuthHost />
    </div>
  );
}

/** Why the window isn't here, or null when SessionDesktop's own notices do. */
function OwnTabNotice({ s }: { s: Session }) {
  // Nothing left to show: the tab goes, if the browser lets it (it does for
  // those the desktop opened).
  const over = s.tabOver || (s.status === 'ended' && !s.crash);
  useEffect(() => { if (over) window.close(); }, [over]);
  const toDesktop = <Button variant="primary" onClick={() => location.assign('/')}>Open the desktop here</Button>;
  if (s.tabOver) {
    return (
      <MessageCard icon={AppWindow} title="This window is no longer in this tab" soft actions={toDesktop}>
        <p>The window was closed or moved back to the desktop. You can close this tab.</p>
      </MessageCard>
    );
  }
  if (s.status === 'ended') {
    return (
      <MessageCard icon={CircleStop} tone={s.crash ? 'critical' : 'neutral'} title={s.crash ? `“${s.name}” stopped unexpectedly` : `“${s.name}” has ended`} actions={toDesktop}>
        <p>The window closed when the session ended.</p>
      </MessageCard>
    );
  }
  return (
    <MessageCard icon={SquareArrowOutUpRight} title="This window is open in another tab"
      actions={<Button variant="primary" onClick={() => manager.attach(s.id)}>Open here</Button>}>
      <p>Choose Open here to move it to this tab.</p>
    </MessageCard>
  );
}

/** What the tab can do, in a small bar over the app. */
function Controls({ s, w }: { s: Session; w: Win }) {
  const [shown, setShown] = useState(true);
  const [full, setFull] = useState(!!document.fullscreenElement);
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let timer = window.setTimeout(() => setShown(false), CONTROLS_FIRST_MS);
    // The pointer is at it (so it stays until that leaves).
    let at = false;
    // Listening rather than lying over the edge: the app gets all of it too.
    const move = (e: PointerEvent) => {
      if (document.pointerLockElement) return;
      const edge = e.pointerType === 'touch' ? TOUCH_EDGE : 1;
      const over = !!bar.current?.contains(e.target as Node);
      const now = over || (e.clientY <= edge && Math.abs(e.clientX - window.innerWidth / 2) <= CONTROLS_REACH);
      if (now === at) return;
      at = now;
      clearTimeout(timer);
      if (at) setShown(true);
      else timer = window.setTimeout(() => setShown(false), CONTROLS_HIDE_MS);
    };
    const fullChanged = () => setFull(!!document.fullscreenElement);
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerdown', move, true);
    document.addEventListener('fullscreenchange', fullChanged);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerdown', move, true);
      document.removeEventListener('fullscreenchange', fullChanged);
    };
  }, []);
  return (
    // (Pressing it leaves the keyboard with the app.)
    <div ref={bar} className={cls('k-panel', 'top-pill', !shown && 'away')} role="toolbar" aria-label="This tab" onMouseDown={(e) => e.preventDefault()}>
      <Button variant="plain" size="sm" icon={full ? Minimize : Expand} onClick={() => toggleFullscreen()}>{full ? 'Leave full screen' : 'Full screen'}</Button>
      <Button variant="plain" size="sm" icon={Gamepad2} title="Change streaming settings and widgets while you play" onClick={() => gamePanel.set(true)}>Game settings</Button>
      <Button variant="plain" size="sm" icon={Undo2} onClick={() => s.endOwnTab(w)}>Return to the desktop</Button>
    </div>
  );
}

// ------------------------------------------------------------ the offer

/** The offer stays this long: enough to read it, then it's out of the way. */
const OFFER_MS = 10_000;
/** The windows it was made for (session and window): once is enough. */
const offered = new Set<string>();

/** For an app that just went full screen on the desktop: a tab of its own
 * suits it better. */
export function OwnTabOffer({ s }: { s: Session }) {
  useEmitter(s);
  const on = useShell().theme.offerTab !== false;
  const w = s.fullscreenShown ? s.wins.get(s.focusedId!) : undefined;
  const key = w && on && offersOwnTab(s, w) ? `${s.id} ${w.id}` : null;
  const [offer, setOffer] = useState<string | null>(null);
  useEffect(() => {
    if (!key || offered.has(key)) return;
    offered.add(key);
    setOffer(key);
  }, [key]);
  useEffect(() => {
    if (!offer) return;
    const t = setTimeout(() => setOffer(null), OFFER_MS);
    return () => clearTimeout(t);
  }, [offer]);
  if (!w || !offer || offer !== key) return null;
  const never = () => {
    shell.update((c) => { c.theme.offerTab = false; return c; });
    toasts.show('You won’t be asked again. You can still open a window in its own tab from its menu, and turn this back on under Appearance in Settings.', 6000);
  };
  return (
    <div className="k-panel top-pill offer" role="status" onMouseDown={(e) => e.preventDefault()}>
      <Icon icon={SquareArrowOutUpRight} />
      <span className="top-pill-text">“{w.title || 'This app'}” is full screen</span>
      <Button variant="primary" size="sm" onClick={() => { setOffer(null); s.openOwnTab(w); }}>Open in its own tab</Button>
      <Button variant="plain" size="sm" onClick={never}>Don’t ask again</Button>
      <IconButton icon={X} size="sm" label="Not now" onClick={() => setOffer(null)} />
    </div>
  );
}
