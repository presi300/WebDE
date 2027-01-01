// Entry point of the page: browser-wide input handling, then the pairing or
// login screen, or the desktop once logged in.

import { StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { loadAhead } from './shell/ahead';
import { shell } from './shell/config';
import { chat, manager, launch, installGlobalInput, toasts, installErrorReporting, api, askAhead, forgetAhead, LoginNeeded, look, ownTab, returnFocusToApp, setPrompts, setWindowPolicy, sharing, type Me } from '@webde/client';
import { choose } from './components/ui';
import { installShortcuts } from './shell/shortcuts';
import { watchTimers } from './components/widgets/timers';
import { installed, keepShellFiles } from './shell/installed';
import { watchPanels } from './shell/panels';
import { Unreachable } from './components/login/Unreachable';
import { PairingScreen, SetupScreen } from './components/login/Devices';
import { LoginHost } from './components/login/Login';
import { loginScreen } from './components/login/state';
import { tellOfAnswers } from './components/chat/tell';
import { openSettings } from './components/WebApps';
import { screenshot } from './components/screenshot/state';
import { BackdropHost } from './components/saver/BackdropHost';
import { installSaver, saver } from './components/saver/state';
import { OwnTab } from './components/windows/OwnTab';
import { isSharePage, SharePage } from './components/share/Share';
import { keepStills } from './components/windows/stills';
import '@webde/client/base.css';
import { colorsOf, isDark } from './shell/schemes';
import { onOverlayClosed } from '@webde/kit';
import '@webde/kit/base.css';
import './styles.css';

installErrorReporting();
installed.watch();
keepShellFiles();
// The mouse's back and forward buttons are for apps (they get them as
// BTN_SIDE/BTN_EXTRA): the browser would otherwise leave WebDE's page.
for (const type of ['mousedown', 'mouseup', 'pointerup', 'auxclick'] as const) {
  window.addEventListener(type, (e) => { if (e.button === 3 || e.button === 4) e.preventDefault(); }, true);
}
// What this shell supplies to the library: its dialogs, and its look for
// apps (from its theme settings).
setPrompts({ choose });
onOverlayClosed(returnFocusToApp);
const followTheme = () => {
  const t = shell.get().theme;
  look.set({ dark: isDark(t), accent: t.accent, animations: t.animations !== false, cursorTheme: t.cursorTheme || '', cursorSize: t.cursorSize || 24, iconTheme: t.iconTheme, font: t.appFont && `${t.appFont} ${t.appFontSize}`, colors: colorsOf(t), terminals: t.terminals, apps: t.apps });
};
followTheme();
shell.subscribe(followTheme);
// (Before everyone else's listeners: the key that ends the screensaver is
// for nobody.)
if (!isSharePage) installSaver();
installGlobalInput();
// The shell's shortcuts (Super or Alt+F1: Apps; Settings changes them).
if (!isSharePage) installShortcuts(!!ownTab);
// (The desktop's tab says it, not each window's too.)
if (!ownTab && !isSharePage) {
  watchTimers();
  watchPanels();
}
// Dragging a window to a screen edge snaps it, unless turned off.
setWindowPolicy({
  snapping: () => shell.get().theme.snap !== false,
  // An open menu or dialog, until it closes (onOverlayClosed).
  keepsKeyboard: (el) => !!el.closest('[data-overlay]'),
  // The bars hide for a full-screen window: it gets the whole page. (Not
  // innerWidth: that drops the fraction of a pixel a zoomed page has.)
  fullscreenSize: () => {
    const r = document.documentElement.getBoundingClientRect();
    return { w: r.width, h: r.height };
  },
});
// For debugging from the browser console.
(window as unknown as { webde: unknown }).webde = { manager, shell, launch, openSettings, sharing, saver, chat };

// Over plain HTTP from another device, browsers withhold video decoding
// (WebCodecs), AudioWorklet, the microphone and the clipboard.
if (!window.isSecureContext) {
  const https = `https://${location.host}${location.pathname}`;
  setTimeout(() => toasts.show(`This page isn’t secure, so the microphone, clipboard sync and smooth video aren’t available. Open ${https} instead.`, 15000), 1500);
}

// Logged in? Otherwise the page says how, and nothing else runs. (#gallery:
// the component gallery, which needs no login.)
const root = createRoot(document.getElementById('root')!);
// What the desktop starts with is asked for at the same time (but first, `me`:
// all else waits for that), in a browser that was let in the last time.
const LET_IN = 'webde-let-in';
if (location.hash !== '#gallery' && !isSharePage && localStorage.getItem(LET_IN)) askAhead('me', 'sessions', 'shell', 'config');
if (location.hash === '#gallery') import('./Gallery').then(({ Gallery }) => root.render(<Gallery />));
else api.me().then((me) => {
  if (me.state === 'ok') {
    localStorage.setItem(LET_IN, '1');
    shell.load();
    open(me);
    setTimeout(forgetAhead, 2000);
    return;
  }
  notLetIn();
  if (me.state === 'setup') root.render(<SetupScreen me={me} />);
  else logIn(me);
}, (e) => {
  notLetIn();
  if (e instanceof LoginNeeded) root.render(<PairingScreen local={e.local} services={e.services} origins={e.origins} />);
  // (fetch's own error: no answer at all.)
  else if (e instanceof TypeError) root.render(<Unreachable />);
  else { shell.load(); start(); }
});

function notLetIn() {
  forgetAhead();
  localStorage.removeItem(LET_IN);
}

/** A page with a desktop (not the one that shares this device). */
const desktop = !ownTab && !isSharePage;

/** The login screen, then what's behind it, without a reload: the picture
 * goes on from one to the other. */
async function logIn(me: Me) {
  await shell.loadLogin();
  loginScreen.show();
  if (desktop) saver.watch();
  const onUnlocked = async () => {
    // (The settings first: the desktop would show with the old ones.)
    await shell.load();
    open(me);
    loginScreen.leave();
  };
  show(null, <LoginHost me={me} onUnlocked={onUnlocked} />);
}

/** Draw `what`; behind it the wallpaper, and the login screen over it. */
function show(what: ReactNode, login = <LoginHost />) {
  root.render(<StrictMode>{what}{login}<BackdropHost desktop={desktop && what !== null} /></StrictMode>);
}

/** The desktop, a window's own tab or the page that shares this device. */
function open(me: Me) {
  if (me.device.kind === 'kiosk') {
    reportKioskInput();
    // Only if this WebDE runs the kiosk's sway: not one that was already
    // running as a service.
    api.config().then((c) => { screenshot.realScreen = !!c.kiosk; }, () => {});
  }
  if (isSharePage) {
    manager.loadDefaults();
    show(<SharePage name={me.device.name} />);
  } else start();
}

/** The kiosk locks when left idle: tell WebDE about input now and then. */
function reportKioskInput() {
  let last = 0;
  const seen = () => {
    const now = Date.now();
    if (now - last < 30_000) return;
    last = now;
    api.active().catch((e) => { if (e instanceof LoginNeeded) location.reload(); });
  };
  for (const type of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const) {
    window.addEventListener(type, seen, { capture: true, passive: true });
  }
}

function start() {
  if (!ownTab) tellOfAnswers();
  manager.init();
  manager.subscribe(() => shell.follow(manager.shellSaved));
  if (!ownTab) {
    keepStills();
    saver.watch();
    loadAhead();
  }
  show(ownTab ? <OwnTab /> : <App />);
}
