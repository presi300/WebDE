// The browser's full screen. A page can ask for it (and then also gets the
// keyboard's reserved keys), except while its own tab is shared: Chromium
// then makes it "full screen" inside the tab only, in the shared picture's
// size. The browser's own full screen (F11) still works, but only from the
// keyboard.

import { kiosk } from './kiosk';
import { isMac } from './session/keys';
import { sharesThisTab } from './session/screens';
import { toasts } from './store';

/** The hint to press F11 stays this long, in ms, and F11 is the browser's as
 * long. */
const HINT = 10_000;

const browserFull = () => matchMedia('(display-mode: fullscreen)').matches;

/** Whether the page fills the screen. (F11's full screen only counts while
 * there's no other: the page's own has more keys.) */
export const isFullscreen = () => !!document.fullscreenElement || (sharesThisTab() && browserFull());

/** Ask for full screen, from a click or key press. Says whether it came. */
export async function enterFullscreen(): Promise<boolean> {
  if (document.fullscreenElement) return true;
  if (sharesThisTab() || !document.documentElement.requestFullscreen) return false;
  return document.documentElement.requestFullscreen().then(() => true, () => false);
}

/** The "Full screen" button. */
export async function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else if (sharesThisTab()) hintBrowserFullscreen();
  else if (!await enterFullscreen()) toasts.show('This browser doesn’t allow full screen here.', 5000, 'critical');
}

let stopWaiting = () => {};

/** Say which key does it while the tab is shared, and leave that key to the
 * browser the next time: otherwise it goes to the app in front. */
export function hintBrowserFullscreen() {
  if (kiosk) return; // always full screen
  const key = isMac ? 'Control+Command+F' : 'F11';
  toasts.show(`While you share this tab, use the browser’s own full screen. Press ${key} to ${browserFull() ? 'leave' : 'enter'} it.`, HINT);
  stopWaiting();
  const pressed = (e: KeyboardEvent) => {
    // (What the key means, not where it is: the browser goes by that too.)
    if (isMac ? !(e.key.toLowerCase() === 'f' && e.ctrlKey && e.metaKey) : e.key !== 'F11') return;
    e.stopImmediatePropagation(); // (and no preventDefault)
    stopWaiting();
  };
  const timer = setTimeout(() => stopWaiting(), HINT);
  stopWaiting = () => { clearTimeout(timer); window.removeEventListener('keydown', pressed, true); };
  window.addEventListener('keydown', pressed, true);
}
