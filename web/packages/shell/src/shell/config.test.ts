import { expect, test } from 'vitest';
import { applyPatch } from '@webde/client';
import { changesOf, DEFAULT_CONFIG, savePatch, usedBeforeTour, type ShellConfig } from './config';

test('only what was saved without a word about the tour is from before it', () => {
  expect(usedBeforeTour({}, null), 'someone new').toBe(false);
  expect(usedBeforeTour({ saver: { minutes: 9 } }, null), 'settings on the server').toBe(true);
  expect(usedBeforeTour({}, { version: 5 }), 'all defaults, but used in this browser').toBe(true);
  expect(usedBeforeTour({}, { version: 5, tour: { desktop: false } }), 'new, and reloaded').toBe(false);
  expect(usedBeforeTour({ tour: { desktop: true } }, { version: 5 }), 'seen on another device: the phone’s is still due').toBe(false);
});

const config = (theme: Partial<ShellConfig['theme']>): ShellConfig => ({ ...DEFAULT_CONFIG, theme: { ...DEFAULT_CONFIG.theme, ...theme } });
const saves = (saved: Record<string, unknown>, c: ShellConfig) => savePatch(saved, changesOf(c, DEFAULT_CONFIG));

test('only what changed is saved, and what’s back to the default goes', () => {
  expect(saves({}, config({ mode: 'light' }))).toEqual({ theme: { mode: 'light' } });
  expect(saves({ theme: { mode: 'light', radius: 2 } }, config({ radius: 2 }))).toEqual({ theme: { mode: null } });
  expect(saves({ theme: { mode: 'light' } }, config({ mode: 'light' }))).toEqual({});
});

test('a colour scheme is saved whole, never mixed with another page’s', () => {
  const colors = (c: string) => Array.from({ length: 16 }, () => c);
  const was = { theme: { scheme: { name: 'A', colors: colors('#111111') } } };
  const other = { theme: { scheme: { name: 'B', colors: colors('#222222') } } };
  const mine = { name: 'A', colors: colors('#333333') };
  expect(applyPatch(other, saves(was, config({ scheme: mine }))), 'though its name didn’t change here').toEqual({ theme: { scheme: mine } });
});
