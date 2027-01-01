// The default shell's keyboard shortcuts: what each action does, and the
// keys it has until changed in Settings → Keyboard shortcuts. The library's
// registry catches the keys (see @webde/client's `shortcuts`).

import { keyCodes, keyNames, launch, manager, shortcuts, toasts, type Binding, type ShellAction, type Step } from '@webde/client';
import { appLabel, loadApps, windowsOf } from '../components/bar/apps';
import { toggleLauncher } from '../components/bar/launcher';
import { switchWindows } from '../components/windows/WindowSwitcher';
import { overview } from '../components/overview/state';
import { screenshot } from '../components/screenshot/state';
import { gamePanel } from '../components/games/state';
import { logOut } from './logout';

/** The window in front in this tab, if any. */
const focused = () => {
  const s = manager.active;
  const w = s && s.focusedId !== null ? s.wins.get(s.focusedId) : undefined;
  return s && w ? { s, w } : null;
};

/** Press `keys` in `app`'s front window, wherever the keyboard is. */
async function sendToApp(app: string | undefined, keys: string | undefined) {
  const s = manager.active;
  if (!s || !app || !keys) return;
  const apps = await loadApps();
  const w = windowsOf(s, app, apps)[0];
  if (!w) {
    toasts.show(`${appLabel(app, apps)} isn’t running, so it didn’t receive ${keyNames(keys).join('+')}.`, 4000, 'warning');
    return;
  }
  s.sendKeys(w.id, keyCodes(keys));
}

/** The longest wait a sequence's step may have. */
export const MAX_WAIT_MS = 10_000;

/** A shortcut's own notification, if it has one. */
function notify(b: Binding) {
  if (b.notify?.trim()) toasts.show(b.notify.trim(), 3000);
}

/** Sequences running now (by what they are): one running a multibind that
 * runs it again doesn't loop. */
const running = new Set<string>();

/** A sequence's steps, in turn (no sequences within sequences, no window
 * switcher: it waits for keys to be let go). */
async function runSequence(b: Binding) {
  const me = JSON.stringify([b.keys, b.steps]);
  if (running.has(me)) return;
  running.add(me);
  try {
    notify(b);
    await runSteps(b.steps);
  } finally {
    running.delete(me);
  }
}

async function runSteps(steps: Step[] | undefined) {
  for (const step of steps ?? []) {
    if (step.action === 'multi') {
      const m = shortcuts.bindings.find((b) => b.action === 'multi' && b.id && b.id === step.ref);
      if (m?.keys) shortcuts.trigger(m.keys);
      continue;
    }
    if (step.action === 'wait') {
      await new Promise((r) => setTimeout(r, Math.min(MAX_WAIT_MS, Math.max(0, step.ms ?? 0))));
      continue;
    }
    const a = shortcuts.actions.get(step.action);
    if (!a || !STEP_ACTIONS(a.id)) continue;
    const binding: Binding = { keys: '', ...step };
    await a.run({ reverse: false, held: [], command: step.command, binding });
  }
}

const ACTIONS: ShellAction[] = [
  { id: 'apps', label: 'Open the app menu', run: () => toggleLauncher() },
  { id: 'switch', label: 'Switch windows', reversible: true, run: switchWindows },
  { id: 'overview', label: 'Show all windows', run: () => overview.toggle() },
  { id: 'screenshot', label: 'Take a screenshot', run: () => screenshot.start() },
  { id: 'screenshot-window', label: 'Take a screenshot of the window', run: () => { const f = focused(); if (f) screenshot.window(f.s, f.w); } },
  { id: 'desk-prev', label: 'Go to the desktop on the left', repeats: true, run: () => { const s = manager.active; if (s) s.switchDesk(s.desks.current - 1); } },
  { id: 'desk-next', label: 'Go to the desktop on the right', repeats: true, run: () => { const s = manager.active; if (s) s.switchDesk(s.desks.current + 1); } },
  { id: 'desk-move-prev', label: 'Move the window to the desktop on the left', run: () => { const f = focused(); if (f && f.s.desks.current > 0) f.s.moveToDesk(f.w, f.s.desks.current - 1, true); } },
  { id: 'desk-move-next', label: 'Move the window to the desktop on the right', run: () => { const f = focused(); if (f) f.s.moveToDesk(f.w, f.s.desks.current + 1, true); } },
  { id: 'close', label: 'Close the window', run: () => { const f = focused(); if (f) f.s.close(f.w); } },
  { id: 'maximize', label: 'Maximize or restore the window', run: () => { const f = focused(); if (f) f.s.maximize(f.w, !f.w.maximized); } },
  { id: 'tile-left', label: 'Snap the window to the left half', run: () => { const f = focused(); if (f) f.s.tile(f.w, f.w.tiled === 'left' ? null : 'left'); } },
  { id: 'tile-right', label: 'Snap the window to the right half', run: () => { const f = focused(); if (f) f.s.tile(f.w, f.w.tiled === 'right' ? null : 'right'); } },
  { id: 'minimize', label: 'Minimize the window', run: () => { const f = focused(); if (f) f.s.minimize(f.w, true); } },
  { id: 'fullscreen', label: 'Make the window full screen', run: () => { const f = focused(); if (f) f.s.setFullscreen(f.w, !f.w.fullscreen); } },
  { id: 'games', label: 'Open game settings and widgets', run: () => gamePanel.toggle() },
  { id: 'logout', label: 'Log out', run: () => { if (manager.canLogout) logOut(); } },
  { id: 'command', label: 'Run a command', takesCommand: true, run: ({ command }) => { if (command?.trim()) launch(manager.active, command.trim()); } },
  { id: 'send', label: 'Send keys to an app', run: ({ binding }) => sendToApp(binding.app, binding.send) },
  { id: 'sequence', label: 'Sequence', run: ({ binding }) => runSequence(binding) },
  { id: 'multi', label: 'Multibind', sharesKeys: true, run: ({ binding }) => notify(binding) },
];

