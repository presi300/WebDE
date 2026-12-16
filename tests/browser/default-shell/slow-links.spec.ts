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
    await desktop.waitConnected();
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
