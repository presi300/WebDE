// The desktop over slow and uneven connections (support/link.ts).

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
    // Opened again past 10 s; the new one hangs (nothing goes through) until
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
});
