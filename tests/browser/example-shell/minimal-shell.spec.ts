// The example shell, web/examples/minimal-shell: proof that a shell can be
// built on the client library alone (docs/SHELLS.md).

import { expect, test } from '../support/test.ts';
import { PASSWORD, ROOT, WebDE } from '../support/webde.ts';

test('logs in, and opens, moves and closes a window that takes keys', async ({ page, pageErrors }) => {
  // A WebDE that serves this shell and has no password yet. The terminal its
  // button starts is a setting of the shell's own, given as a default here.
  const webde = await WebDE.start({
    WEBDE_SHELL_DIR: `${ROOT}/web/examples/minimal-shell/dist`,
    WEBDE__SHELLS__MINIMAL__terminal: 'foot --title minimal-term --override locked-title=yes', // (the user's shell sets one too)
  });
  try {
    await page.goto(webde.loginLink());
    await page.locator('.login input').fill(PASSWORD);
    await page.keyboard.press('Enter');
    await page.locator('.picker').getByRole('button', { name: 'New session' }).click();
    await expect(page.locator('.bar .status')).toHaveText(/: open$/, { timeout: 30_000 });
    await page.locator('.bar').getByRole('button', { name: 'Terminal' }).click();

    const window = page.locator('.win');
    await expect.poll(() => window.locator('canvas').first().evaluate((canvas: HTMLCanvasElement) => canvas.width), { timeout: 20_000 }).toBeGreaterThan(0);
    await expect(page.locator('.bar').getByRole('button', { name: 'minimal-term' })).toBeVisible();
    const desk = (await page.locator('.desk').boundingBox())!, opened = (await window.boundingBox())!;
    expect([opened.x - desk.x, opened.y - desk.y], 'where the shell’s window policy puts it').toEqual([16, 16]);

    await page.mouse.move(opened.x + 60, opened.y + 14); // on its title bar
    await page.mouse.down();
    await page.mouse.move(opened.x + 210, opened.y + 94, { steps: 10 });
    await page.mouse.up();
    await expect.poll(() => window.boundingBox()).toMatchObject({ x: opened.x + 150, y: opened.y + 80 });

    await window.click();
    await page.keyboard.type(`touch ${webde.folder}/typed\n`, { delay: 5 });
    await expect.poll(() => webde.read('typed'), 'typed keys reach the terminal').not.toBeNull();
    await window.locator('.title button').click();
    await expect(window).toHaveCount(0);

    // Its settings have a file of their own.
    const status = await page.evaluate(() => fetch('/api/shell/minimal', {
      method: 'PUT', headers: { 'X-WebDE': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ terminal: 'foot' }),
    }).then((reply) => reply.status));
    expect(status).toBe(200);
    expect(JSON.parse(webde.read('config/shell-minimal.json')!)).toEqual({ terminal: 'foot' });
    expect(webde.read('config/shell.json'), 'the default shell’s is left alone').toBeNull();
  } finally {
    pageErrors.stop();
    await webde.stop();
    webde.remove();
  }
});
