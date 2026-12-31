// Colour schemes: WebDE's own, the system's (as Stylix gives one), those that
// come with WebDE, and base16 files of the user's.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

import { expect, test } from '../support/test.ts';

const COLORS = '1b1f22 282e32 3a4247 5c666b 98a2a5 d3d9d8 e4e8e7 f3f5f4 d9776c d99a62 d9c06c 8fb57a 74b5ae 7ba7c9 b08fc0 a67b5b'.split(' ').map((c) => `#${c}`);
const file = (name: string, colors: string[]) => `system: "base16"\nname: "${name}"\npalette:\n${colors.map((c, i) => `  base0${i.toString(16).toUpperCase()}: "${c}"`).join('\n')}\n`;
const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

test.describe('the system’s', () => {
  test.use({ env: { WEBDE__SHELL__THEME__SCHEME: `{ name = "Stylix", colors = ${JSON.stringify(COLORS)} }`, WEBDE__SHELL__THEME__ACCENT: COLORS[13] } });

  test('is used until another is chosen, and can be gone back to', async ({ desktop: { page, settings }, desktop }) => {
    await expect(page.locator('html'), 'dark by its colours').not.toHaveClass(/light/);
    expect(await page.evaluate(token, '--window-bg')).toBe(COLORS[0]);
    await desktop.openSettings('appearance');
    await expect(settings.card('theme.scheme', 'system')).toBeChecked();
    await expect(settings.card('theme.scheme', 'system')).toContainText('From the system');

    await settings.card('theme.scheme', 'latte').click();
    await expect(page.locator('html')).toHaveClass(/light/);
    expect(await page.evaluate(token, '--window-bg')).toBe('#eff1f5');
    expect(await page.evaluate(token, '--accent')).toBe('#1e66f5');
    // WebDE's own leave nothing of it behind.
    await settings.card('theme.scheme', 'dark').click();
    await expect.poll(() => page.evaluate(token, '--window-bg')).toBe('#1e1e26');

    await settings.card('theme.scheme', 'system').click();
    await expect.poll(() => page.evaluate(token, '--window-bg')).toBe(COLORS[0]);
    // The choice is the default again, so nothing of it is saved.
    await expect.poll(() => page.evaluate(async () => (await (await fetch('/api/shell')).json()).user.theme?.scheme)).toBeUndefined();
  });
});

test('one of the user’s own, from a file or pasted, stays until it’s removed', async ({ desktop: { page, settings }, desktop }) => {
  await desktop.openSettings('appearance');
  const setting = settings.setting('theme.scheme'), dialog = page.getByRole('dialog', { name: 'Add a colour scheme' });
  await setting.getByRole('button', { name: 'Add a scheme…' }).click();
  await dialog.getByLabel('Scheme', { exact: true }).fill('base00: "101010"');
  await expect(dialog.getByRole('alert')).toContainText('base01');
  await expect(dialog.getByRole('button', { name: 'Add', exact: true })).toBeDisabled();
  await dialog.getByLabel('Scheme file').setInputFiles({ name: 'mine.yaml', mimeType: 'text/yaml', buffer: Buffer.from(file('Quiet river', COLORS)) });
  await expect(dialog.getByText('Quiet river', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(setting.getByRole('radio', { name: 'Quiet river' })).toBeChecked();
  await expect(settings.setting('theme.accent').getByRole('radio', { name: 'Blue' })).toBeChecked();
  // (Saved a moment later.)
  await expect.poll(() => page.evaluate(async () => (await (await fetch('/api/shell')).json()).user.theme?.scheme?.name)).toBe('Quiet river');

  await desktop.reload();
  await expect.poll(() => page.evaluate(token, '--window-bg')).toBe(COLORS[0]);
  await desktop.openSettings('appearance');
  await setting.getByRole('radio', { name: 'Quiet river' }).press('Delete');
  await expect(setting.getByRole('radio', { name: 'Quiet river' })).toHaveCount(0);
  await expect(settings.card('theme.scheme', 'light'), 'the default again').toBeChecked();
});

test('apps get the scheme, icons and a font when they’re told to', async ({ desktop: { page, settings }, desktop, webde }) => {
  const icons = `${webde.folder}/data/icons/Quiet`, gtk = `${webde.folder}/xdg-config/gtk-4.0`;
  mkdirSync(`${icons}/64/apps`, { recursive: true });
  writeFileSync(`${icons}/index.theme`, '[Icon Theme]\nName=Quiet\nDirectories=64/apps\n\n[64/apps]\nSize=64\nContext=Applications\n');
  writeFileSync(`${icons}/64/apps/foot.svg`, '<svg xmlns="http://www.w3.org/2000/svg" width="7" height="7"/>');

  await desktop.openTerminal();
  await desktop.openSettings('appearance');
  await settings.card('theme.scheme', 'nord').click();
  await settings.unfold('App colours');
  const toggle = settings.setting('theme.apps').getByRole('switch');
  await expect(toggle, 'off until it’s turned on').not.toBeChecked();
  expect(existsSync(gtk)).toBe(false);
  await toggle.click();
  await expect.poll(() => existsSync(`${gtk}/gtk.css`) && readFileSync(`${gtk}/webde.css`, 'utf8')).toContain('window_bg_color #2e3440;');
  await toggle.click();
  await expect.poll(() => existsSync(`${gtk}/gtk.css`)).toBe(false);

  await settings.setting('theme.iconTheme').getByRole('combobox').selectOption('Quiet');
  const icon = desktop.taskIcon(/^foot/i).locator('img');
  await expect.poll(() => icon.evaluate((img: HTMLImageElement) => img.naturalWidth), 'the theme’s icon').toBe(7);

  const font = settings.setting('theme.appFont').getByRole('combobox');
  await expect(font, 'a size once there’s a font').toHaveCount(1);
  await font.selectOption({ index: 1 });
  await expect(font).toHaveCount(2);
});
