import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { canBeAppShortcut, comboOf, fromXdgTrigger, keyCodes, keyNames, shortcuts } from './shortcuts';

const press = (code: string, held: KeyboardEventInit = {}) => new KeyboardEvent('keydown', { code, ...held });

describe('comboOf', () => {
  test.each([
    ['KeyT', {}, 'KeyT'],
    ['KeyT', { shiftKey: true, ctrlKey: true }, 'Ctrl+Shift+KeyT'],
    ['F1', { metaKey: true, altKey: true }, 'Alt+Super+F1'],
  ])('%s with %o is %s', (code, held, combo) => expect(comboOf(press(code, held))).toBe(combo));

  test('a modifier alone gives the modifiers held, itself included', () => {
    expect(comboOf(press('MetaLeft'))).toBe('Super');
    expect(comboOf(press('AltRight', { altKey: true, ctrlKey: true }))).toBe('Ctrl+Alt');
  });
});

test.each([
  ['Alt+Backquote', ['Alt', '`']],
  ['Ctrl+Shift+KeyM', ['Ctrl', 'Shift', 'M']],
  ['Super+Digit1', ['Super', '1']],
  ['Numpad5', ['Num 5']],
  ['F11', ['F11']],
  ['', []],
])('keyNames: %s reads %j', (keys, names) => expect(keyNames(keys)).toEqual(names));

test('keyCodes gives the keys to press', () => {
  expect(keyCodes('Ctrl+Shift+KeyM')).toEqual(['ControlLeft', 'ShiftLeft', 'KeyM']);
  expect(keyCodes('')).toEqual([]);
});

describe('fromXdgTrigger', () => {
  test.each([
    ['CTRL+ALT+t', 'Ctrl+Alt+KeyT'],
    ['LOGO+F1', 'Super+F1'],
    ['SHIFT+CTRL+Page_Up', 'Ctrl+Shift+PageUp'],
    [' ctrl + 5 ', 'Ctrl+Digit5'],
    ['NUM+KP_Enter', 'NumpadEnter'],
  ])('%s is %s', (trigger, keys) => expect(fromXdgTrigger(trigger)).toBe(keys));

  test.each(['', 'HYPER+a', 'CTRL+XF86Mystery', 'F25'])('"%s" cannot be had', (trigger) => {
    expect(fromXdgTrigger(trigger)).toBe('');
  });
});

test("an app's shortcut needs a key besides the modifiers", () => {
  expect(canBeAppShortcut('Ctrl+KeyA')).toBe(true);
  expect(canBeAppShortcut('Ctrl+Alt')).toBe(false);
  expect(canBeAppShortcut('')).toBe(false);
});

describe('which action the keys run', () => {
  const defaults = [{ keys: 'Alt+Tab', action: 'switch' }, { keys: 'Super', action: 'menu' }];

  beforeEach(() => {
    localStorage.clear();
    shortcuts.define([
      { id: 'switch', label: 'Switch windows', reversible: true, run: vi.fn() },
      { id: 'menu', label: 'Apps', run: vi.fn() },
    ], defaults);
  });

  test('exactly the keys of a binding', () => {
    expect(shortcuts.match(press('Tab', { altKey: true }))).toEqual({ action: 'switch', reverse: false });
    expect(shortcuts.match(press('Tab', { altKey: true, ctrlKey: true }))).toBeNull();
  });

  test('Shift runs a reversible action backwards, and only those', () => {
    expect(shortcuts.match(press('Tab', { altKey: true, shiftKey: true }))).toEqual({ action: 'switch', reverse: true });
    expect(shortcuts.match(press('MetaLeft', { shiftKey: true }))).toBeNull();
  });

  test('a binding with Shift in it comes before the backwards one', () => {
    shortcuts.set([...defaults, { keys: 'Alt+Shift+Tab', action: 'menu' }]);
    expect(shortcuts.match(press('Tab', { altKey: true, shiftKey: true }))).toEqual({ action: 'menu', reverse: false });
  });

  test("this browser's keys replace the defaults until reset", () => {
    shortcuts.set([{ keys: 'F1', action: 'menu' }]);
    expect(shortcuts.changedHere).toBe(true);
    expect(shortcuts.match(press('Tab', { altKey: true }))).toBeNull();
    shortcuts.reset();
    expect(shortcuts.bindings).toEqual(defaults);
  });

  test('broken saved keys are left out', () => {
    localStorage.setItem('webde.shortcuts', JSON.stringify([{ keys: 'F1', action: 'menu' }, null, { keys: 3 }]));
    expect(shortcuts.bindings).toEqual([{ keys: 'F1', action: 'menu' }]);
    localStorage.setItem('webde.shortcuts', 'not JSON');
    expect(shortcuts.bindings).toEqual(defaults);
  });
});

