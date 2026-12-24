// Logging out of the login WebDE is the desktop of (the kiosk's, or one
// started from the login screen).

import { api, toasts } from '@webde/client';
import { confirmDialog } from '../components/ui';

/** End the login, after asking. */
export async function logOut() {
  if (!(await confirmDialog('Log out?', 'All your sessions and their apps close, and the login screen appears.', 'Log out', true))) return;
  try {
    await api.logout();
  } catch (e: any) {
    toasts.show(`Couldn’t log out: ${e.message || e}`, 5000, 'critical');
  }
}
