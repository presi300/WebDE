// The file dialog apps get (the FileChooser portal).

import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test } from '../support/test.ts';

let root: string;

test.beforeEach(async ({ desktop }) => {
  // Files to choose from, and an app that asks for one: the portal called by
  // hand, its answer written to `picked`.
  const { folder } = desktop.webde;
  root = `${folder}/files`;
  for (const dir of ['Projects/alpha', 'Projects/beta/Photos 2024']) mkdirSync(`${root}/${dir}`, { recursive: true });
  for (const file of ['Projects/alpha/notes.txt', 'photo.png', 'readme.md']) writeFileSync(`${root}/${file}`, '');
  const bytes = [...Buffer.from(root), 0].join(', ');
  writeFileSync(`${folder}/ask.sh`, `gdbus call --session --timeout 120 --dest org.freedesktop.impl.portal.desktop.webde \
--object-path /org/freedesktop/portal/desktop --method org.freedesktop.impl.portal.FileChooser.OpenFile \
/org/freedesktop/portal/desktop/request/1_1/t1 test '' 'Pick a file' "{'current_folder': <@ay [${bytes}]>}" > ${folder}/answer
mv ${folder}/answer ${folder}/picked\n`);
  await desktop.spawn(`sh ${folder}/ask.sh`);
  await expect(desktop.page.locator('.fd-entry .fd-name > span'), 'folders first').toHaveText(['Projects', 'photo.png', 'readme.md']);
});

test('gives the app the file that’s chosen', async ({ desktop }) => {
  const dialog = desktop.page.locator('.file-dialog');
  await dialog.locator('.fd-entry', { hasText: 'photo.png' }).click();
  await dialog.locator('.fd-actions').getByRole('button', { name: 'Open' }).click();
  await expect(dialog).toBeHidden();
  expect(await desktop.waitFile(`${desktop.webde.folder}/picked`)).toContain('photo.png');
});

test('arrows select, typing searches below, Backspace goes up', async ({ desktop: { page } }) => {
  const entries = page.locator('.fd-entry'), search = page.locator('.fd-search input'), path = page.locator('.fd-path input');
  await expect(page.locator('.fd-list'), 'the list has the keyboard').toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('.fd-entry.selected')).toContainText('Projects');
  await page.keyboard.type('photos');
  await expect(search).toHaveValue('photos');
  await expect(entries.locator('.fd-name small')).toHaveText(['in Projects/beta']);
  await entries.first().dblclick();
  await expect(path).toHaveValue(/\/Photos 2024\/$/);
  await expect(search).toHaveValue('');
  await page.locator('.fd-list').focus();
  await page.keyboard.press('Backspace');
  await expect(path).toHaveValue(/\/beta\/$/);
});

test('typing a path lists the folders that match', async ({ desktop: { page } }) => {
  const path = page.locator('.fd-path input'), matches = page.locator('.fd-path .k-combobox-option');
  await path.fill(`${root}/Pro`);
  await expect(matches).toHaveText(['Projects/']);
  await path.press('Tab');
  await expect(path).toHaveValue(`${root}/Projects/`);
  await expect(matches).toHaveText(['alpha/', 'beta/']);
  await path.fill(`${root}/Projects/b`);
  await expect(matches).toHaveText(['beta/']);
  await path.press('/');
  await expect(path, '/ goes into it').toHaveValue(`${root}/Projects/beta/`);
  await expect(matches).toHaveText(['Photos 2024/']);
  await path.press('Escape');
  await expect(matches).toHaveCount(0);
  await expect(page.locator('.file-dialog'), 'Escape closes the list only').toBeVisible();
  await path.fill(root);
  await path.press('Enter');
  await expect(page.locator('.fd-entry')).toHaveCount(3);
  await expect(page.locator('.fd-list')).toBeFocused();
});
