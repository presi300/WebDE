// What's likely wanted next, loaded while nothing else is: over a slow
// connection, Settings and the app menu took a second or more to open.

import { manager } from '@webde/client';
import { loadApps } from '../components/bar/apps';

/** Only once the desktop has been there for this long (ms): its pictures go
 * first. */
const SETTLED = 3000;

/** Not where the browser is to save data. */
const saving = () => !!(navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;

export function loadAhead() {
  if (saving()) return;
  const stop = manager.subscribe(() => {
    if (manager.active?.status !== 'open') return;
    stop();
    setTimeout(async () => {
      await loadApps();
      // (Without it, it's loaded when it's opened.)
      await import('../components/settings/Settings').catch(() => {});
    }, SETTLED);
  });
}
