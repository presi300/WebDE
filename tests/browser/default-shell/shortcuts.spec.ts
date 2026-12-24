// Keyboard shortcuts: the list in Settings, adding each kind, and what they
// do when pressed.

import { existsSync, readFileSync } from 'node:fs';
import { expect, test } from '../support/test.ts';
import { ShortcutsPage } from '../support/shortcuts.ts';

test('lists the default ones', async ({ desktop }) => {
  const shortcuts = new ShortcutsPage(desktop);
  await shortcuts.open();
  const list = await shortcuts.list();
  expect(list.map(({ keys, title }) => `${keys}: ${title}`)).toEqual([
    'Super: Open the app menu',
    'Alt F1: Open the app menu',
    'Alt `: Switch windows',
    'Alt Tab: Switch windows',
    'Super ←: Snap the window to the left half',
    'Super →: Snap the window to the right half',
    'Super ↑: Maximize or restore the window',
    'Super W: Show all windows',
    'Super G: Open game settings and widgets',
    'Print Screen: Take a screenshot',
    'Alt Print Screen: Take a screenshot of the window',
    'Ctrl Super ←: Go to the desktop on the left',
    'Ctrl Super →: Go to the desktop on the right',
  ]);
  expect(new Set(list.map((row) => row.kind))).toEqual(new Set(['WebDE']));
  expect(list[3].note, 'browsers keep Alt+Tab').toContain('usually reserve');
});

test('warns when apps can’t ask for shortcuts, and says why', async ({ desktop }) => {
  const shortcuts = new ShortcutsPage(desktop);
  await shortcuts.open();
  const warning = shortcuts.root.locator('.sc-warning');
  await expect(warning).toHaveCount(0);
  await desktop.page.evaluate(() => {
    webde.manager.active!.appShortcutsProblem = 'dbus_off';
    webde.manager.active!.changed();
  });
  await expect(warning).toContainText('Session D-Bus is off');
});

test('the menu of kinds explains each', async ({ desktop }) => {
  const shortcuts = new ShortcutsPage(desktop);
  await shortcuts.open();
  await shortcuts.root.getByRole('button', { name: 'Add a shortcut' }).click();
  const items = desktop.page.locator('.sc-add .k-menu-item');
  await expect(items.filter({ hasText: 'From an app' }), 'apps add those themselves').toBeDisabled();
  const fits = await items.evaluateAll((all) => all.every((item, i) => item.scrollHeight <= item.clientHeight + 1
    && (i === 0 || item.getBoundingClientRect().top >= all[i - 1].getBoundingClientRect().bottom - 0.5)));
  expect(fits, 'their texts fit').toBe(true);
});

test('one is recorded by pressing it, works, and the defaults come back', async ({ desktop }) => {
  const shortcuts = new ShortcutsPage(desktop);
  const window = await desktop.openTerminal();
  await shortcuts.open();
  await shortcuts.add('WebDE action');
  const add = shortcuts.editor.getByRole('button', { name: 'Add', exact: true });
  await expect(add, 'nothing to add without keys').toBeDisabled();
  await shortcuts.record('Control+Shift+Meta+r');
  await expect.poll(() => shortcuts.recorded()).toBe('Ctrl Shift Super R');
  await shortcuts.record('Alt+m');
  await expect.poll(() => shortcuts.recorded()).toBe('Alt M');
  await shortcuts.editor.getByRole('combobox').selectOption('minimize');
  await shortcuts.finish(/^Add$/);
  expect((await shortcuts.kept())!.at(-1)).toEqual({ keys: 'Alt+KeyM', action: 'minimize' });
  expect((await shortcuts.list()).at(-1)).toMatchObject({ keys: 'Alt M', title: 'Minimize the window', kind: 'WebDE' });

  await window.focus();
  await desktop.page.keyboard.press('Alt+m');
  await window.expect({ minimized: true });

  await shortcuts.root.getByRole('button', { name: 'Reset to the default shortcuts' }).click();
  await expect.poll(() => shortcuts.kept()).toBeNull();
  await window.minimize(false);
  await window.focus();
  await desktop.page.keyboard.press('Alt+m');
  await desktop.page.waitForTimeout(300);
  await window.expect({ minimized: false }, 'the app gets Alt+M again');
});

