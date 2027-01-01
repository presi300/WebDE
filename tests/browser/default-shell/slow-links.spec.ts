// The desktop over slow and uneven connections (support/link.ts).

import { writeFileSync } from 'node:fs';
import { Desktop } from '../support/desktop.ts';
import { over, LINKS, type Link } from '../support/link.ts';
import { expect, test as base } from '../support/test.ts';

const test = base.extend<{ link: Link; far: Desktop }>({
  link: [LINKS.wifi, { option: true }],
  /** The desktop, reached over `link`. */
  far: async ({ page, webde, link }, use) => {
    const way = await over(link, webde.loginLink());
    await page.goto(way.url);
    const desktop = new Desktop(page, webde);
    await desktop.newSession();
    await use(desktop);
    way.stop();
  },
});

const net = (desktop: Desktop) => desktop.page.evaluate(() => webde.manager.active!.net!);

test('a quiet window over Wi-Fi that naps isn’t a slow connection', async ({ far }) => {
  await far.newWindow(() => far.spawn("foot sh -c 'while :; do date +%N; sleep 0.4; done'"));
  await far.page.waitForTimeout(4000); // all that opening it took
  for (let i = 0; i < 10; i++) {
    const { congested, slow, rtt_ms } = await net(far);
    expect(congested, `after ${rtt_ms} ms`).toBe(false);
    expect(slow?.ago ?? 99, 'nothing new slowed it down').toBeGreaterThan(0);
    await far.page.waitForTimeout(500);
  }
});

test.describe('on a phone', () => {
  test.use({ link: LINKS.mobile, deviceScaleFactor: 2 });

  test('a big see-through window that scrolls keeps up', async ({ far }) => {
    await far.openScrolling({ columns: 35, options: '--maximized' });
    await far.page.waitForTimeout(6000); // its first pictures, and the link's speed found out
    const seen: { fps: number; late: number }[] = [];
    for (let i = 0; i < 6; i++) {
      await far.page.waitForTimeout(1000);
      seen.push({ fps: await far.page.evaluate(() => webde.manager.active!.stats!.fps), late: (await net(far)).rtt_ms });
    }
    const middle = (of: 'fps' | 'late') => seen.map((s) => s[of]).sort((a, b) => a - b)[3];
    expect(middle('fps'), JSON.stringify(seen)).toBeGreaterThan(12);
    expect(middle('late'), JSON.stringify(seen)).toBeLessThan(500);
  });
});

// What made the desktop slow to open far from its server: a new connection for
// every file, each a few trips there and back, and files sent whole.
test('the page and the launcher take few connections, and little is sent', async ({ page, webde: server }) => {
  const way = await over(LINKS.far, server.loginLink());
  await page.goto(way.url);
  const desktop = new Desktop(page, server);
  await desktop.newSession();
  await page.waitForTimeout(1000);
  const { used } = way;
  expect(used.bytes, 'the page, compressed').toBeLessThan(900e3);
  await desktop.openLauncher();
  await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('.app-menu img')].every((i) => i.complete));
  // (Browsers open six at most for a server, WebSockets apart, and may make
  // one again.)
  expect(used.connections).toBeLessThan(16);
  way.stop();
});

test('Settings opens with what the page knows, before the server answers', async ({ far }) => {
  // (Its code is loaded once the desktop has been there for a few seconds.)
  await far.page.waitForResponse(/Settings-.*\.js/, { timeout: 15_000 });
  await far.page.route('**/api/config', () => {}); // never answered
  await far.openSettings('sessions', 'stream.max_fps');
  await expect(far.settings.setting('stream.max_fps')).toBeVisible();
});