/** The kinds of shortcut, as Settings shows them: the shell's own actions,
 * keys sent to an app, a command, a sequence, a multibind (every shortcut
 * on its keys at once) (and apps' own, from the
 * GlobalShortcuts portal, which aren't bindings here). */
export type Kind = 'shell' | 'send' | 'command' | 'sequence' | 'multi';
export const kindOf = (action: string): Kind =>
  action === 'send' || action === 'command' || action === 'sequence' || action === 'multi' ? action : 'shell';

/** Actions a sequence's step can be. */
export const STEP_ACTIONS = (id: string) => id !== 'switch' && id !== 'sequence' && id !== 'multi';

/** Super on its own and Alt+F1 open Apps, Alt+Tab switches windows, Super
 * and the arrows snap and maximize, Super+W shows all windows (as KDE's),
 * Ctrl+Super and the arrows go to the next desktop (as Windows'), Print
 * Super+G opens the panel over a game (as Windows'), Print
 * Screen takes a screenshot and Alt+Print Screen one of the window,
 * as on other desktops; and Alt+` too, as
 * browsers keep Alt+Tab (where the browser or the system keeps a key, it
 * never gets here). */
const DEFAULTS: Binding[] = [
  { keys: 'Super', action: 'apps' },
  { keys: 'Alt+F1', action: 'apps' },
  { keys: 'Alt+Backquote', action: 'switch' },
  { keys: 'Alt+Tab', action: 'switch' },
  { keys: 'Super+ArrowLeft', action: 'tile-left' },
  { keys: 'Super+ArrowRight', action: 'tile-right' },
  { keys: 'Super+ArrowUp', action: 'maximize' },
  { keys: 'Super+KeyW', action: 'overview' },
  { keys: 'Super+KeyG', action: 'games' },
  { keys: 'PrintScreen', action: 'screenshot' },
  { keys: 'Alt+PrintScreen', action: 'screenshot-window' },
  { keys: 'Ctrl+Super+ArrowLeft', action: 'desk-prev' },
  { keys: 'Ctrl+Super+ArrowRight', action: 'desk-next' },
];

/** The default shortcuts that came just before browsers kept a record of
 * which ones their own list had been offered: a list without that record
 * can't have them. Nothing new goes here; the record covers it. */
const BEFORE_THE_RECORD = ['screenshot', 'screenshot-window'];

/** `ownTab`: in a window's own tab every key is the app's, but for the
 * panel over it. */
export function installShortcuts(ownTab: boolean) {
  shortcuts.define(ownTab ? ACTIONS.filter((a) => a.id === 'games') : ACTIONS, DEFAULTS, BEFORE_THE_RECORD);
}

/** Keys the browser or the system usually keeps: they reach the page only
 * in full screen (Chromium's keyboard lock), or in the kiosk. */
export const KEPT_BY_BROWSER = new Set([
  'Alt+Tab', 'Alt+Shift+Tab', 'Super', 'Super+Tab', 'Alt+F4', 'Ctrl+KeyW', 'Ctrl+KeyT', 'Ctrl+KeyN', 'Ctrl+Shift+KeyT', 'Ctrl+Shift+KeyN',
  'Ctrl+Tab', 'Ctrl+Shift+Tab', 'Ctrl+KeyQ', 'Ctrl+PageUp', 'Ctrl+PageDown', 'Alt+Space', 'Ctrl+Space', 'F11',
  'Super+ArrowLeft', 'Super+ArrowRight', 'Super+ArrowUp', 'Super+KeyW', 'Super+KeyG', 'Ctrl+Super+ArrowLeft', 'Ctrl+Super+ArrowRight',
  'PrintScreen', 'Alt+PrintScreen',
]);
