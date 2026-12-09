/** Errors in the page go to WebDE's log too (Settings → About → Logs), not
 * only to the browser's console, where nobody looks. */

let windowStart = 0;
let sent = 0;

/** Log an error from `source` (a part of the page): console and server. */
export function reportError(source: string, e: unknown, stack = '') {
  const err = e instanceof Error ? e : null;
  const msg = err ? `${err.name}: ${err.message}` : String((e as { message?: unknown })?.message ?? e);
  console.warn(`[webde] ${source}:`, e);
  // A few a minute at most: an error repeating every frame would flood it.
  const now = Date.now();
  if (now - windowStart > 60_000) { windowStart = now; sent = 0; }
  if (++sent > 10) return;
  fetch('/api/client-log', {
    method: 'POST',
    headers: { 'X-WebDE': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ source, msg, stack: err?.stack || stack }),
  }).catch(() => { /* the server is unreachable: the console has it */ });
}

/** Uncaught errors and rejected promises anywhere in the page. */
export function installErrorReporting() {
  window.addEventListener('error', (ev) => {
    if (ev.error || ev.message) reportError('page', ev.error || ev.message);
  });
  window.addEventListener('unhandledrejection', (ev) => reportError('page (promise)', ev.reason));
}
