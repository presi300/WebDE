import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { EVDEV } from './evdev';

/** The module as it is on a Mac or elsewhere: it looks once, when loaded. */
async function keysOn(platform: 'MacIntel' | 'Linux x86_64') {
  vi.resetModules();
  vi.stubGlobal('navigator', { platform, userAgent: '', maxTouchPoints: 0 });
  return import('./keys');
}

const press = (code: string, held: KeyboardEventInit = {}) => new KeyboardEvent('keydown', { code, ...held });

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe('on a Mac', () => {
  test('Command is sent as Ctrl', async () => {
    const keys = await keysOn('MacIntel');
    expect(keys.sentCode(EVDEV.MetaLeft)).toBe(EVDEV.ControlLeft);
    expect(keys.sentCode(EVDEV.KeyA)).toBe(EVDEV.KeyA);
  });

  test('Command stays Super when this browser says so', async () => {
    const keys = await keysOn('MacIntel');
    keys.keyPrefs.set({ cmd: 'super' });
    expect(keys.sentCode(EVDEV.MetaLeft)).toBe(EVDEV.MetaLeft);
    expect(keys.macShortcut(press('ArrowLeft', { metaKey: true }))).toBeNull();
  });

  test('Command and Option with the arrows move by line and word', async () => {
    const { macShortcut } = await keysOn('MacIntel');
    expect(macShortcut(press('ArrowLeft', { metaKey: true }))).toEqual({ mods: [], keys: [EVDEV.Home], lift: 'cmd' });
    expect(macShortcut(press('ArrowLeft', { altKey: true }))).toEqual({ mods: [EVDEV.ControlLeft], keys: [EVDEV.ArrowLeft], lift: 'alt' });
  });

  test('Command+Backspace deletes to the start of the line', async () => {
    const { macShortcut } = await keysOn('MacIntel');
    expect(macShortcut(press('Backspace', { metaKey: true })))
      .toEqual({ mods: [EVDEV.ShiftLeft], keys: [EVDEV.Home, EVDEV.Backspace], lift: 'cmd' });
  });

  test('Command+C copies in a terminal instead of interrupting', async () => {
    const { macShortcut } = await keysOn('MacIntel');
    const copy = press('KeyC', { metaKey: true });
    expect(macShortcut(copy, 'foot')).toEqual({ mods: [EVDEV.ControlLeft, EVDEV.ShiftLeft], keys: [EVDEV.KeyC], lift: 'cmd' });
    expect(macShortcut(copy, 'org.gnome.TextEditor')).toBeNull();
  });
});

test('elsewhere the keys are sent as they are', async () => {
  const keys = await keysOn('Linux x86_64');
  expect(keys.sentCode(EVDEV.MetaLeft)).toBe(EVDEV.MetaLeft);
  expect(keys.macShortcut(press('ArrowLeft', { altKey: true }))).toBeNull();
});

test('isTerminal knows terminals by their whole id', async () => {
  const { isTerminal } = await keysOn('Linux x86_64');
  expect(['foot', 'org.gnome.Ptyxis', 'XTerm'].every(isTerminal)).toBe(true);
  expect([undefined, 'footnotes', 'steam'].some(isTerminal)).toBe(false);
});
