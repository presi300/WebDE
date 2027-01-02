// WebDE's website (web/packages/site): the default shell with nothing behind it but files, and
// its plain version.

import { expect, test as base, type Page } from '@playwright/test';
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { ROOT } from '../support/webde.ts';

const DIST = `${ROOT}/web/packages/site/dist`;
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2' };

/** `site`: its address. The page may report no errors, and ask nobody else for anything. */
const test = base.extend<{ site: string }>({
  site: async ({ page }, use) => {
    const server = http.createServer((request, response) => {
      const name = new URL(request.url!, 'http://site').pathname;
      const file = path.join(DIST, name === '/' ? 'index.html' : path.normalize(name));
      if (!existsSync(file)) { response.writeHead(404).end(); return; }
      response.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
      createReadStream(file).pipe(response);
    });
    await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done); });
    const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const wrong: string[] = [];
    page.on('pageerror', (error) => wrong.push(String(error.stack ?? error)));
    page.on('response', (r) => { if (r.status() >= 400) wrong.push(`${r.status()} ${r.url()}`); });
    page.on('request', (r) => { if (/^(http|ws)/.test(r.url()) && !r.url().startsWith(address)) wrong.push(`asked ${r.url()}`); });
    await use(address);
    server.close();
    expect(wrong, 'errors, missing files, and requests to others').toEqual([]);
  },
});

const open = async (page: Page, app: string) => {
  await page.evaluate((id) => { location.hash = id; }, app);
};

test('is a desktop whose windows are its pages', async ({ page, site }) => {
  await page.goto(site);
  await expect(page.getByText('Leave it here.', { exact: true })).toBeVisible();
  await expect(page.locator('#plain')).toBeHidden();
  await page.getByRole('button', { name: 'Install WebDE' }).click();
  await page.getByRole('tab', { name: 'Docker' }).click();
  const compose = page.locator('#root .install .code').filter({ hasText: 'compose.yaml' });
  await expect(compose).toContainText(/image: ghcr\.io\/presi300\/webde/);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await compose.getByRole('button', { name: 'Copy' }).click();
  await expect(compose.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^services:\n[^#]*name: webde-home$/);
  for (const [app, text] of [['devices', 'Close the tab. Nothing closes.'], ['phone', 'On a phone, it acts like one.'], ['games', 'Big games, small laptop.']]) {
    await open(page, app);
    await expect(page.locator('#root').getByRole('heading', { name: text })).toBeVisible();
  }
});

test('every section of its settings opens, and a choice stays', async ({ page, site }) => {
  await page.goto(`${site}#settings`);
  for (const name of ['Fonts & cursors', 'Desktop & bars', 'Keyboard shortcuts', 'Appearance']) {
    await page.locator('#root').getByRole('button', { name, exact: true }).click();
    await expect(page.locator('#root').getByRole('heading', { name, exact: true })).toBeVisible();
  }
  await page.getByRole('radio', { name: 'Light' }).or(page.getByRole('button', { name: 'Light', exact: true })).first().click();
  const background = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--surface-solid'));
  const light = await background();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('webde.site'))).toContain('light');
  await page.reload();
  await expect(page.locator('.bar')).toBeVisible();
  expect(await background()).toBe(light);
});

test('its links into the documentation lead to headings that exist', async ({ page, site }) => {
  await page.goto(site);
  // (The plain version has all of them.)
  const links = await page.locator('#plain a[href*="/WebDE/docs/"]').evaluateAll((all) => all.map((a) => a.getAttribute('href')!));
  expect(links.length).toBeGreaterThan(4);
  for (const link of links) {
    const [, name, heading] = /\/docs\/(?:(.+)\.html(?:#(.+))?)?$/.exec(link)!;
    const text = readFileSync(`${ROOT}/manual/${name ?? 'README'}.md`, 'utf8');
    // (Or a choice of the page's chooser.)
    if (heading && !text.includes(`href="#${heading}"`)) expect(text.match(/^#+ .+$/gm)!.map((h) => h.replace(/^#+ /, '').toLowerCase().replace(/[^\w\s-]/g, '').replace(/ /g, '-')), link).toContain(heading);
  }
});

test('is a phone’s on a phone', async ({ page, site }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(site);
  await expect(page.getByText('Go home for more apps.')).toBeVisible();
});

test('shows the plain version if its script can’t be had', async ({ browser, page, site }) => {
  // (Of its own: the page of `site` counts what fails.)
  const other = await browser.newPage();
  await other.route('**/site.js', (route) => route.abort());
  await other.goto(site);
  await expect(other.locator('#plain').getByRole('heading', { name: 'Install WebDE' })).toBeVisible();
  await other.close();
  await page.goto(site);
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('is one page to read', async ({ page, site }) => {
    for (const width of [1280, 360]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(site);
      const plain = page.getByRole('main');
      await expect(plain.getByRole('heading', { level: 1 })).toHaveText('Leave it here. Find it there.');
      await expect(plain.getByRole('heading', { level: 2 })).toHaveCount(4);
      for (const way of ['NixOS', 'Debian, Ubuntu', 'Docker', 'Try with Nix']) await expect(plain.getByRole('heading', { name: way, exact: true })).toBeVisible();
      await page.mouse.move(200, 400);
      await page.mouse.wheel(0, 1500);
      await expect.poll(async () => (await plain.boundingBox())!.y, 'it scrolls').toBeLessThan(-500);
      expect((await plain.boundingBox())!.width, 'it fits').toBeLessThanOrEqual(width);
    }
  });
});
