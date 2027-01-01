// The shell's settings between this page and the server: what it takes over
// from there, and when. (The server is a stand-in.)
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { api, applyPatch } from '@webde/client';
import { shell, type Launcher } from './config';

type Saved = Record<string, unknown>;

let user: Saved = {};
let at = 0;
const app = (id: string): Launcher => ({ id, name: id, cmd: id, icon: id });
const pin = (id: string) => shell.update((c) => ({ ...c, pinned: [...c.pinned, app(id)] }));
const pinned = (c: unknown) => (c as { pinned: Launcher[] }).pinned.map((p) => p.id);
const answer = () => structuredClone({ defaults: {}, user, saved: String(at) });
/** Another browser saves. */
const elsewhere = (change: Saved) => { user = applyPatch(user, change) as Saved; at += 1; };

// (Errors are sent to the server too.)
vi.stubGlobal('fetch', async () => new Response('{}'));
const get = vi.spyOn(api, 'shell');
vi.spyOn(api, 'changeShell').mockImplementation(async (change) => {
  elsewhere(change as Saved);
  return { ok: true, ...answer() };
});

beforeEach(async () => {
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  get.mockImplementation(async () => answer());
  elsewhere({ pinned: [app('one')] });
  await shell.load();
  await vi.advanceTimersByTimeAsync(60_000);
  get.mockClear();
});

afterEach(() => { vi.useRealTimers(); });

test('an answer from before this page’s own change doesn’t undo it', async () => {
  let arrive = () => {};
  const old = answer();
  get.mockImplementationOnce(() => new Promise((done) => { arrive = () => done(old); }));
  shell.follow('another time');
  pin('two');
  await vi.advanceTimersByTimeAsync(1000);
  expect(pinned(user)).toEqual(['one', 'two']);
  arrive();
  await vi.advanceTimersByTimeAsync(0);
  expect(pinned(shell.config), 'still there').toEqual(['one', 'two']);
  pin('three');
  await vi.advanceTimersByTimeAsync(5000);
  expect(pinned(user), 'and not lost on the server').toEqual(['one', 'two', 'three']);
});

test('hearing of the time before its own save asks for nothing', async () => {
  const before = String(at);
  shell.follow(before);
  pin('two');
  await vi.advanceTimersByTimeAsync(1000);
  shell.follow(before);
  shell.follow(before);
  await vi.advanceTimersByTimeAsync(1000);
  expect(get).not.toHaveBeenCalled();
});

test('another page’s change is asked for again when that fails', async () => {
  elsewhere({ theme: { mode: 'light' } });
  get.mockRejectedValueOnce(new Error('no network'));
  shell.follow(String(at));
  await vi.advanceTimersByTimeAsync(0);
  expect(shell.config.theme.mode).not.toBe('light');
  await vi.advanceTimersByTimeAsync(5000);
  expect(shell.config.theme.mode).toBe('light');
  await vi.advanceTimersByTimeAsync(60_000);
  expect(get, 'and then no more').toHaveBeenCalledTimes(2);
});
