// The welcome tour: it opens for someone new, once, and shows what's there.

import { expect, test } from '../support/test.ts';
import type { Page } from '@playwright/test';

test.use({ tour: true });

const card = (page: Page) => page.locator('.k-coach');
const button = (page: Page, name: string) => card(page).getByRole('button', { name, exact: true });
const saved = (page: Page) => page.evaluate(() => fetch('/api/shell').then((r) => r.json()).then((r) => r.user.tour ?? null));

/** The card is on screen, and beside what's lit rather than over it. */
async function expectBeside(page: Page, selector: string) {
  await expect(card(page)).toBeInViewport({ ratio: 1 });
  await expect.poll(() => page.evaluate((selector) => {
    const box = (s: string) => document.querySelector(s)!.getBoundingClientRect();
    const lit = box('.k-coach-lit'), target = box(selector), card = box('.k-coach');
    const over = card.left < target.right && card.right > target.left && card.top < target.bottom && card.bottom > target.top;
    return { lit: Math.abs(lit.left + 3 - target.left) < 1 && Math.abs(lit.right - 3 - target.right) < 1, over };
  }, selector)).toEqual({ lit: true, over: false });
}

test('someone new is shown around once', async ({ desktop }) => {
  const { page } = desktop;
  await expect(card(page)).toContainText('Welcome to WebDE');
  await expect(button(page, 'Show me around')).toBeFocused();
  // By keyboard: the button stays where the keyboard is.
  await page.keyboard.press('Enter');
  for (const [i, [title, at]] of ([
    ['Start an app', '.menu-btn'], ['Switch between windows', '.task-icons'], ['Sound and connection', '.quick-btn'], ['Continue on any device', '.sessions-btn'],
  ] as const).entries()) {
    await expect(card(page)).toContainText(title);
    await expect(card(page)).toContainText(`${i + 1} of 6`);
    await expectBeside(page, at);
    await page.keyboard.press('Enter');
  }
  await expect(card(page)).toContainText('Make it yours');
  await button(page, 'Back').click();
  await expect(card(page)).toContainText('Continue on any device');
  await button(page, 'Next').click();
  await button(page, 'Next').click();
  await button(page, 'Done').click();
  await expect(card(page)).toHaveCount(0);
  await expect.poll(() => saved(page)).toEqual({ desktop: true });
  await desktop.reload();
  await page.waitForTimeout(500);
  await expect(card(page), 'only once').toHaveCount(0);

  // Again, from Settings; a step whose widget is gone is left out.
  await page.evaluate(() => webde.shell.update((c) => { c.bars[0].widgets = c.bars[0].widgets.filter((w: { type: string }) => w.type !== 'sessions'); return c; }));
  await desktop.openSettings('about');
  await desktop.settings.window.getByRole('button', { name: 'Start the tour' }).click();
  await button(page, 'Show me around').click();
  await expect(card(page)).toContainText('1 of 5');
  await page.keyboard.press('Escape');
  await expect(card(page)).toHaveCount(0);
});

test('skipping it is for good, and resetting the desktop doesn’t bring it back', async ({ desktop }) => {
  const { page } = desktop;
  await button(page, 'Skip').click();
  await expect(card(page)).toHaveCount(0);
  await page.evaluate(() => (webde.shell as unknown as { reset(): void }).reset());
  await expect.poll(() => saved(page)).toEqual({ desktop: true });
  await expect(card(page)).toHaveCount(0);
});

test('it waits while a window is full screen', async ({ desktop }) => {
  const { page } = desktop;
  await expect(card(page)).toBeVisible();
  const app = await desktop.openTerminal();
  const full = (on: boolean) => page.evaluate(([id, on]) => { const s = webde.manager.active!; s.setFullscreen(s.wins.get(id as number)!, on as boolean); }, [app.id, on] as const);
  await full(true);
  await expect(card(page)).toHaveCount(0);
  await full(false);
  await expect(card(page)).toBeVisible();
});

test('a phone has a tour of its own', async ({ desktop }) => {
  const { page } = desktop;
  await button(page, 'Skip').click();
  await page.setViewportSize({ width: 390, height: 780 });
  await page.evaluate(() => webde.manager.create(undefined, true));
  await expect(card(page)).toContainText('on your phone', { timeout: 30_000 });
  await button(page, 'Show me around').click();
  for (const at of ['.m-search', '.m-status', '.m-nav']) {
    await expectBeside(page, at);
    await button(page, at === '.m-nav' ? 'Done' : 'Next').click();
  }
  await expect.poll(() => saved(page)).toEqual({ desktop: true, phone: true });
});

test('someone who used WebDE before there was a tour doesn’t get it', async ({ page, webde: server }) => {
  await page.goto(server.loginLink());
  await page.evaluate(() => fetch('/api/shell', { method: 'PUT', headers: { 'X-WebDE': '1' }, body: '{"saver":{"minutes":9}}' }));
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.locator('.picker').getByRole('button', { name: 'New session' }).click();
  await expect(page.locator('.bar .quick-btn .k-dot-ok')).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(500);
  await expect(card(page)).toHaveCount(0);
});
