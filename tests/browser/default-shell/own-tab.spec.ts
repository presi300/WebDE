// A window in a browser tab of its own: getting there, what it's like there,
// and the way back.

import type { Page } from '@playwright/test';
import { expect, test } from '../support/test.ts';
import { AppWindow, type Desktop } from '../support/desktop.ts';

/** Open a window in its own tab from its menu; the tab, once the window fills it. */
async function openTab(desktop: Desktop, window: AppWindow): Promise<Page> {
  const opened = desktop.page.context().waitForEvent('page');
  await desktop.openMenu(window.titleBar);
  await desktop.chooseFromMenu('Open in its own tab');
  const tab = await opened;
  await fills(tab, window.id);
  await window.expect({ inOwnTab: true });
  return tab;
}

/** The window is all the tab has, and the app took its size. */
async function fills(tab: Page, id: number) {
  await tab.waitForURL(/window=/);
  await tab.waitForFunction(() => typeof webde !== 'undefined' && webde.manager.active);
  const window = new AppWindow(tab, id);
  await window.waitDrawn();
  const { width, height } = tab.viewportSize()!;
  await expect.poll(() => window.frame.boundingBox()).toEqual({ x: 0, y: 0, width, height });
  await expect(window.titleBar).toHaveCount(0);
  await expect(tab.locator('.bar')).toHaveCount(0);
  // (A terminal's size may go in steps of a character.)
  await expect.poll(async () => width - (await window.state())!.geo!.w, { message: 'the app’s width' }).toBeLessThanOrEqual(12);
}

const controls = (tab: Page) => tab.getByRole('toolbar', { name: 'This tab' });

test('from its menu and back, as it was', async ({ desktop }) => {
  const { page, webde } = desktop;
  const window = await desktop.openTerminal();
  await window.place(120, 90);
  const before = (await window.state())!;
  const tab = await openTab(desktop, window);
  await expect(window.frame, 'it’s not on the desktop').toHaveCount(0);

  // It gets the keys, and says what it is.
  const file = `${webde.folder}/typed`;
  await tab.bringToFront();
  await tab.mouse.click(300, 300);
  await tab.keyboard.type(`touch ${file}\n`);
  await desktop.waitFile(file);
  await expect.poll(() => tab.title()).not.toBe('WebDE');

  // The bar goes by itself, and comes back at the top edge.
  await expect(controls(tab)).toBeHidden({ timeout: 10_000 });
  await tab.mouse.move(640, 200);
  await tab.mouse.move(640, 0);
  await expect(controls(tab)).toBeVisible();
  const closed = tab.waitForEvent('close');
  await controls(tab).getByRole('button', { name: 'Return to the desktop' }).click();
  await closed;
  await page.bringToFront();
  await window.expect({ inOwnTab: false, x: before.x, y: before.y });
  await expect(window.frame).toBeVisible();
  await expect.poll(async () => (await window.state())!.geo, 'its size').toMatchObject({ w: before.geo!.w, h: before.geo!.h });
});

test('the bar marks it, and goes to its tab', async ({ desktop }) => {
  const { page } = desktop;
  const window = await desktop.openTerminal();
  const foot = desktop.taskIcon(/^foot/i), mark = foot.locator('.task-own-tab');
  await expect(mark).toHaveCount(0);
  const tab = await openTab(desktop, window);
  await page.bringToFront();
  await expect(mark).toBeVisible();
  await expect(foot).toHaveAccessibleName(/in its own tab/);
  await foot.hover();
  await expect(page.locator('.task-preview')).toContainText('Open in its own tab');
  await page.mouse.move(640, 300);

  // (The tab that's there, as it is: not another, and not loaded again.)
  await tab.evaluate(() => { (globalThis as any).same = true; });
  await foot.click();
  await page.waitForTimeout(500);
  expect(page.context().pages()).toHaveLength(2);
  expect(await tab.evaluate(() => (globalThis as any).same)).toBe(true);

  const closed = tab.waitForEvent('close');
  await desktop.openMenu(foot);
  await desktop.chooseFromMenu('Return to the desktop');
  await closed;
  await expect(mark).toHaveCount(0);
  await expect(window.frame).toBeVisible();
});

test('a reload of either page keeps it there; closing the tab brings it back', async ({ desktop }) => {
  const window = await desktop.openTerminal();
  const tab = await openTab(desktop, window);
  await tab.reload();
  await fills(tab, window.id);
  await desktop.reload();
  await window.expect({ inOwnTab: true });
  await expect(window.frame).toHaveCount(0);
  await tab.close();
  await window.expect({ inOwnTab: false });
  await expect(window.frame).toBeVisible();
});

test('a window that closes takes its tab along', async ({ desktop }) => {
  const window = await desktop.openTerminal();
  const tab = await openTab(desktop, window);
  const closed = tab.waitForEvent('close');
  await desktop.page.evaluate((id) => webde.manager.active!.close(webde.manager.active!.wins.get(id)!), window.id);
  await closed;
  await window.waitClosed();
});

test('a full-screen app is offered a tab, until told not to', async ({ desktop }) => {
  const { page } = desktop;
  const offer = page.locator('.top-pill.offer');
  const fullscreen = async (window: AppWindow) => {
    await desktop.openMenu(window.titleBar);
    await desktop.chooseFromMenu('Full screen');
    await window.expect({ fullscreen: true });
  };
  const first = await desktop.openTerminal();
  await fullscreen(first);
  await expect(offer).toBeVisible();
  const opened = page.context().waitForEvent('page');
  await offer.getByRole('button', { name: 'Open in its own tab' }).click();
  const tab = await opened;
  await fills(tab, first.id);
  // The app asked to be full screen, and is told it is.
  await expect.poll(async () => (await new AppWindow(tab, first.id).state())!.askedFull).toBe(true);
  await expect(offer).toHaveCount(0);
  await tab.close();
  await first.expect({ inOwnTab: false, fullscreen: true });
  await expect(offer, 'once per window').toHaveCount(0);
  await first.minimize();

  const second = await desktop.openTerminal();
  await fullscreen(second);
  await offer.getByRole('button', { name: 'Don’t ask again' }).click();
  await expect(offer).toHaveCount(0);
  expect(await page.evaluate(() => webde.shell.get().theme.offerTab)).toBe(false);
});

test('the same window in another tab: the first one can have it back', async ({ desktop }) => {
  const window = await desktop.openTerminal();
  const tab = await openTab(desktop, window);
  const other = await desktop.page.context().newPage();
  await other.goto(tab.url());
  await fills(other, window.id);
  const card = tab.getByRole('alertdialog');
  await expect(card).toContainText('open in another tab');
  await card.getByRole('button', { name: 'Open here' }).click();
  await expect(card).toBeHidden();
  await fills(tab, window.id);
  await expect(other.getByRole('alertdialog')).toBeVisible();
});
