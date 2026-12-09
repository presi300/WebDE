// WebDE shown on the machine itself: the login screen's "WebDE" session
// opens it full-screen in a browser kiosk (`?kiosk` in the address).

import { api } from '../api';
import { confirmDialog } from '../components/ui';
import { toasts } from '../store';

export const kiosk = new URLSearchParams(location.search).has('kiosk');

/** Everything runs on this machine, controllers included (games see them
 * directly; forwarding them would show each twice). */
export const forwardControllers = !kiosk;

/** In the kiosk: full screen (the page's, so the keyboard can be locked:
 * otherwise Ctrl+W meant for an app closes the kiosk and ends the login)
 * at the first click or key, as browsers want a gesture for it. */
export function installKiosk() {
  if (!kiosk) return;
  const go = () => {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
  };
  window.addEventListener('pointerdown', go, true);
  window.addEventListener('keydown', go, true);
}

/** End the login WebDE is the desktop of. */
export async function logOut() {
  if (!(await confirmDialog('Log out?', 'All apps in your sessions close, and the login screen comes back.', 'Log out', true))) return;
  try {
    await api.logout();
  } catch (e: any) {
    toasts.show(`couldn't log out: ${e.message || e}`, 5000);
  }
}
