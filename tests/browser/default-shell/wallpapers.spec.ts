// The saved wallpapers: adding them from the server and by colour, choosing
// and removing them.

import { mkdirSync, writeFileSync } from 'node:fs';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../support/test.ts';

const background = (l: Locator) => l.evaluate((e) => getComputedStyle(e).backgroundImage);

/** A picture to find on the server, drawn by the browser. */
async function drawPicture(page: Page, path: string) {
  const url = await page.evaluate(() => {
    const c = Object.assign(document.createElement('canvas'), { width: 800, height: 450 }), g = c.getContext('2d')!;
    g.fillStyle = '#2080c0';
    g.fillRect(0, 0, 800, 450);
    return c.toDataURL('image/png');
  });
  writeFileSync(path, Buffer.from(url.split(',')[1], 'base64'));
}

test.beforeEach(async ({ desktop }) => {
  await desktop.openSettings();
  await desktop.settings.openSection('Appearance');
});

test('one from the server is added, used and kept', async ({ desktop, page, webde }) => {
  const { settings } = desktop;
  mkdirSync(`${webde.folder}/data/backgrounds`, { recursive: true });
  await drawPicture(page, `${webde.folder}/data/backgrounds/blue-hills.png`);
  await settings.setting('theme.wallpaper').getByRole('button', { name: 'Add from the server…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a wallpaper from the server' });
  const card = dialog.getByRole('radio', { name: 'Blue hills' });
  await expect.poll(() => card.locator('img').evaluate((i: HTMLImageElement) => i.naturalWidth), 'a small picture of it').toBe(480);
  await card.click();
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(settings.setting('theme.wallpaper').getByRole('radio', { name: 'Blue hills' })).toBeChecked();
  await expect.poll(() => background(desktop.wallpaper)).toContain('/api/wallpaper?path=');

  // Another one, and back: it isn't forgotten.
  await settings.card('theme.wallpaper', 'dusk').click();
  await expect.poll(() => background(desktop.wallpaper)).toContain('linear-gradient');
  await expect.poll(() => webde.read('config/shell.json')).toContain('blue-hills.png');
  await settings.setting('theme.wallpaper').getByRole('radio', { name: 'Blue hills' }).click();
  await expect.poll(() => background(desktop.wallpaper)).toContain('/api/wallpaper?path=');
});

test.describe('with the file dialog', () => {
  // (A file that isn't a picture: the server says so.)
  test.use({ expectedErrors: [/404 .*broken\.png/] });

  test('any picture on the server', async ({ desktop, page, webde }) => {
    const { settings } = desktop;
    await drawPicture(page, `${webde.folder}/my_photo.png`);
    writeFileSync(`${webde.folder}/broken.png`, 'not a picture');
    const choose = async (name: string) => {
      await settings.setting('theme.wallpaper').getByRole('button', { name: 'Add from the server…' }).click();
      await page.getByRole('button', { name: 'Browse files…' }).click();
      const dialog = page.locator('.file-dialog');
      await dialog.locator('.fd-path input').fill(`${webde.folder}/`);
      await page.keyboard.press('Enter');
      await dialog.locator('.fd-entry', { hasText: name }).dblclick();
      await expect(dialog).toBeHidden();
    };
    await choose('broken.png');
    await expect(page.getByText(/Can’t use broken\.png/)).toBeVisible();
    await choose('my_photo.png');
    await expect(settings.setting('theme.wallpaper').getByRole('radio', { name: 'My photo' })).toBeChecked();
  });
});

test('a colour is added; what’s neither a link nor a colour isn’t', async ({ desktop, page }) => {
  const wallpaper = desktop.settings.setting('theme.wallpaper');
  await wallpaper.getByRole('button', { name: 'Add a link or colour…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a link or colour' }), field = dialog.getByLabel('Link or colour');
  await expect(field).toBeFocused();
  await field.fill('hills');
  await field.press('Enter');
  await expect(dialog.getByRole('alert')).toContainText('Enter a link that starts with https://, or a colour');
  await field.fill('#2c4a52');
  await field.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(wallpaper.getByRole('radio', { name: '#2c4a52' })).toBeChecked();
  await expect(desktop.wallpaper).toHaveCSS('background-color', 'rgb(44, 74, 82)');
});

test('removing: by its button or Delete; a built-in one can be added again', async ({ desktop, page }) => {
  const wallpaper = desktop.settings.setting('theme.wallpaper'), names = wallpaper.locator('.k-card-words b');
  await wallpaper.getByRole('radio', { name: 'Dusk' }).hover();
  await wallpaper.getByRole('button', { name: 'Remove Dusk' }).click();
  await expect(names).toHaveText(['Aurora', 'Ocean', 'Forest', 'Slate', 'Paper', 'Tides', 'Northern lights']);
  await expect(wallpaper.getByRole('radio', { name: 'Aurora' }), 'the one in use stays').toBeChecked();
  for (const next of ['Ocean', 'Forest', 'Slate', 'Paper', 'Tides', 'Northern lights']) {
    await wallpaper.getByRole('radio', { checked: true }).press('Delete');
    await expect(wallpaper.getByRole('radio', { name: next })).toBeChecked();
    await expect(wallpaper.getByRole('radio', { name: next })).toBeFocused();
  }
  await page.keyboard.press('Delete');
  await expect(names, 'the last one stays').toHaveText(['Northern lights']);

  await wallpaper.getByRole('button', { name: 'Add from the server…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a wallpaper from the server' });
  await dialog.getByRole('radio', { name: 'Dusk' }).click();
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(names).toHaveText(['Northern lights', 'Dusk']);
});
