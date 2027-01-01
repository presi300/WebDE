// What's asked for ahead goes to the first who wants it, once.

import { afterEach, expect, test, vi } from 'vitest';
import { api, askAhead, forgetAhead } from './api';

let asked: string[] = [];
/** A server that answers with how many requests it got (`status`: how). */
function server(status = 200) {
  asked = [];
  vi.stubGlobal('fetch', async (url: string) => {
    asked.push(url);
    return new Response(JSON.stringify({ n: asked.length }), { status });
  });
}
afterEach(() => { forgetAhead(); vi.unstubAllGlobals(); });

test('an answer asked for ahead is used once', async () => {
  server();
  askAhead('config');
  expect(asked).toEqual(['/api/config']);
  expect(await api.config()).toEqual({ n: 1 });
  expect(await api.config()).toEqual({ n: 2 });
});

test('a refusal is asked for again, and nothing old is used after a change', async () => {
  server(401);
  askAhead('config');
  await expect(api.config()).rejects.toThrow();
  expect(asked.length).toBe(2);
  server();
  askAhead('config');
  await api.active();
  expect(await api.config()).toEqual({ n: 3 });
});

test('who gives up waiting isn’t kept by it', async () => {
  vi.stubGlobal('fetch', () => new Promise(() => {}));
  askAhead('sessions');
  await expect(api.sessions(AbortSignal.timeout(20))).rejects.toThrow();
  askAhead('sessions');
  await expect(api.sessions(AbortSignal.abort())).rejects.toThrow();
});