describe('a changed list, when the shell gains defaults', () => {
  const run = vi.fn();
  const actions = ['switch', 'menu', 'shot', 'shot-window'].map((id) => ({ id, label: id, run }));
  const old = [{ keys: 'Alt+Tab', action: 'switch' }, { keys: 'Super', action: 'menu' }];
  const shot = { keys: 'PrintScreen', action: 'shot' }, shotWindow = { keys: 'Alt+PrintScreen', action: 'shot-window' };
  const mine = { keys: 'F1', action: 'menu' };

  beforeEach(() => {
    localStorage.clear();
    shortcuts.define(actions, old);
  });

  test('gets them, once, and keeps its own', () => {
    shortcuts.set([mine]);
    shortcuts.define(actions, [...old, shot]);
    expect(shortcuts.bindings, 'the ones removed stay removed').toEqual([mine, shot]);
    shortcuts.set([mine]);
    shortcuts.define(actions, [...old, shot]);
    expect(shortcuts.bindings).toEqual([mine]);
  });

  test('not where its keys or its action are taken', () => {
    const taken = [{ keys: 'PrintScreen', action: 'menu' }, { keys: 'F2', action: 'shot-window' }];
    shortcuts.set(taken);
    shortcuts.define(actions, [...old, shot, shotWindow]);
    expect(shortcuts.bindings).toEqual(taken);
  });

  test('one with two new keys gets both', () => {
    shortcuts.set([mine]);
    const also = { keys: 'F9', action: 'shot' };
    shortcuts.define(actions, [...old, shot, also]);
    expect(shortcuts.bindings).toEqual([mine, shot, also]);
  });

  test('from before what was offered was kept: only those said to be unseen', () => {
    localStorage.setItem('webde.shortcuts', JSON.stringify([mine]));
    shortcuts.define(actions, [...old, shot], ['shot']);
    expect(shortcuts.bindings).toEqual([mine, shot]);
  });

  test('an unchanged one stays unchanged', () => {
    shortcuts.define(actions, [...old, shot], ['shot']);
    expect(shortcuts.changedHere).toBe(false);
    expect(shortcuts.bindings).toEqual([...old, shot]);
  });
});

// Firefox on a Mac says AltGraph is held while Option is.
describe('keys pressed with what the browser calls AltGr', () => {
  afterEach(() => vi.unstubAllGlobals());
  test.each([['MacIntel', 1], ['Linux x86_64', 0]])('on %s run a shortcut with Alt %i times', async (platform, times) => {
    vi.resetModules();
    vi.stubGlobal('navigator', { platform, userAgent: '', maxTouchPoints: 0 });
    localStorage.clear();
    const { shortcuts, installShortcuts } = await import('./shortcuts');
    const run = vi.fn();
    shortcuts.define([{ id: 'switch', label: 'Switch windows', run }], [{ keys: 'Alt+Backquote', action: 'switch' }]);
    installShortcuts();
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Backquote', altKey: true, modifierAltGraph: true }));
    expect(run).toHaveBeenCalledTimes(times);
  });
});

describe('keys held down', () => {
  afterEach(() => vi.unstubAllGlobals());

  test('run an action once, unless it repeats', async () => {
    vi.resetModules();
    localStorage.clear();
    const { shortcuts, installShortcuts } = await import('./shortcuts');
    const once = vi.fn(), again = vi.fn(), all = vi.fn();
    shortcuts.define([
      { id: 'maximize', label: 'Maximize', run: once },
      { id: 'next', label: 'Next desktop', repeats: true, run: again },
      { id: 'multi', label: 'Multibind', sharesKeys: true, run: all },
    ], [{ keys: 'Super+KeyM', action: 'maximize' }, { keys: 'Super+KeyN', action: 'next' }, { keys: 'Super+KeyO', action: 'multi' }]);
    installShortcuts();
    const hold = (code: string) => [false, true, true].map((repeat) => {
      const e = new KeyboardEvent('keydown', { code, metaKey: true, repeat, cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    });
    expect(hold('KeyM'), 'apps get none of it').toEqual([true, true, true]);
    expect(once).toHaveBeenCalledTimes(1);
    hold('KeyN');
    expect(again).toHaveBeenCalledTimes(3);
    hold('KeyO');
    expect(all).toHaveBeenCalledTimes(1);
  });
});
