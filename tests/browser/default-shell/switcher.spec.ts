// The window switcher (Alt+Tab).

import { expect, test } from '../support/test.ts';
import type { AppWindow, Desktop } from '../support/desktop.ts';

// Three windows, the last one in front; so most recent first: c, b, a.
let a: AppWindow, b: AppWindow, c: AppWindow;

test.beforeEach(async ({ desktop }) => {
  [a, b, c] = [await desktop.openTerminal(), await desktop.openTerminal(), await desktop.openTerminal()];
  for (const window of [a, b, c]) await window.focus();
});

const switcher = (desktop: Desktop) => desktop.page.locator('.switcher');
const cards = (desktop: Desktop) => switcher(desktop).getByRole('option');

test('a quick press goes to the window before, showing nothing', async ({ desktop: { page }, desktop }) => {
  await page.evaluate(() => new MutationObserver(() => {
    if (document.querySelector('.switcher')) (window as any).switcherShown = true;
  }).observe(document.body, { childList: true, subtree: true }));
  await page.keyboard.press('Alt+Tab');
  await expect.poll(() => desktop.focusedId()).toBe(b.id);
  expect(await page.evaluate(() => (window as any).switcherShown)).toBeUndefined();
});

test('held: Tab and Shift+Tab move, letting go switches', async ({ desktop }) => {
  const { keyboard } = desktop.page;
  await a.minimize();
  await keyboard.down('Alt');
  await keyboard.press('Tab');
  await expect(cards(desktop)).toHaveCount(3);
  await expect(cards(desktop).nth(1)).toHaveAttribute('aria-selected', 'true');
  await keyboard.press('Tab');
  await expect(cards(desktop).nth(2)).toHaveAttribute('aria-selected', 'true');
  await expect(cards(desktop).nth(2), 'a minimized window says so').toContainText('Minimized');
  await expect(switcher(desktop).locator('.switcher-app'), 'under the cards too').toContainText('minimized');
  await keyboard.press('Shift+Tab');
  await expect(cards(desktop).nth(1)).toHaveAttribute('aria-selected', 'true');
  await keyboard.press('Tab');
  await keyboard.up('Alt');
  await a.expect({ minimized: false }, 'it comes back');
  expect(await desktop.focusedId()).toBe(a.id);
  await expect(switcher(desktop)).toBeHidden();
});

test('Escape stays on the same window', async ({ desktop }) => {
  const { keyboard } = desktop.page;
  await keyboard.down('Alt');
  await keyboard.press('Tab');
  await expect(switcher(desktop)).toBeVisible();
  await keyboard.press('Escape');
  await expect(switcher(desktop)).toBeHidden();
  await keyboard.up('Alt');
  expect(await desktop.focusedId()).toBe(c.id);
});

test('Alt+` opens it too, and Q closes the window picked', async ({ desktop }) => {
  const { keyboard } = desktop.page;
  await keyboard.down('Alt');
  await keyboard.press('Backquote');
  await expect(cards(desktop)).toHaveCount(3);
  await keyboard.press('q');
  await expect(cards(desktop)).toHaveCount(2);
  await b.waitClosed();
  await expect(switcher(desktop).getByRole('option', { selected: true }), 'another is picked').toHaveCount(1);
  await keyboard.up('Alt');
  await expect(switcher(desktop)).toBeHidden();
});

test('a game left with Alt+Tab stays behind, whatever it asks for', async ({ desktop: { page }, desktop }) => {
  // (Wine puts a game's old size back then, and asks for full screen if
  // that's the whole screen.)
  const probe = await desktop.startProbe('game');
  const game = await desktop.window('game');
  await a.focus();
  probe.do('fullscreen');
  await game.expect({ fullscreen: true });
  expect(await desktop.focusedId()).toBe(a.id);
  expect(await page.evaluate(() => !!document.fullscreenElement), 'nor does the browser follow').toBe(false);

  await page.keyboard.press('Alt+Tab');
  await expect.poll(() => desktop.focusedId()).toBe(game.id);
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement), { message: 'now it does' }).toBe(true);
});
