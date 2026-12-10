// The default shell's keyboard shortcuts: what each action does, and the
// keys it has until changed in Settings → Displays & input. The library's
// registry catches the keys (see @webde/client's `shortcuts`).

import { launch, manager, shortcuts, type Binding, type ShellAction } from '@webde/client';
import { toggleLauncher } from '../components/bar/launcher';
import { switchWindows } from '../components/WindowSwitcher';
import { logOut } from './logout';

/** The window in front in this tab, if any. */
const focused = () => {
  const s = manager.active;
  const w = s && s.focusedId !== null ? s.wins.get(s.focusedId) : undefined;
  return s && w ? { s, w } : null;
};

const ACTIONS: ShellAction[] = [
  { id: 'apps', label: 'Open Apps', run: () => toggleLauncher() },
  { id: 'switch', label: 'Switch windows', reversible: true, run: switchWindows },
  { id: 'close', label: 'Close the window', run: () => { const f = focused(); if (f) f.s.close(f.w); } },
  { id: 'maximize', label: 'Maximize or restore the window', run: () => { const f = focused(); if (f) f.s.maximize(f.w, !f.w.maximized); } },
  { id: 'minimize', label: 'Minimize the window', run: () => { const f = focused(); if (f) f.s.minimize(f.w, true); } },
  { id: 'fullscreen', label: 'Full screen for the window', run: () => { const f = focused(); if (f) f.s.setFullscreen(f.w, !f.w.fullscreen); } },
  { id: 'command', label: 'Run a command', takesCommand: true, run: ({ command }) => { if (command?.trim()) launch(manager.active, command.trim()); } },
  { id: 'logout', label: 'Log out', run: () => { if (manager.canLogout) logOut(); } },
];

/** Super on its own and Alt+F1 open Apps, Alt+Tab switches windows, as on
 * other desktops; and Alt+` too, as browsers keep Alt+Tab (where the
 * browser or the system keeps a key, it never gets here). */
const DEFAULTS: Binding[] = [
  { keys: 'Super', action: 'apps' },
  { keys: 'Alt+F1', action: 'apps' },
  { keys: 'Alt+Backquote', action: 'switch' },
  { keys: 'Alt+Tab', action: 'switch' },
];

export function installShortcuts() {
  shortcuts.define(ACTIONS, DEFAULTS);
}

/** Keys the browser or the system usually keeps: they reach the page only
 * in full screen (Chromium's keyboard lock), or on this machine's screen. */
export const KEPT_BY_BROWSER = new Set([
  'Alt+Tab', 'Alt+Shift+Tab', 'Super', 'Super+Tab', 'Alt+F4', 'Ctrl+KeyW', 'Ctrl+KeyT', 'Ctrl+KeyN', 'Ctrl+Shift+KeyT', 'Ctrl+Shift+KeyN',
  'Ctrl+Tab', 'Ctrl+Shift+Tab', 'Ctrl+KeyQ', 'Ctrl+PageUp', 'Ctrl+PageDown', 'Alt+Space', 'Ctrl+Space', 'F11',
]);
