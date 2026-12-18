// Keeps the shell's own files (the page, and /assets/), so that WebDE opened
// as an app says the server can't be reached instead of showing the
// browser's error page. Everything else (the API, sessions' streams, logins)
// goes to the server as if this weren't here.

const CACHE = 'webde-shell';

/** The newest page, kept; the files of an older one are dropped. */
async function keepPage(page) {
  const cache = await caches.open(CACHE);
  const before = await cache.match('/');
  const text = await page.clone().text();
  if (before && (await before.text()) === text) return text;
  await caches.delete(CACHE);
  await (await caches.open(CACHE)).put('/', page);
  return text;
}

/** The page: always the server's, the kept one only when it doesn't answer. */
async function page(request) {
  let answer;
  try {
    answer = await fetch(request);
  } catch (error) {
    const kept = await (await caches.open(CACHE)).match('/');
    if (kept) return kept;
    throw error;
  }
  // (Not a login page a proxy sent the browser to.)
  if (answer.ok && answer.type === 'basic' && !answer.redirected) await keepPage(answer.clone()).catch(() => {});
  return answer;
}

/** A built file: its name changes with its contents, so a kept one is right. */
async function asset(request) {
  const cache = await caches.open(CACHE);
  const kept = await cache.match(request);
  if (kept) return kept;
  const answer = await fetch(request);
  if (answer.ok) await cache.put(request, answer.clone()).catch(() => {});
  return answer;
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  // The page that installs this was loaded without it: fetch its files.
  event.waitUntil((async () => {
    const text = await keepPage(await fetch('/', { cache: 'no-cache' }));
    const files = [...new Set(text.match(/\/assets\/[\w.-]+/g) ?? [])];
    await (await caches.open(CACHE)).addAll(files);
  })());
});

self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const { request } = event, url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (request.mode === 'navigate' && url.pathname === '/') event.respondWith(page(request));
  else if (url.pathname.startsWith('/assets/')) event.respondWith(asset(request));
});
