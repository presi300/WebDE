// WebDE as an installed app: the browser can install it, its window's title
// bar, and what it shows while the server doesn't answer.

import { expect, test } from '../support/test.ts';
import type { Desktop } from '../support/desktop.ts';

test('the browser finds nothing that stops installing it', async ({ desktop }) => {
  const { page } = desktop;
  const devtools = await page.context().newCDPSession(page);
  const manifest = await devtools.send('Page.getAppManifest');
  expect(manifest.errors).toEqual([]);
  expect(JSON.parse(manifest.data!)).toMatchObject({ name: 'WebDE', start_url: '/' });
  const { installabilityErrors } = await devtools.send('Page.getInstallabilityErrors');
  // (Tests run in a private window, and with WebDE's own certificate.)
  expect(installabilityErrors.map((e) => e.errorId).filter((id) => !['in-incognito', 'not-from-secure-origin'].includes(id))).toEqual([]);
  for (const { src, sizes } of JSON.parse(manifest.data!).icons.filter((icon: { type: string }) => icon.type === 'image/png')) {
    const size = await page.evaluate(async (src) => { const image = new Image(); image.src = src; await image.decode(); return `${image.naturalWidth}x${image.naturalHeight}`; }, src);
    expect(size, src).toBe(sizes);
  }
});

test.describe('its title bar', () => {
  const LEFT = 10, RIGHT = 140, HEIGHT = 40;
  /** As Chromium tells a page that may draw there. */
  test.beforeEach(({ page }) => page.addInitScript(([left, right, height]) => {
    const overlay = Object.assign(new EventTarget(), { visible: true, getTitlebarAreaRect: () => new DOMRect(left, 0, innerWidth - left - right, height) });
    Object.defineProperty(navigator, 'windowControlsOverlay', { value: overlay });
  }, [LEFT, RIGHT, HEIGHT]));

  const setEdge = (desktop: Desktop, edge: string) => desktop.page.evaluate((edge) => webde.shell.update((c) => { c.bars[0].edge = edge as typeof c.bars[0]['edge']; return c; }), edge);

  test('a strip is there without a bar at the top', async ({ desktop }) => {
    const strip = desktop.page.locator('.title-strip');
    await expect(strip).toHaveText(await desktop.page.evaluate(() => webde.manager.active!.name));
    expect((await strip.boundingBox())!.height).toBe(HEIGHT);
    expect((await desktop.page.locator('.desktop-area').boundingBox())!.y).toBe(HEIGHT);
  });

  test('a bar at the top sits in it, clear of the window’s buttons', async ({ desktop }) => {
    await setEdge(desktop, 'top');
    await expect(desktop.page.locator('.title-strip')).toHaveCount(0);
    const bar = (await desktop.bar.boundingBox())!;
    expect(bar.y).toBe(0);
    expect(bar.height).toBeGreaterThanOrEqual(HEIGHT);
    const inside = await desktop.bar.locator(':scope > *').evaluateAll((all) => all.map((x) => x.getBoundingClientRect()).map((r) => [r.left, r.right]));
    expect(Math.min(...inside.map(([left]) => left))).toBeGreaterThanOrEqual(LEFT);
    expect(Math.max(...inside.map(([, right]) => right))).toBeLessThanOrEqual(bar.width - RIGHT);
    // Chromium takes clicks on what moves the window, so never a button.
    const region = (selector: string) => desktop.bar.locator(selector).first().evaluate((x) => getComputedStyle(x).getPropertyValue('app-region'));
    expect(await region('.task-icons')).toBe('drag');
    expect(await desktop.bar.locator('button').evaluateAll((all) => all.filter((button) => {
      for (let x: Element | null = button; x; x = x.parentElement) {
        const region = getComputedStyle(x).getPropertyValue('app-region');
        if (region !== 'none') return region === 'drag';
      }
      return false;
    }).length)).toBe(0);
  });
});

test.describe('while the server doesn’t answer', () => {
  test.use({ serviceWorkers: 'allow', expectedErrors: [/ERR_|Failed to load|WebSocket/] });

  test('it says so, and goes on once it does', async ({ desktop }) => {
    const { page, webde } = desktop;
    await page.evaluate(() => navigator.serviceWorker.ready.then((r) => new Promise<void>((done) => {
      if (r.active!.state === 'activated') done();
      else r.active!.addEventListener('statechange', () => done());
    })));
    const kept = await page.evaluate(async () => (await (await caches.open('webde-shell')).keys()).map((r) => new URL(r.url).pathname));
    expect(kept).toContain('/');
    expect(kept.filter((path) => path !== '/' && !path.startsWith('/assets/')), 'only the shell’s files').toEqual([]);
    await webde.stopServer();
    await page.reload();
    const card = page.getByRole('alertdialog', { name: 'Can’t reach WebDE' });
    await expect(card).toBeVisible();
    await webde.startServer();
    await expect(card).toBeHidden();
    await expect(desktop.picker, 'as after any restart').toBeVisible();
  });
});