test.describe('a network that goes away', () => {
  // The page's requests fail while it's gone.
  test.use({ expectedErrors: [/net::ERR_/] });

  test('is reported, and the session comes back with it', async ({ page, webde: server }) => {
    const way = await over(LINKS.vpn, server.loginLink());
    await page.goto(way.url);
    const desktop = new Desktop(page, server);
    await desktop.newSession();
    const status = desktop.bar.locator('.quick-btn .k-status'), notice = page.locator('.notice-pill');
    way.cut(true);
    // The socket stays open: nothing comes, which is what says so.
    await expect(status).toHaveAttribute('title', /^Connection lost for \d+ s/, { timeout: 10_000 });
    await expect(notice).toContainText(/^Connection lost for \d+ s\. Reconnecting…$/);
    await expect(status.locator('.k-dot-critical')).toBeVisible();
    // Opened again; the new one hangs (nothing goes through) until
    // it's given up on and tried again.
    await page.waitForTimeout(12_000);
    await expect(notice).toContainText('Connection lost for');
    way.cut(false);
    await desktop.waitConnected();
    await expect(notice).toHaveCount(0);

    // Gone for long (as if for minutes): back, the tab offers the sessions.
    way.cut(true);
    await expect(status).toHaveAttribute('title', /^Connection lost/, { timeout: 10_000 });
    await page.evaluate(() => { webde.manager.active!.lostSince = Date.now() - 6 * 60_000; });
    way.cut(false);
    await expect(desktop.picker).toBeVisible({ timeout: 30_000 });
    way.stop();
  });

  test('leaves the windows as they were, and those closed meanwhile go', async ({ page, webde: server }) => {
    const way = await over(LINKS.vpn, server.loginLink());
    await page.goto(way.url);
    const desktop = new Desktop(page, server);
    await desktop.newSession();
    const stays = await desktop.newWindow(() => desktop.spawn('foot'));
    const goes = await desktop.newWindow(() => desktop.spawn(`foot sh -c 'until [ -e ${server.folder}/close ]; do sleep 0.2; done'`));
    // (Opening, it grows to its size.)
    await stays.frame.evaluate((frame) => Promise.all(frame.getAnimations().map((a) => a.finished)));
    const place = await stays.frame.boundingBox();
    await page.waitForTimeout(1000);
    way.cut(true);
    await expect.poll(() => page.evaluate(() => webde.manager.active!.lostSince), { timeout: 15_000 }).not.toBeNull();
    await expect(stays.frame).toBeVisible();
    await expect(goes.frame).toBeVisible();
    writeFileSync(`${server.folder}/close`, '');
    await page.waitForTimeout(1000);
    // Whether there was a picture in the window at each of the screen's refreshes from here on.
    await stays.frame.evaluate((frame) => {
      const seen: boolean[] = (window as any).seen = [];
      const copy = document.createElement('canvas');
      copy.width = copy.height = 1;
      const context = copy.getContext('2d', { willReadFrequently: true })!;
      const look = () => {
        context.clearRect(0, 0, 1, 1);
        const at = document.querySelector(`.window[data-id="${(frame as HTMLElement).dataset.id}"]`);
        for (const canvas of at?.querySelectorAll('canvas') ?? []) if (canvas.width && canvas.height) context.drawImage(canvas, 0, 0, 1, 1);
        seen.push(context.getImageData(0, 0, 1, 1).data[3] > 200);
        requestAnimationFrame(look);
      };
      look();
    });
    way.cut(false);
    await desktop.waitConnected();
    await expect(goes.frame).toHaveCount(0);
    await stays.waitDrawn();
    expect(await stays.frame.boundingBox()).toEqual(place);
    // Its own picture took the old one's place.
    await expect(stays.frame.locator('canvas')).toHaveCount(1);
    const seen = await page.evaluate(() => (window as any).seen as boolean[]);
    expect(seen.length).toBeGreaterThan(10);
    expect(seen.filter((there) => !there), 'refreshes without a picture').toHaveLength(0);
    way.stop();
  });

  test('is noticed at once when the network says it’s back', async ({ page, webde: server }) => {
    const way = await over(LINKS.vpn, server.loginLink());
    await page.goto(way.url);
    const desktop = new Desktop(page, server);
    await desktop.newSession();
    way.cut(true);
    // Until an attempt hangs that has long to go.
    await page.waitForTimeout(13_000);
    way.cut(false);
    const since = Date.now();
    await page.evaluate(() => { window.dispatchEvent(new Event('online')); });
    await desktop.waitConnected();
    expect(Date.now() - since).toBeLessThan(2500);
    way.stop();
  });
});
