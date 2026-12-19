// The user's own shaders as wallpapers: adding and changing one, what's wrong
// with it, the moment it stands still at, and one that stops the browser's
// graphics.

import { mkdirSync, writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { difference, picture } from '../support/backdrop.ts';
import type { Desktop } from '../support/desktop.ts';
import { expect, test } from '../support/test.ts';

/** Redder by the second, for ten seconds. */
const CODE = `// Getting red.
void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = fragCoord / iResolution.xy;
  fragColor = vec4(fract(iTime / 10.0), uv.x * 0.2, 0.3, 1.0);
}`;
const VALUE = 'shader:file/Getting red.glsl';

const dialog = (page: Page) => page.getByRole('dialog', { name: /shader/ });
const code = (page: Page) => dialog(page).getByRole('textbox', { name: 'Code' });
const says = (page: Page) => dialog(page).locator('#shader-says');
const button = (page: Page, name: string) => dialog(page).getByRole('button', { name, exact: true });
/** How red the picture is, 0 to 255. */
const red = async (page: Page) => Number((await picture(page)).split(',')[0]);

async function add(desktop: Desktop, page: Page, text = CODE) {
  await desktop.settings.setting('theme.wallpaper').getByRole('button', { name: 'Add a shader…' }).click();
  await dialog(page).getByRole('textbox', { name: 'Name' }).fill('Getting red');
  await code(page).fill(text);
}

async function added(desktop: Desktop, page: Page) {
  await add(desktop, page);
  await expect(says(page)).toHaveText('It works.');
  await button(page, 'Add').click();
  await expect(dialog(page)).toBeHidden();
  await expect(desktop.settings.card('theme.wallpaper', VALUE)).toBeChecked();
  await expect(desktop.wallpaper, 'it’s behind the desktop').toHaveCSS('background-image', 'none');
}

test.beforeEach(({ desktop }) => desktop.openSettings('appearance'));

test('one is pasted, tested and used, and there after a reload', async ({ desktop, page, webde: server }) => {
  await add(desktop, page);
  await expect(dialog(page).locator('.k-code-type').first()).toHaveText('void');
  await expect(dialog(page).locator('.k-code-comment')).toHaveText('// Getting red.');
  await expect(dialog(page).locator('.k-code-name').first()).toHaveText('iResolution');
  await expect(says(page)).toHaveText('It works.');
  await expect(dialog(page)).toContainText(/(Light|Fine|Heavy|Too slow): .* ms a frame/);
  await button(page, 'Add').click();

  const card = desktop.settings.card('theme.wallpaper', VALUE);
  await expect(card).toBeChecked();
  await expect(card).toContainText('Your shader');
  await expect(desktop.wallpaper).toHaveCSS('background-image', 'none');
  expect(server.read('share/webde/shaders/Getting red.glsl')).toBe(CODE);
  const before = await picture(page);
  await expect.poll(() => server.read('config/shell.json')).toContain(VALUE);
  await desktop.reload();
  await expect(desktop.wallpaper).toHaveCSS('background-image', 'none');
  expect(difference(await picture(page), before)).toBeLessThan(1);
});

test('what’s wrong with one is said, and on which line', async ({ desktop, page }) => {
  await add(desktop, page, CODE.replace('uv.x * 0.2', 'uvx * 0.2'));
  await expect(says(page)).toContainText('uvx');
  await expect(dialog(page).locator('.k-code-lines .k-on')).toHaveText('4');
  await expect(button(page, 'Add')).toBeDisabled();
  await button(page, 'Line 4').click();
  expect(await code(page).evaluate((e: HTMLTextAreaElement) => e.value.slice(e.selectionStart, e.selectionEnd))).toContain('uvx');

  await code(page).fill(CODE.replace('0.3', 'texture(iChannel0, uv).b'));
  await expect(says(page)).toContainText('iChannel0');
  await expect(button(page, 'Add')).toBeDisabled();
  await code(page).fill(CODE);
  await expect(says(page)).toHaveText('It works.');
  await expect(button(page, 'Add')).toBeEnabled();
});

test('one is changed, and stands still at the moment chosen', async ({ desktop, page, webde: server }) => {
  await added(desktop, page);
  await desktop.settings.card('theme.wallpaper', VALUE).press('F2');
  await expect(code(page)).toHaveValue(CODE);
  await expect(says(page)).toHaveText('It works.');
  await dialog(page).getByRole('textbox', { name: 'Name' }).fill('Red');
  await dialog(page).getByRole('combobox', { name: 'Stands still' }).selectOption('at');
  await dialog(page).getByRole('slider', { name: /stands still/ }).fill('8');
  await button(page, 'Save').click();
  await expect(dialog(page)).toBeHidden();
  await expect(desktop.settings.card('theme.wallpaper', VALUE)).toContainText('Red');
  expect(server.read('share/webde/shaders/Getting red.glsl')).toContain('// WebDE: stands still at 8.0 s');
  await expect.poll(() => red(page), 'the moment chosen').toBeCloseTo(204, -1);

  await desktop.settings.setting('wallpaper.animate').getByText('On', { exact: true }).click();
  await page.evaluate(() => webde.saver.start());
  await expect.poll(async () => Math.abs(await red(page) - 204), { timeout: 20_000 }).toBeGreaterThan(20);
  await page.keyboard.press('x');
  await expect.poll(async () => {
    const now = await red(page);
    await page.waitForTimeout(500);
    return now === await red(page) && Math.abs(now - 204) < 3;
  }, { timeout: 20_000, message: 'back at it' }).toBe(true);
});

test('one put into the folder can be added', async ({ desktop, page, webde: server }) => {
  mkdirSync(`${server.folder}/share/webde/shaders`, { recursive: true });
  writeFileSync(`${server.folder}/share/webde/shaders/Dropped in.frag`, CODE);
  await desktop.settings.setting('theme.wallpaper').getByRole('button', { name: 'Add from the server…' }).click();
  await page.getByRole('dialog').getByRole('radio', { name: 'Dropped in' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Add', exact: true }).click();
  const card = desktop.settings.card('theme.wallpaper', 'shader:file/Dropped in.frag');
  await expect(card).toBeChecked();
  await expect(desktop.wallpaper).toHaveCSS('background-image', 'none');
});

test('one that stopped the browser’s graphics isn’t drawn again, unless asked', async ({ desktop, page, webde: server }) => {
  await added(desktop, page);
  await expect.poll(() => server.read('config/shell.json')).toContain(VALUE);
  // As a browser that went down while it tried the shader leaves it.
  await page.evaluate(() => {
    const kept = JSON.parse(localStorage.getItem('webde.animation')!), [key] = Object.keys(kept.took);
    localStorage.setItem('webde.animation', '{}');
    localStorage.setItem('webde.animation.trying', key);
  });
  await desktop.reload();
  await desktop.openSettings('appearance');
  const speed = desktop.settings.setting('wallpaper.speed');
  await expect(speed.getByRole('status')).toContainText('stopped this browser’s graphics');
  await expect(desktop.wallpaper, 'a plain picture instead').not.toHaveCSS('background-image', 'none');
  await speed.getByRole('button', { name: 'Test again' }).click();
  await expect(speed.getByRole('status')).toContainText('ms a frame', { timeout: 20_000 });
  await expect(desktop.wallpaper).toHaveCSS('background-image', 'none');
});
