// The overview (Super+W): all windows side by side, and the desktops.

import { expect, test } from '../support/test.ts';
import type { AppWindow, Desktop } from '../support/desktop.ts';

let first: AppWindow, second: AppWindow;

test.beforeEach(async ({ desktop }) => {
  first = await desktop.openTerminal();
  second = await desktop.openTerminal();
});

const overview = (desktop: Desktop) => desktop.page.locator('.overview');
const cards = (desktop: Desktop) => overview(desktop).locator('.k-wcard');

async function open(desktop: Desktop) {
  await desktop.page.keyboard.press('Meta+w');
  await expect(cards(desktop)).toHaveCount(2);
  await expect(overview(desktop).getByRole('searchbox')).toBeFocused();
}

test('windows don’t overlap, and none is bigger than it is', async ({ desktop }) => {
  await open(desktop);
  await expect(async () => { // once its opening animation is over
    const [a, b] = await Promise.all([0, 1].map(async (i) => (await cards(desktop).nth(i).boundingBox())!));
    const apart = a.x + a.width <= b.x + 1 || b.x + b.width <= a.x + 1 || a.y + a.height <= b.y + 1 || b.y + b.height <= a.y + 1;
    expect(apart).toBe(true);
    for (const card of [a, b]) {
      expect(card.x).toBeGreaterThanOrEqual(0);
      expect(card.y).toBeGreaterThanOrEqual(0);
      expect(card.x + card.width).toBeLessThanOrEqual(1280);
      expect(card.y + card.height).toBeLessThanOrEqual(760);
    }
  }).toPass({ timeout: 3000 });
  const own = (await first.state())!.geo!.w;
  const still = (await overview(desktop).locator(`.overview-item[data-id="${first.id}"] .k-wcard-still`).boundingBox())!;
  expect(still.width).toBeLessThanOrEqual(own + 1);
});

test('works by keyboard: typing, Escape, the arrows and Enter', async ({ desktop }) => {
  const { keyboard } = desktop.page;
  await open(desktop);
  await keyboard.type('zzqq');
  await expect(overview(desktop).locator('.overview-empty')).toContainText('zzqq');
  await keyboard.press('Escape');
  await expect(cards(desktop)).toHaveCount(2);

  const picked = () => overview(desktop).locator('.overview-item', { has: desktop.page.locator('.k-wcard.k-active') }).getAttribute('data-id').then(Number);
  const before = await picked();
  await keyboard.press('ArrowRight');
  await expect.poll(picked).not.toBe(before);
  const now = await picked();
  await keyboard.press('Enter');
  await expect(overview(desktop)).toBeHidden();
  expect(await desktop.focusedId()).toBe(now);
});

test('opens from the desktop’s menu; a click beside the windows closes it', async ({ desktop }) => {
  await desktop.openMenu(desktop.wallpaper, { x: 1200, y: 600 });
  await desktop.chooseFromMenu(/^Show all windows/);
  await expect(cards(desktop)).toHaveCount(2);
  await desktop.page.mouse.click(4, 700);
  await expect(overview(desktop)).toBeHidden();
});

test.describe('virtual desktops', () => {
  const pager = (desktop: Desktop) => desktop.bar.locator('.desk-btn');
  const strip = (desktop: Desktop) => overview(desktop).locator('.ov-desk');
  const shown = (desktop: Desktop) => desktop.page.evaluate(() => webde.manager.active!.desks);

  /** Move the second window to a new desktop: drop it on the + . */
  async function dropOnNewDesktop(desktop: Desktop) {
    await open(desktop);
    await expect(strip(desktop), 'this desktop, and +').toHaveCount(2);
    const plus = (await overview(desktop).locator('.ov-desk.add .ov-desk-pic').boundingBox())!;
    await desktop.drag(overview(desktop).locator(`.overview-item[data-id="${second.id}"] .k-wcard-main`), { x: plus.x + plus.width / 2, y: plus.y + plus.height / 2 });
    await second.expect({ desk: 1 });
  }

  test('a window dropped on + goes to a new one', async ({ desktop }) => {
    await expect(pager(desktop), 'no pager while there’s one').toHaveCount(0);
    await dropOnNewDesktop(desktop);
    await expect(cards(desktop)).toHaveCount(1);
    await expect(strip(desktop)).toHaveCount(3);
    await expect(strip(desktop).nth(1).locator('.ov-desk-win'), 'it’s in the new one’s picture').toHaveCount(1);
    await expect(overview(desktop).getByRole('searchbox'), 'the keyboard is back in the search').toBeFocused();
    await expect(pager(desktop)).toHaveCount(2);

    await desktop.page.keyboard.press('Escape');
    await expect(second.frame, 'hidden here').toHaveClass(/off-desk/);
    await second.expect({ hiddenSent: true }, 'the session knows nobody sees it');
  });

  test('moving windows and going there from menus, keys and the pager', async ({ desktop }) => {
    await dropOnNewDesktop(desktop);
    await desktop.page.keyboard.press('Escape');
    await desktop.openMenu(first.titleBar);
    await desktop.chooseFromMenu(/^Move to desktop/);
    await desktop.chooseFromMenu('Desktop 2');
    await first.expect({ desk: 1 });

    await desktop.page.keyboard.press('Control+Meta+ArrowRight');
    await expect.poll(() => shown(desktop)).toMatchObject({ current: 1 });
    await expect(first.frame).not.toHaveClass(/off-desk/);
    expect([first.id, second.id], 'its front window has the keyboard').toContain(await desktop.focusedId());
    await pager(desktop).first().click();
    await expect.poll(() => shown(desktop)).toMatchObject({ current: 0 });
  });

  test('are kept over a reload; removing one brings its windows here', async ({ desktop }) => {
    await dropOnNewDesktop(desktop);
    await desktop.page.keyboard.press('Escape');
    await desktop.reload();
    await expect.poll(() => shown(desktop)).toMatchObject({ count: 2 });
    await second.expect({ desk: 1 });

    await desktop.openMenu(pager(desktop).nth(1));
    await desktop.chooseFromMenu(/^Remove Desktop 2/);
    await second.expect({ desk: 0 });
    await expect(second.frame).not.toHaveClass(/off-desk/);
    await expect(pager(desktop)).toHaveCount(0);
  });
});
