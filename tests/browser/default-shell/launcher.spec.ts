// The launcher (app menu): finding and starting apps, by keyboard mostly.

import { expect, test } from '../support/test.ts';

test('typing filters the apps; Escape clears, then closes', async ({ desktop }) => {
  const { launcher, launcherSearch: search, page } = desktop;
  await desktop.bar.locator('.menu-btn').click();
  await expect(search).toBeFocused();
  await expect(launcher.locator('.app-item').first()).toBeVisible();
  await page.keyboard.type('foot');
  await expect(launcher.locator('.app-item').filter({ hasNotText: /foot/i })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(search).toHaveValue('');
  await page.keyboard.press('Escape');
  await expect(launcher).toBeHidden();
});

test('Alt+F1 and Super open and close it', async ({ desktop }) => {
  for (const key of ['Alt+F1', 'Meta']) {
    await desktop.page.keyboard.press(key);
    await expect(desktop.launcher, key).toBeVisible();
    await desktop.page.keyboard.press(key);
    await expect(desktop.launcher, key).toBeHidden();
  }
});

test('categories are picked with Tab and the arrows; typing searches again', async ({ desktop }) => {
  const { launcher, page } = desktop;
  await desktop.openLauncher();
  const categories = launcher.getByRole('tab'), chosen = launcher.getByRole('tab', { selected: true });
  await expect(chosen).toHaveText('All apps');
  await page.keyboard.press('Tab');
  await expect(chosen).toBeFocused();
  await page.keyboard.press('ArrowDown');
  const second = await categories.nth(1).innerText();
  await expect(chosen).toHaveText(second);
  await expect(launcher.locator('.launcher-heading'), 'its apps show').toHaveText(second);
  await page.keyboard.type('foot');
  await expect(desktop.launcherSearch).toBeFocused();
  await expect(desktop.launcherSearch).toHaveValue('foot');
});

test('an app started often has a place at the top', async ({ desktop }) => {
  const { launcher, page } = desktop;
  const frequent = launcher.locator('.launcher-tile'), selected = launcher.locator('.launcher-apps [data-selected]');
  await desktop.openLauncher();
  await expect(frequent, 'none before anything was started from it').toHaveCount(0);
  await page.keyboard.type('foot');
  await expect(selected).toHaveText(/^foot/i);
  await desktop.newWindow(() => page.keyboard.press('Enter'));
  await expect(launcher).toBeHidden();

  await desktop.openLauncher();
  await expect(frequent.first(), 'selected at first').toHaveAttribute('data-selected', 'true');
  await page.keyboard.press('ArrowDown');
  await expect(selected, 'Down goes into the list').toHaveCount(1);
  await page.keyboard.press('ArrowUp');
  await expect(frequent.first(), 'Up goes back').toHaveAttribute('data-selected', 'true');
});

test('WebDE’s own Settings is found', async ({ desktop }) => {
  await desktop.openLauncher();
  await desktop.page.keyboard.type('settings');
  await expect(desktop.launcher.locator('.launcher-apps [data-selected] b')).toHaveText('Settings');
  await desktop.page.keyboard.press('Enter');
  await expect(desktop.settings.window).toBeVisible();
});

test('a search for nothing offers to run it', async ({ desktop }) => {
  await desktop.openLauncher();
  await desktop.page.keyboard.type('zzqqzz');
  await expect(desktop.launcher.locator('.launcher-none')).toBeVisible();
  await expect(desktop.launcher.locator('.launcher-apps [data-selected]')).toContainText('Run');
});

test('an app’s own actions are in its menu', async ({ desktop }) => {
  await desktop.openLauncher();
  await desktop.page.keyboard.type('test actions');
  const app = desktop.launcher.locator('.launcher-apps [data-selected]');
  await expect(app).toContainText('Test actions');
  await desktop.openMenu(app);
  const items = await desktop.menu.getByRole('menuitem').allInnerTexts();
  expect(items.slice(0, 2)).toEqual(['Open', 'Write a note']);
  await desktop.chooseFromMenu('Write a note');
  await desktop.waitFile(`${desktop.webde.folder}/action-ran`);
  await expect(desktop.launcher).toBeHidden();
});

test('a window opening while you type in it leaves the keyboard alone', async ({ desktop, webde }) => {
  const { launcher, launcherSearch: search, page } = desktop;
  await desktop.openLauncher();
  await page.keyboard.type('fi');
  await desktop.newWindow(() => desktop.spawn(`foot sh -c 'read line; echo "$line" > ${webde.folder}/typed; sleep 1000'`));
  await page.keyboard.type('les');
  await expect(search).toHaveValue('files');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(launcher).toBeHidden();
  await page.keyboard.type('hello');
  await page.keyboard.press('Enter');
  await expect.poll(() => webde.files('.'), 'the window has the keyboard once it closes').toContain('typed');
});
