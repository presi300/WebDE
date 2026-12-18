import { beforeEach, describe, expect, test, vi } from 'vitest';
import { addShortcuts, parseShortcuts, runsCommands, shortcutsFile } from './shortcutFile';
import { shortcuts, type Binding } from './shortcuts';

const actions = ['switch', 'menu', 'shot', 'sequence', 'multi', 'command'].map((id) => ({ id, label: id, takesCommand: id === 'command', run: vi.fn() }));
const defaults: Binding[] = [{ keys: 'Alt+Tab', action: 'switch' }, { keys: 'Super', action: 'menu' }];
const command: Binding = { keys: 'F2', action: 'command', command: 'foot' };
const sequence: Binding = { keys: 'F3', action: 'sequence', name: 'Both', notify: 'Ran', steps: [{ action: 'wait', ms: 100 }, { action: 'command', command: 'foot' }] };
const file = (list: unknown, more = {}) => JSON.stringify({ webde: 'shortcuts', version: 1, shortcuts: list, ...more });

beforeEach(() => {
  localStorage.clear();
  shortcuts.define(actions, defaults);
});

describe('a shortcuts file', () => {
  test('gives back what was exported', () => {
    shortcuts.set([command, sequence]);
    const text = shortcutsFile();
    shortcuts.reset();
    expect(parseShortcuts(text)).toEqual({ list: [command, sequence], offered: ['Alt+Tab switch', 'Super menu'], unknown: 0 });
  });

  test('from an older WebDE gets the defaults added since', () => {
    shortcuts.set([command]);
    const { list, offered } = parseShortcuts(shortcutsFile())!;
    const shot = { keys: 'PrintScreen', action: 'shot' };
    shortcuts.reset();
    shortcuts.define(actions, [...defaults, shot]);
    shortcuts.set(list, offered);
    expect(shortcuts.bindings).toEqual([command, shot]);
  });

  test('keeps only what is known, and counts the rest', () => {
    const got = parseShortcuts(file([{ ...command, name: 3, extra: 'x' }, { keys: 'F4', action: 'teleport' }, null, { keys: 'F5', action: 'sequence', steps: [null, { action: 'wait', ms: 'long' }] }]));
    expect(got).toEqual({ list: [command, { keys: 'F5', action: 'sequence', steps: [{ action: 'wait' }] }], offered: undefined, unknown: 2 });
  });

  test.each(['', 'not JSON', 'null', '[]', '{"shortcuts":[]}', file('no list'), file([], { version: 2 })])('%s is not one', (text) => {
    expect(parseShortcuts(text)).toBeNull();
  });
});

describe('adding shortcuts', () => {
  test('leaves out the same ones, and those whose keys are taken', () => {
    expect(addShortcuts([...defaults, command, { keys: 'Super', action: 'switch' }])).toEqual({ added: 1, taken: 1 });
    expect(shortcuts.bindings).toEqual([...defaults, command]);
  });

  test('a multibind comes with the others on its keys', () => {
    const both: Binding[] = [{ ...command, keys: 'F6' }, { keys: 'F6', action: 'multi', id: 'a' }];
    expect(addShortcuts(both)).toEqual({ added: 2, taken: 0 });
  });

  test('with nothing new, the list stays unchanged', () => {
    expect(addShortcuts(defaults)).toEqual({ added: 0, taken: 0 });
    expect(shortcuts.changedHere).toBe(false);
  });
});

test('a command counts in a step too', () => {
  expect([defaults[0], command, sequence].map(runsCommands)).toEqual([false, true, true]);
});
