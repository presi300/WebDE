// The version of what this library and the server say to each other: the
// HTTP API and the session's wire protocol (docs/reference/http-api.md). The same
// number as the server's (src/web.rs, PROTOCOL): raised only for a change
// that breaks something existing, not for additions.

import { reportError } from './log';
import { toasts } from './store';

export const PROTOCOL = 1;

/** Check what the server or a session said (sessions from before versions
 * were reported send none: they speak 1). `update` says how to update it
 * when it's the older one. */
export function checkProtocol(who: string, theirs: unknown, update: string) {
  const v = typeof theirs === 'number' ? theirs : 1;
  if (v === PROTOCOL) return true;
  const msg = v < PROTOCOL
    ? `${who} is older than this page and may not work correctly. To fix this, ${update}.`
    : `This page is older than ${who.charAt(0).toLowerCase() + who.slice(1)} and may not work correctly. To fix this, reload the page.`;
  reportError('protocol', `${msg} (Protocol ${v} there, ${PROTOCOL} here.)`);
  toasts.show(msg, 10000);
  return false;
}
