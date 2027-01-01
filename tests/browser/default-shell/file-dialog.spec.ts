// The file dialog apps get (the FileChooser portal).

import { mkdirSync, writeFileSync } from 'node:fs';
import type { AppWindow, Desktop } from '../support/desktop.ts';
import { expect, test } from '../support/test.ts';

let root: string;

/** Files to choose from, and an app that asks for one: the portal called by
 * hand, its answer written to `picked`. `parent`: the window it says asks. */
async function ask(desktop: Desktop, parent = '') {
  const { folder } = desktop.webde;
  root = `${folder}/files`;
  for (const dir of ['Projects/alpha', 'Projects/beta/Photos 2024']) mkdirSync(`${root}/${dir}`, { recursive: true });
  for (const file of ['Projects/alpha/notes.txt', 'photo.png', 'readme.md']) writeFileSync(`${root}/${file}`, '');
  const bytes = [...Buffer.from(root), 0].join(', ');
  writeFileSync(`${folder}/ask.sh`, `gdbus call --session --timeout 120 --dest org.freedesktop.impl.portal.desktop.webde \
--object-path /org/freedesktop/portal/desktop --method org.freedesktop.impl.portal.FileChooser.OpenFile \
/org/freedesktop/portal/desktop/request/1_1/t1 test '${parent}' 'Pick a file' "{'current_folder': <@ay [${bytes}]>}" > ${folder}/answer
mv ${folder}/answer ${folder}/picked\n`);
  await desktop.spawn(`sh ${folder}/ask.sh`);
  await expect(desktop.page.locator('.fd-entry .fd-name > span'), 'folders first').toHaveText(['Projects', 'photo.png', 'readme.md']);
}

test.describe('of no window', () => {
  test.beforeEach(({ desktop }) => ask(desktop));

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
});

test.describe('of a window', () => {
  let asks: AppWindow, other: AppWindow;

  test.beforeEach(async ({ desktop }) => {
    const app = await desktop.startTestApp('windows');
    asks = await desktop.window('protocols windows');
    other = await desktop.window('protocols dialog');
    // Apart, so the other isn't under the dialog.
    await asks.place(900, 120);
    await other.place(10, 10);
    await asks.focus();
    const handle = app.log().find((line) => line.startsWith('handle '))!.split(' ')[1];
    await ask(desktop, `wayland:${handle}`);
  });

  test('is on that window, and the others can be used', async ({ desktop }) => {
    const { page } = desktop, dialog = asks.frame.locator('.file-dialog');
    await expect(dialog).toBeVisible();
    await expect(page.locator('.file-dialog-backdrop')).toHaveCount(0);
    await expect(page.locator('.fd-list'), 'the dialog has the keyboard').toBeFocused();
    await expect(asks.frame).toHaveClass(/blocked/);

    await other.frame.click({ position: { x: 20, y: 20 } });
    expect(await desktop.focusedId()).toBe(other.id);
    await expect(page.locator('#keysink'), 'the other app has the keyboard').toBeFocused();
    await expect(dialog, 'it stays open').toBeVisible();

    await dialog.locator('.fd-head h2').click();
    expect(await desktop.focusedId()).toBe(asks.id);
    await expect(page.locator('.fd-list'), 'and has the keyboard again').toBeFocused();
  });

  test('a click on the window that waits goes to the dialog', async ({ desktop: { page } }) => {
    await page.evaluate((id) => { const s = webde.manager.active!; s.maximize(s.wins.get(id)!, true); }, asks.id);
    const screen = page.viewportSize()!;
    await page.locator('.fd-search input').click();
    await page.mouse.click(40, screen.height / 2);
    await expect(asks.frame, 'it shakes').toHaveClass(/bell/);
    await expect(page.locator('.fd-search input'), 'the keyboard stays where it was in the dialog').toBeFocused();
    await expect(page.locator('.file-dialog')).toBeVisible();
  });

  test('opens on the desktop, and moves with the window', async ({ desktop }) => {
    const { page } = desktop, dialog = asks.frame.locator('.file-dialog'), head = dialog.locator('.fd-head h2');
    const before = (await dialog.boundingBox())!, screen = page.viewportSize()!;
    expect(before.x + before.width, 'all of it is there, though its window is near the edge').toBeLessThanOrEqual(screen.width);
    const at = (await head.boundingBox())!, was = (await asks.state())!;
    await desktop.drag(head, { x: at.x + at.width / 2 - 200, y: at.y + at.height / 2 });
    await expect.poll(async () => Math.round(before.x - (await dialog.boundingBox())!.x), 'its header moves it').toBeGreaterThan(100);
    const moved = before.x - (await dialog.boundingBox())!.x;
    expect(Math.abs(was.x! - (await asks.state())!.x! - moved), 'and its window').toBeLessThan(2);
  });

  test('gives the keyboard back when it closes', async ({ desktop }) => {
    const { page } = desktop;
    await page.keyboard.press('Escape');
    await expect(page.locator('.file-dialog')).toHaveCount(0);
    await expect(asks.frame).not.toHaveClass(/blocked/);
    await expect(page.locator('#keysink')).toBeFocused();
    expect(await desktop.waitFile(`${desktop.webde.folder}/picked`), 'the app hears it was cancelled').toContain('uint32 1');
  });
});

test.describe('saving over a file that isn’t in the list', () => {
  /** An app saves: the portal called by hand. */
  async function save(desktop: Desktop, call: string, options: string) {
    const { folder } = desktop.webde;
    root = `${folder}/files`;
    mkdirSync(`${root}/below`, { recursive: true });
    for (const file of ['.hidden.txt', 'below/a.txt']) writeFileSync(`${root}/${file}`, 'kept');
    const bytes = (text: string) => `<@ay [${[...Buffer.from(text), 0].join(', ')}]>`;
    writeFileSync(`${folder}/save.sh`, `gdbus call --session --timeout 120 --dest org.freedesktop.impl.portal.desktop.webde \
--object-path /org/freedesktop/portal/desktop --method org.freedesktop.impl.portal.FileChooser.${call} \
/org/freedesktop/portal/desktop/request/1_1/t1 test '' 'Save it' "{'current_folder': ${bytes(root)}, ${options}}"\n`);
    await desktop.spawn(`sh ${folder}/save.sh`);
    await expect(desktop.page.locator('.fd-entry .fd-name > span')).toHaveText(['below']);
  }
  const accept = (desktop: Desktop, name: string) => desktop.page.locator('.file-dialog .fd-actions').getByRole('button', { name }).click();

  test('asks about a hidden one', async ({ desktop }) => {
    await save(desktop, 'SaveFile', "'current_name': <'.hidden.txt'>");
    await accept(desktop, 'Save');
    await expect(desktop.page.getByText('Replace “.hidden.txt”?')).toBeVisible();
    await expect(desktop.page.locator('.file-dialog')).toBeVisible();
  });

  test('asks about one in the folder that’s chosen', async ({ desktop }) => {
    const files = ['a.txt', 'b.txt'].map((f) => `@ay [${[...Buffer.from(f), 0].join(', ')}]`).join(', ');
    await save(desktop, 'SaveFiles', `'files': <@aay [${files}]>`);
    await desktop.page.locator('.fd-entry', { hasText: 'below' }).click();
    await accept(desktop, 'Select');
    await expect(desktop.page.getByText('a.txt already exists in this folder')).toBeVisible();
  });
});
