// Windows sent as video, as they look on the page.

import { expect, test } from '../support/test.ts';

/** The tiles the app's squares are on (src/picture/lossy.rs), [x, y, w, h]. */
const SQUARE = [320, 160, 160, 96], SECOND = [0, 256, 160, 96];

for (const [what, mode, squares] of [
  ['something moving', 'moving', [SQUARE]],
  ['two things moving', 'moving-two', [SQUARE, SECOND]],
] as const) {
  test(`what holds still next to ${what} is shown exactly`, async ({ desktop }) => {
    const { page } = desktop;
    const app = await desktop.startTestApp(mode);
    const window = await desktop.window(`protocols ${mode}`);
    const canvas = window.frame.locator('canvas').first();
    /** How many of the window's pixels, but for those around the squares,
     * aren't the app's stripes; and a pixel of the first square. */
    const look = () => canvas.evaluate((c: HTMLCanvasElement, squares) => {
      const ctx = new OffscreenCanvas(c.width, c.height).getContext('2d')!;
      ctx.drawImage(c, 0, 0);
      const { data } = ctx.getImageData(0, 0, c.width, c.height);
      let wrong = 0;
      for (let y = 0; y < c.height; y++) {
        for (let x = 0; x < c.width; x++) {
          if (squares.some(([left, top, w, h]) => x >= left && x < left + w && y >= top && y < top + h)) continue;
          const want = x % 2 ? [255, 255, 0, 255] : [0, 0, 255, 255];
          if (want.some((v, i) => data[(y * c.width + x) * 4 + i] !== v)) wrong++;
        }
      }
      return { wrong, square: [...data.slice((200 * c.width + 400) * 4, (200 * c.width + 400) * 4 + 3)].join() };
    }, squares);
    app.do('start');
    await page.waitForTimeout(1600);
    await expect.poll(async () => (await look()).wrong, { timeout: 10_000 }).toBe(0);
    const seen = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const { wrong, square } = await look();
      expect(wrong, 'it stays so').toBe(0);
      seen.add(square);
      await page.waitForTimeout(40);
    }
    expect(seen.size, 'the square moves on').toBeGreaterThan(5);
    expect(await page.evaluate(() => webde.manager.active!.stats!.video), 'as video').toBe(true);
    app.do('stop');
  });
}