test('every modifier at once works', async ({ desktop }) => {
  const window = await desktop.openTerminal();
  await new ShortcutsPage(desktop).keep({ keys: 'Ctrl+Alt+Shift+Super+KeyR', action: 'minimize' });
  await window.focus();
  await desktop.page.keyboard.press('Control+Alt+Shift+Meta+r');
  await window.expect({ minimized: true });
});

test('a sequence runs its steps in turn', async ({ desktop }) => {
  const shortcuts = new ShortcutsPage(desktop), { editor } = shortcuts;
  const window = await desktop.openTerminal();
  await shortcuts.open();
  await shortcuts.add('Sequence');
  await shortcuts.record('Alt+n');
  await editor.getByLabel('Name').fill('Wait, then minimize');
  const addStep = (name: string) => editor.locator('.sc-add-step').getByRole('button', { name }).click();
  await addStep('WebDE action');
  await editor.getByRole('combobox').selectOption('minimize');
  await addStep('Wait');
  await editor.locator('.sc-seconds input').fill('1');
  await expect(editor.locator('.sc-step')).toHaveCount(2);
  await editor.getByRole('button', { name: 'Move up' }).last().click();
  await shortcuts.finish(/^Add$/);
  expect((await shortcuts.kept())!.at(-1)).toEqual({
    keys: 'Alt+KeyN', action: 'sequence', name: 'Wait, then minimize', steps: [{ action: 'wait', ms: 1000 }, { action: 'minimize' }],
  });

  await window.focus();
  await desktop.page.keyboard.press('Alt+n');
  expect((await window.state())!.minimized, 'it waits first').toBe(false);
  await window.expect({ minimized: true });
});

test('a multibind runs every shortcut on its keys, and notifies', async ({ desktop }) => {
  const shortcuts = new ShortcutsPage(desktop), { page } = desktop;
  const window = await desktop.openTerminal();
  const made = `${desktop.webde.folder}/made`, toast = (text: string) => page.locator('.k-toast', { hasText: text });
  await shortcuts.keep({ keys: 'Alt+KeyJ', action: 'minimize' }, { keys: 'Alt+KeyJ', action: 'command', command: `touch ${made}` });
  await shortcuts.open();
  expect((await shortcuts.list())[1].note, 'without one').toContain('Only the first');
  await shortcuts.add('Multibind');
  await shortcuts.record('Alt+j');
  await expect(shortcuts.editor.locator('.sc-members li'), 'what it runs').toHaveText(['Minimize the window', `Run touch ${made}`]);
  await shortcuts.editor.getByLabel('Name').fill('Both');
  await shortcuts.editor.getByLabel('Notification').fill('Both ran');
  await shortcuts.finish(/^Add$/);
  const [first, second, multibind] = await shortcuts.list();
  for (const row of [first, second]) expect(row.note).toContain('Runs with the multibind “Both”');
  expect(multibind).toMatchObject({ title: 'Both', kind: 'Multibind', note: '' });

  await window.focus();
  await page.keyboard.press('Alt+j');
  await window.expect({ minimized: true });
  await expect.poll(() => existsSync(made), 'the command ran too').toBe(true);
  await expect(toast('Both ran')).toBeVisible();

  // As a step of a sequence.
  const { id } = (await shortcuts.kept())!.find((kept) => kept.action === 'multi')!;
  await shortcuts.keep({ keys: 'Alt+KeyU', action: 'sequence', notify: 'Sequence ran', steps: [{ action: 'multi', ref: id }] });
  await window.minimize(false);
  await window.focus();
  await page.keyboard.press('Alt+u');
  await window.expect({ minimized: true });
  await expect(toast('Sequence ran')).toBeVisible();
});

