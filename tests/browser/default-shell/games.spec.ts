// The panel over a game (Super+G): its settings, its figures, and widgets
// kept on screen while playing.

import { expect, test } from '../support/test.ts';
import type { Desktop } from '../support/desktop.ts';

/** A full-screen window, in front. */
async function play(desktop: Desktop) {
  const app = await desktop.openTerminal();
  await desktop.page.evaluate((id) => { const s = webde.manager.active!; s.setFullscreen(s.wins.get(id)!, true); }, app.id);
  await expect.poll(() => desktop.page.evaluate(() => webde.manager.active!.fullscreenShown)).toBe(true);
  return app;
}

test('Super+G opens the panel over a full-screen window; Escape or a click goes back', async ({ desktop }) => {
  const { page } = desktop;
  const app = await play(desktop);
  const panel = page.getByRole('dialog', { name: 'Game settings' });
  await page.keyboard.press('Meta+KeyG');
  await expect(panel).toContainText('keeps running');
  await expect(panel.locator('.game-figures')).toContainText('fps');
  const front = () => page.evaluate(() => webde.manager.active!.focusedId);
  expect(await front(), 'the game stays in front').toBe(app.id);
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await page.keyboard.press('Meta+KeyG');
  await page.mouse.click(300, 400);
  await expect(panel).toBeHidden();
  await page.keyboard.press('Meta+KeyG');
  await page.keyboard.press('Meta+KeyG');
  await expect(panel).toBeHidden();
  expect(await front()).toBe(app.id);
});

test('the panel fits a laptop’s browser window; lower, its title and buttons stay in view', async ({ desktop }) => {
  const { page } = desktop;
  await page.setViewportSize({ width: 1366, height: 650 });
  await play(desktop);
  await page.keyboard.press('Meta+KeyG');
  const panel = page.getByRole('dialog', { name: 'Game settings' });
  const hidden = () => panel.locator('.game-body').evaluate((b) => b.scrollHeight - b.clientHeight);
  await expect(panel.locator('.game-figures')).toContainText('fps');
  expect(await hidden(), 'nothing to scroll').toBe(0);
  await page.setViewportSize({ width: 1366, height: 450 });
  await expect.poll(hidden).toBeGreaterThan(0);
  await expect(panel.getByRole('button', { name: 'Close' })).toBeInViewport({ ratio: 1 });
  await expect(panel.getByRole('button', { name: 'All settings' })).toBeInViewport({ ratio: 1 });
});

test('a lower resolution for games is applied at once, and can be reset', async ({ desktop }) => {
  const { page } = desktop;
  const app = await play(desktop);
  const width = () => page.evaluate((id) => (webde.manager.active!.net as any)?.games?.resolution ?? null, app.id);
  await page.keyboard.press('Meta+KeyG');
  const panel = page.getByRole('dialog', { name: 'Game settings' });
  const row = panel.locator('.game-row').filter({ hasText: 'Resolution' });
  await row.getByRole('slider').fill('50');
  await row.getByRole('slider').press('ArrowLeft');
  await expect.poll(width).toBe(0.45);
  await row.getByRole('button', { name: 'Reset Resolution' }).click();
  await expect.poll(width).toBe(null);
});

test('figures and widgets stay on screen while playing, out of the way', async ({ desktop }) => {
  const { page } = desktop;
  await play(desktop);
  await page.keyboard.press('Meta+KeyG');
  const panel = page.getByRole('dialog', { name: 'Game settings' });
  await panel.getByRole('switch', { name: 'Keep statistics on screen' }).click();
  // Any widget can go there, and stay.
  await panel.getByRole('button', { name: 'Add widgets…' }).click();
  const picker = page.getByRole('dialog', { name: 'Add widgets' });
  await picker.getByRole('radio', { name: /^Clock/ }).click();
  await picker.getByRole('button', { name: 'Add over games' }).click();
  await expect(panel, 'still open').toBeVisible();
  const over = page.locator('.over-game');
  const clock = over.locator('.frame-clock');
  await clock.hover();
  await clock.getByRole('button', { name: 'Clock settings' }).click();
  await page.getByRole('switch', { name: 'Keep on screen while playing' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Clock settings' })).toBeHidden();
  await expect(clock.getByRole('button', { name: 'Clock settings' }), 'the panel has the keyboard again').toBeFocused();
  await expect(panel, 'Escape closed the widget’s settings only').toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();

  await expect(over.locator('.kind-stats.size-XS')).toContainText('fps');
  await expect(clock).toHaveText(/\d:\d\d/);
  const at = (await clock.boundingBox())!;
  const hit = await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('.over-game'), [at.x + 20, at.y + 20]);
  expect(hit, 'clicks go to the game').toBe(false);

  // On the desktop they aren't there.
  await page.evaluate(() => { const s = webde.manager.active!; s.setFullscreen(s.wins.get(s.focusedId!)!, false); });
  await expect(over).toHaveCount(0);
});
