// The task manager in the bar: an icon per app, or a button per window.

import { expect, test } from '../support/test.ts';

test('an app’s icon starts it, marks its windows and opens another', async ({ desktop }) => {
  const foot = desktop.taskIcon(/^foot/i), marks = foot.locator('.task-mark');
  await expect(marks, 'pinned, but not running').toHaveCount(0);
  await desktop.newWindow(() => foot.click());
  await expect(marks).toHaveCount(1);
  await expect(desktop.bar.locator('.task-icon.running'), 'its window joins the pinned icon').toHaveCount(1);
  await desktop.newWindow(() => foot.click({ button: 'middle' }));
  await expect(marks).toHaveCount(2);
});

test('its windows show on hover, and are listed on a click', async ({ desktop }) => {
  const { page } = desktop;
  await desktop.openTerminal();
  await desktop.openTerminal();
  const foot = desktop.taskIcon(/^foot/i);
  const list = page.locator('.task-previews'), previews = page.locator('.task-preview');

  await foot.hover();
  await expect(previews).toHaveCount(2);
  await expect(list).toHaveClass(/k-passive/);
  await expect(list.locator(':focus'), 'the keyboard stays with the app').toHaveCount(0);
  await expect(previews.locator('canvas:not([style*=none])'), 'stills of both').toHaveCount(2);
  await page.mouse.move(640, 300);
  await expect(list).toBeHidden();

  await foot.click();
  await expect(page.locator('.task-previews:not(.k-passive)')).toBeVisible();
  await previews.first().hover();
  await previews.first().locator('.k-wcard-close').click();
  await expect(previews, 'closing one from its preview').toHaveCount(1);
  await expect(foot.locator('.task-mark')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(list).toBeHidden();
});

test('a button per window instead of the icons', async ({ desktop }) => {
  await desktop.openTerminal();
  await desktop.openSettings();
  await desktop.settings.openSection('Desktop & bars');
  const option = desktop.settings.window.locator('.set-bar').getByRole('button', { name: 'A button per window' });
  await option.click();
  await expect(desktop.bar.locator('.tasks .task'), 'the terminal and Settings').toHaveCount(2);
  await expect(desktop.bar.locator('.task-icons')).toHaveCount(0);
  await option.click();
  await expect(desktop.bar.locator('.task-icons')).toHaveCount(1);
});

test('an app’s menu has its own actions, and unpins it', async ({ desktop }) => {
  await desktop.page.evaluate(() => webde.shell.update((config) => {
    config.pinned.push({ id: 'test', name: 'Test actions', cmd: 'true', icon: '' });
    return config;
  }));
  const icon = desktop.taskIcon('Test actions');
  await desktop.openMenu(icon);
  await expect(desktop.menu.getByRole('menuitem', { name: 'Write a note' })).toBeVisible();
  await desktop.chooseFromMenu('Unpin from the bar');
  await expect(icon).toBeHidden();
});