test('the list is filtered by kind, and one is deleted in its editor', async ({ desktop }) => {
  const shortcuts = new ShortcutsPage(desktop);
  await shortcuts.keep({ keys: 'Alt+KeyM', action: 'minimize' }, { keys: 'Alt+KeyN', action: 'sequence', name: 'Just wait', steps: [{ action: 'wait', ms: 10 }] });
  await shortcuts.open();
  await expect(shortcuts.rows).toHaveCount(2);
  const show = (kind: string) => shortcuts.root.locator('.sc-filters').getByRole('button', { name: kind }).click();
  await show('Sequences');
  await expect(shortcuts.rows).toHaveCount(1);
  await show('All');
  await expect(shortcuts.rows).toHaveCount(2);
  await shortcuts.edit('Just wait');
  await shortcuts.finish('Delete');
  await expect(shortcuts.rows).toHaveCount(1);
});

test('keys can be sent to an app: those running are first to choose', async ({ desktop }) => {
  const shortcuts = new ShortcutsPage(desktop);
  await desktop.openTerminal();
  await shortcuts.open();
  await shortcuts.add('Send keys to an app');
  const apps = await shortcuts.editor.getByRole('combobox').locator('option').allTextContents();
  expect(apps[0]).toBe('Choose an app');
  expect(apps[1]).toMatch(/^Foot.*\(running\)$/);
});

test('a list changed before the screenshot keys existed gets them, and they can be deleted', async ({ desktop }) => {
  const shortcuts = new ShortcutsPage(desktop);
  await shortcuts.keep({ keys: 'Alt+KeyM', action: 'minimize' });
  await desktop.reload();
  await shortcuts.open();
  const titles = async () => (await shortcuts.list()).map((row) => row.title);
  expect(await titles(), 'and not the defaults it had already').toEqual(['Minimize the window', 'Take a screenshot', 'Take a screenshot of the window']);
  await shortcuts.edit('Take a screenshot');
  await shortcuts.finish('Delete');
  await desktop.reload();
  await shortcuts.open();
  expect(await titles()).toEqual(['Minimize the window', 'Take a screenshot of the window']);
});

test('they’re exported to a file, and imported: in place of this browser’s or added to them', async ({ desktop }) => {
  const shortcuts = new ShortcutsPage(desktop), { page } = desktop;
  const mine = { keys: 'Alt+KeyM', action: 'minimize' }, command = { keys: 'Alt+KeyJ', action: 'command', command: 'true' };
  await shortcuts.keep(mine, command);
  await shortcuts.open();
  const download = page.waitForEvent('download');
  await shortcuts.root.getByRole('button', { name: 'Export' }).click();
  const file = await (await download).path();
  expect((await download).suggestedFilename()).toBe('webde-shortcuts.json');
  expect(JSON.parse(readFileSync(file, 'utf8')).shortcuts).toEqual([mine, command]);

  const choose = async (button: string) => {
    await page.getByLabel('Shortcuts file').setInputFiles(file);
    const question = page.getByRole('dialog', { name: 'Import 2 shortcuts?' });
    await expect(question).toContainText('1 of them runs commands on the server');
    await question.getByRole('button', { name: button, exact: true }).click();
    await expect(question).toBeHidden();
  };
  const toast = (text: string) => page.locator('.k-toast', { hasText: text });
  await shortcuts.root.getByRole('button', { name: 'Reset to the default shortcuts' }).click();
  await choose('Cancel');
  expect(await shortcuts.kept()).toBeNull();
  await choose('Replace');
  await expect.poll(() => shortcuts.kept()).toEqual([mine, command]);

  const other = { keys: 'Alt+KeyJ', action: 'close' };
  await page.evaluate((list) => localStorage.setItem('webde.shortcuts', JSON.stringify(list)), [other]);
  await choose('Add');
  await expect.poll(() => shortcuts.kept(), 'Alt+J keeps what it does here').toEqual([other, mine]);
  await expect(toast('Added 1 shortcut. Skipped 1')).toBeVisible();

  await page.getByLabel('Shortcuts file').setInputFiles({ name: 'other.json', mimeType: 'application/json', buffer: Buffer.from('{"a":1}') });
  await expect(toast('Couldn’t import other.json')).toBeVisible();
  expect(await shortcuts.kept()).toEqual([other, mine]);
});
