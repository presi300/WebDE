// A window in a browser tab of its own. Its page's address names the session
// and the window; the page connects for that window only (see
// docs/reference/wire-protocol.md), and the desktop's page goes on beside it.

import { toasts } from '../store';

/** The window this page is for, if it's a window's own tab. */
export const ownTab: { session: string; window: number } | null = (() => {
  const q = new URLSearchParams(location.search);
  const session = q.get('session'), window = Number(q.get('window'));
  return session && window > 0 ? { session, window } : null;
})();

const address = (session: string, window: number) => `${location.pathname}?session=${encodeURIComponent(session)}&window=${window}`;
/** What the browser knows the tab by, so it's found again. */
const nameOf = (session: string, window: number) => `webde-${session}-${window}`;

/** Go to a window's own tab, or open it. Browsers allow it only right after a
 * click or a key. A tab that's on another device (or that this browser has
 * lost track of) is replaced by one here. */
export function goToOwnTab(session: string, window: number) {
  // (Without an address, a tab that's there stays as it is.)
  const tab = globalThis.open('', nameOf(session, window));
  if (!tab) {
    toasts.show('The browser blocked the new tab. Allow pop-ups for WebDE in the browser’s settings and try again.', 8000, 'warning');
    return;
  }
  if (tab.location.href === 'about:blank') tab.location.replace(address(session, window));
  tab.focus();
}

/** This tab is for another window now: a reload asks for that one, and the
 * desktop finds it by its name. */
export function becomeOwnTabOf(session: string, window: number) {
  self.name = nameOf(session, window);
  history.replaceState(null, '', address(session, window));
}
