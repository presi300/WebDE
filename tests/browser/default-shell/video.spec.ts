// Windows sent as video, as they look on the page.

import { expect, test } from '../support/test.ts';

test('what holds still next to something moving is shown exactly', async ({ desktop }) => {
  const { page } = desktop;
  const app = await desktop.startTestApp('moving');
  const window = await desktop.window('protocols moving');
  const canvas = window.frame.locator('canvas').first();
  /** How many of the window's pixels, but for those around the square, aren't
   * the app's stripes; and a pixel of the square. */
  const look = () => canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = new OffscreenCanvas(c.width, c.height).getContext('2d')!;
    ctx.drawImage(c, 0, 0);
    const { data } = ctx.getImageData(0, 0, c.width, c.height);
    let wrong = 0;
    for (let y = 0; y < c.height; y++) {
      for (let x = 0; x < c.width; x++) {
        if (x >= 320 && x < 480 && y >= 160 && y < 256) continue;
        const want = x % 2 ? [255, 255, 0] : [0, 0, 255];
        if (want.some((v, i) => data[(y * c.width + x) * 4 + i] !== v)) wrong++;
      }
    }
    return { wrong, square: [...data.slice((200 * c.width + 400) * 4, (200 * c.width + 400) * 4 + 3)].join() };
  });
  app.do('start');
  await page.waitForTimeout(1600);
  await expect.poll(async () => (await look()).wrong, { timeout: 10_000 }).toBe(0);
  const squares = new Set<string>();
  for (let i = 0; i < 20; i++) {
    const { wrong, square } = await look();
    expect(wrong, 'it stays so').toBe(0);
    squares.add(square);
    await page.waitForTimeout(40);
  }
  expect(squares.size, 'the square moves on').toBeGreaterThan(5);
  expect(await page.evaluate(() => webde.manager.active!.stats!.video), 'as video').toBe(true);
  app.do('stop');
});
