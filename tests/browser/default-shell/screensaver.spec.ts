// The screensaver and animated wallpapers: starting, what keeps it away,
// coming back, and the picture moving and coming to rest.

import type { Page } from '@playwright/test';
import { difference, picture } from '../support/backdrop.ts';
import { Desktop } from '../support/desktop.ts';
import { expect, test } from '../support/test.ts';

const start = (page: Page) => page.evaluate(() => webde.saver.start());
const phase = (page: Page) => page.evaluate(() => webde.saver.phase);
const time = (page: Page) => page.locator('.saver-time time');
/** Start after this long without the user. */
const startAfter = (page: Page, seconds: number) => page.evaluate((s) => webde.shell.update((c) => { c.saver.minutes = s / 60; return c; }), seconds);
const streamed = (page: Page) => page.evaluate(() => (webde.manager.active as unknown as { visible: boolean }).visible);

test('leaves the wallpaper and the time; what ends it reaches nothing', async ({ desktop, page }) => {
  const apps = (await desktop.bar.locator('button').first().boundingBox())!;
  await start(page);
  await expect(time(page)).toHaveText(/\d+:\d\d/);
  await expect(page.locator('#root')).toHaveCSS('opacity', '0');
  await expect.poll(() => streamed(page), 'the windows aren’t sent meanwhile').toBe(false);

  // A click on the Apps button, which nobody can see now.
  const click = () => page.mouse.click(apps.x + apps.width / 2, apps.y + apps.height / 2);
  await click();
  await expect.poll(() => phase(page)).toBe('off');
  await expect(page.locator('#root')).toHaveCSS('opacity', '1');
  expect(await streamed(page)).toBe(true);
  await expect(desktop.launcher).toBeHidden();
  await click();
  await expect(desktop.launcher, 'the next one counts').toBeVisible();
});

test('the key that ends it isn’t typed, and the app still has the keyboard', async ({ desktop, page, webde }) => {
  await desktop.newWindow(() => desktop.spawn(`foot sh -c 'read line; echo "$line" > ${webde.folder}/typed; sleep 1000'`));
  await page.keyboard.type('a');
  await start(page);
  await expect(time(page)).toBeVisible();
  await page.keyboard.press('x');
  await expect.poll(() => phase(page)).toBe('off');
  await page.keyboard.type('b\n');
  expect((await desktop.waitFile(`${webde.folder}/typed`)).trim()).toBe('ab');
});

test('starts by itself, unless an app keeps the screen on', async ({ desktop, page }) => {
  await startAfter(page, 1);
  await expect(time(page)).toBeVisible();
  await page.mouse.move(300, 300);
  await page.waitForTimeout(1200); // (the hand leaving the mouse doesn't end it)
  await page.mouse.move(310, 310);
  await page.mouse.move(400, 400);
  await expect.poll(() => phase(page)).not.toBe('on');

  await startAfter(page, 600);
  await desktop.spawn(`gdbus call --session --dest org.freedesktop.impl.portal.desktop.webde --object-path /org/freedesktop/portal/desktop \
--method org.freedesktop.impl.portal.Inhibit.Inhibit /org/freedesktop/portal/desktop/request/1_1/v player '' 8 '{}'`);
  const kept = () => page.evaluate(() => webde.manager.active!.needsScreen);
  await expect.poll(kept).toBe(true);
  // A page that comes later hears of it, too.
  await desktop.reload();
  await expect.poll(kept).toBe(true);
  await startAfter(page, 1);
  await page.waitForTimeout(3000);
  expect(await phase(page)).toBe('off');
});

