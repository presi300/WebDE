// Shortcuts that apps ask for (the GlobalShortcuts portal): keys that reach
// them wherever the keyboard is, as push to talk does. The app goes through
// xdg-desktop-portal; without one these are skipped.

import { expect, test } from '../support/test.ts';
import { TestApp, type Desktop } from '../support/desktop.ts';
import { ShortcutsPage } from '../support/shortcuts.ts';
import { ROOT } from '../support/webde.ts';

/** Start tests/apps/shortcut_app.py. (The portal takes the names of installed
 * apps only, so it says it's foot.) */
async function startApp(desktop: Desktop): Promise<TestApp> {
  const app = new TestApp(desktop, `${desktop.webde.folder}/app-${Date.now()}`);
  await desktop.spawn(`sh -c 'mkdir ${app.folder}; exec python3 ${ROOT}/tests/apps/shortcut_app.py foot ${app.folder}/log'`);
  return app;
}

const count = (app: TestApp, line: string) => app.log().filter((logged) => logged === line).length;

let app: TestApp;

test.beforeEach(async ({ desktop }) => {
  app = await startApp(desktop);
  const asking = desktop.page.locator('.app-shortcuts-dialog');
  await expect.poll(async () => await asking.isVisible() || app.log().some((line) => line.startsWith('error')), { timeout: 20_000 }).toBe(true);
  const error = app.log().find((line) => line.startsWith('error')) ?? '';
  test.skip(/ServiceUnknown|UnknownMethod|UnknownInterface/.test(error), `no xdg-desktop-portal with GlobalShortcuts here: ${error}`);
  expect(error).toBe('');

  // The page asks the user, with the keys the app suggests.
  const asked = await asking.locator('.app-shortcut').evaluateAll((all) => all.map((row) => [
    row.querySelector('.app-shortcut-what')!.textContent, (row.querySelector('.k-keyfield') as HTMLElement).innerText.replace(/\s+/g, ' ').trim()]));
  expect(asked).toEqual([['Push to talk', 'Ctrl Alt T'], ['Mute the microphone', 'Ctrl Alt M']]);
  // Allowed, but for no keys to mute.
  const mute = asking.locator('.k-keyfield').nth(1);
  await mute.click();
  await desktop.page.keyboard.press('Backspace');
  await expect(mute).toHaveText('None');
  await asking.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(asking).toBeHidden();
  await app.waitLog('bound talk=Ctrl+Alt+T mute=');
  await expect.poll(() => desktop.page.evaluate(() => webde.manager.active!.appShortcuts.some((a) => a.shortcuts.some((s) => s.id === 'talk' && s.active)))).toBe(true);
});

test('its keys reach it as pressed and let go', async ({ desktop: { page } }) => {
  await page.keyboard.down('Control');
  await page.keyboard.down('Alt');
  await page.keyboard.down('t');
  await app.waitLog('activated talk');
  await page.waitForTimeout(300);
  expect(count(app, 'deactivated talk'), 'still held').toBe(0);
  await page.keyboard.up('t');
  await app.waitLog('deactivated talk');
});

test('it hears that the page is gone with the keys down', async ({ desktop }) => {
  const { page } = desktop;
  const address = page.url();
  await page.keyboard.down('Control');
  await page.keyboard.down('Alt');
  await page.keyboard.down('t');
  await app.waitLog('activated talk');
  const before = count(app, 'deactivated talk');
  await page.goto('about:blank');
  // (Before a page connects again.)
  await expect.poll(() => count(app, 'deactivated talk')).toBeGreaterThan(before);
  for (const key of ['t', 'Alt', 'Control']) await page.keyboard.up(key);
  await page.goto(address);
  await desktop.waitConnected();
});

test('Settings lists them under the app, and changes them', async ({ desktop }) => {
  const shortcuts = new ShortcutsPage(desktop);
  await shortcuts.keep({ keys: 'Alt+KeyM', action: 'minimize' }, { keys: 'Ctrl+Alt+KeyK', action: 'send', app: 'foot', send: 'Ctrl+KeyL' });
  await shortcuts.open();
  const foot = shortcuts.root.locator('.sc-group').filter({ hasText: 'Push to talk' });
  await expect(foot.locator('.k-group-title')).toHaveText('Foot');
  await expect(foot.locator('.sc-title'), 'with the keys sent to it').toHaveText(['Keys to Foot', 'Push to talk', 'Mute the microphone']);
  await expect(shortcuts.row('Push to talk')).toContainText('Foot asked for this');
  await shortcuts.root.locator('.sc-filters').getByRole('button', { name: 'From apps' }).click();
  expect((await shortcuts.list()).map(({ keys, title }) => [keys, title])).toEqual([['Ctrl Alt T', 'Push to talk'], ['None', 'Mute the microphone']]);

  await shortcuts.edit('Push to talk');
  await shortcuts.record('Control+Alt+y');
  await shortcuts.finish('Save');
  await app.waitLog('changed talk=Ctrl+Alt+Y mute=');
});

test('a multibind runs a shell action with them', async ({ desktop }) => {
  const { page } = desktop;
  const window = await desktop.openTerminal();
  await new ShortcutsPage(desktop).keep({ keys: 'Ctrl+Alt+KeyT', action: 'minimize' }, { keys: 'Ctrl+Alt+KeyT', action: 'multi', id: 'm1' });
  await window.focus();
  await page.keyboard.down('Control');
  await page.keyboard.down('Alt');
  await page.keyboard.down('t');
  await app.waitLog('activated talk');
  await window.expect({ minimized: true });
  expect(count(app, 'deactivated talk'), 'held while the keys are').toBe(0);
  await page.keyboard.up('t');
  await app.waitLog('deactivated talk');
});

test('an app that’s known isn’t asked about again, until it’s forgotten', async ({ desktop }) => {
  const asking = desktop.page.locator('.app-shortcuts-dialog');
  await app.stop();
  const again = await startApp(desktop);
  await again.waitLog('bound talk=Ctrl+Alt+T mute=');
  await expect(asking).toBeHidden();

  const shortcuts = new ShortcutsPage(desktop);
  await shortcuts.open();
  await shortcuts.edit('Push to talk');
  await shortcuts.finish('Forget Foot’s shortcuts');
  await expect(shortcuts.row('Push to talk')).toHaveCount(0);
  await again.waitLog('changed talk= mute=');
});