test.describe('animated wallpapers', () => {
  test.beforeEach(async ({ desktop }) => {
    await desktop.openSettings('appearance');
    await desktop.settings.card('theme.wallpaper', 'shader:tides').click();
    await expect(desktop.wallpaper, 'the picture is behind the desktop').toHaveCSS('background-image', 'none');
  });

  test('moves as the screensaver, then comes to rest, and stays there', async ({ desktop, page }) => {
    const animate = desktop.settings.setting('wallpaper.animate');
    await animate.getByText('On', { exact: true }).click();
    const before = await picture(page);
    await page.waitForTimeout(300);
    expect(await picture(page), 'still while working').toBe(before);
    await start(page);
    // (Fewer pixels alone change it a little.)
    await expect.poll(async () => difference(await picture(page), before), { timeout: 20_000 }).toBeGreaterThan(0.5);
    await page.keyboard.press('x');
    await expect.poll(async () => {
      const now = await picture(page);
      await page.waitForTimeout(500);
      return now === await picture(page);
    }, { timeout: 20_000 }).toBe(true);
    const rest = await picture(page);
    expect(difference(rest, before)).toBeGreaterThan(0.2);
    await desktop.reload();
    await expect(desktop.wallpaper).toHaveCSS('background-image', 'none');
    expect(difference(await picture(page), rest), 'the same after a reload').toBeLessThan(0.1);
  });

  test('moves while a session is to be chosen, and rests once it is', async ({ desktop, page, webde: server }) => {
    await desktop.settings.setting('wallpaper.animate').getByText('On', { exact: true }).click();
    await expect.poll(() => server.read('config/shell.json')).toContain('shader:tides');
    const tab = await page.context().newPage();
    await tab.goto(server.url);
    const other = new Desktop(tab, server);
    await expect(other.picker).toBeVisible();
    await expect(other.wallpaper).toHaveCSS('background-image', 'none');
    const first = await picture(tab);
    await expect.poll(async () => difference(await picture(tab), first), { timeout: 20_000 }).toBeGreaterThan(0.5);
    await other.newSession();
    await expect.poll(async () => {
      const now = await picture(tab);
      await tab.waitForTimeout(500);
      return now === await picture(tab);
    }, { timeout: 20_000 }).toBe(true);
  });

  test('turned off here, it stands still', async ({ desktop, page }) => {
    const animate = desktop.settings.setting('wallpaper.animate');
    await animate.getByText('Off', { exact: true }).click();
    const before = await picture(page);
    await start(page);
    await expect(time(page)).toBeVisible();
    await page.waitForTimeout(1500);
    expect(await picture(page)).toBe(before);
  });

  test('its speed is tested, and said', async ({ desktop }) => {
    const speed = desktop.settings.setting('wallpaper.speed');
    await speed.getByRole('button', { name: 'Test' }).click();
    // (A machine without a GPU, busy with other tests, can be too slow.)
    await expect(speed.getByRole('status')).toContainText(/Tides is (light|fine|heavy|too slow) on this device: .* ms per frame/, { timeout: 20_000 });
    await desktop.settings.card('theme.wallpaper', 'dusk').click();
    await expect(speed, 'only for animated ones').toHaveCount(0);
  });
});

test('the screen isn’t kept on by an answer that comes too late', async ({ desktop: { page } }) => {
  const locks = await page.evaluate(async () => {
    const asked: (() => void)[] = [];
    let held = 0;
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: {
      request: () => new Promise((done) => asked.push(() => {
        held++;
        done(Object.assign(new EventTarget(), { release: async () => { held--; } }));
      })),
    } });
    const session = webde.manager.active as any, answer = async () => { asked.shift()?.(); await new Promise((r) => setTimeout(r)); };
    const seen: number[] = [];
    // A video that stops before the browser has answered.
    session.wakeLock(true);
    session.wakeLock(false);
    await answer();
    seen.push(held);
    // Two that start: one lock, which goes with them.
    session.wakeLock(true);
    session.wakeLock(true);
    await answer();
    await answer();
    seen.push(held);
    session.wakeLock(false);
    seen.push(held);
    return seen;
  });
  expect(locks).toEqual([0, 1, 0]);
});
