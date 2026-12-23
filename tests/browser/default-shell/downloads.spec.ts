// Files copied or dragged in apps, downloaded to this device.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { Download, Page } from '@playwright/test';
import { expect, test } from '../support/test.ts';
import type { AppWindow, Desktop, TestApp } from '../support/desktop.ts';

let file: string;

test.beforeEach(({ desktop }) => {
  const folder = `${desktop.webde.folder}/files`;
  mkdirSync(folder);
  file = `${folder}/report.txt`;
  writeFileSync(file, 'a report');
  writeFileSync(`${folder}/more.txt`, 'more');
});

/** What `act` downloads. */
async function downloaded(page: Page, act: () => Promise<unknown>): Promise<Download> {
  const [download] = await Promise.all([page.waitForEvent('download'), act()]);
  return download;
}

const target = (page: Page) => page.getByRole('status').filter({ hasText: 'Download to this device' });

test('copied files can be downloaded', async ({ desktop }) => {
  const { page, webde } = desktop;
  await desktop.spawn(`printf 'file://${file}\\r\\n' | wl-copy -t text/uri-list`);
  const toast = page.locator('.k-toast');
  await expect(toast).toHaveText(/“report.txt” copied\./);
  const one = await downloaded(page, () => toast.getByRole('button', { name: 'Download' }).click());
  expect(one.suggestedFilename()).toBe('report.txt');
  expect(readFileSync(await one.path(), 'utf8')).toBe('a report');
  await expect(toast).toBeHidden();

  await desktop.spawn(`printf 'file://${webde.folder}/files/%s\\r\\n' report.txt more.txt | wl-copy -t text/uri-list`);
  await expect(toast).toHaveText(/2 files copied\./);
  const both = await downloaded(page, () => toast.getByRole('button', { name: 'Download' }).click());
  expect(both.suggestedFilename()).toBe('Files.zip');
});

/** An app that lets its files be dragged, and a drag begun `below` px from
 * the window's top. */
async function startDrag(desktop: Desktop, y: number): Promise<{ app: TestApp; window: AppWindow }> {
  const { page } = desktop;
  let app!: TestApp;
  const window = await desktop.newWindow(async () => { app = await desktop.startProbe('source'); });
  await window.place(100, y);
  app.do(`files file://${file}`);
  const box = (await window.frame.boundingBox())!;
  await page.mouse.move(box.x + 200, box.y + 220);
  await page.mouse.down();
  await page.mouse.move(box.x + 260, box.y + 220, { steps: 6 });
  await app.waitLog('drag begins');
  return { app, window };
}

test('dragged files are downloaded where the desktop offers it', async ({ desktop }) => {
  const { page } = desktop;
  const { app } = await startDrag(desktop, 40);
  await expect(target(page)).toContainText('report.txt');
  const box = (await target(page).boundingBox())!;
  expect(box.y).toBeGreaterThan(400);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 });
  await expect(target(page)).toHaveClass(/k-over/);
  const download = await downloaded(page, () => page.mouse.up());
  expect(download.suggestedFilename()).toBe('report.txt');
  expect(readFileSync(await download.path(), 'utf8')).toBe('a report');
  await app.waitLog('drag ends');
  await expect(target(page)).toBeHidden();
});

test('the place to drop them is never where the drag starts', async ({ desktop }) => {
  const { page } = desktop;
  await startDrag(desktop, 380);
  await expect(target(page)).toBeVisible();
  const box = (await target(page).boundingBox())!;
  expect(box.y + box.height).toBeLessThan(200);
  // Let go elsewhere: nothing is downloaded.
  let downloads = 0;
  page.on('download', () => downloads++);
  await page.mouse.move(1200, 300);
  await page.mouse.up();
  await expect(target(page)).toBeHidden();
  expect(downloads).toBe(0);
});

for (const [from, to] of [['x11', 'wayland'], ['wayland', 'x11']] as const) {
  test(`a file dragged from an app on ${from} to one on ${to}`, async ({ desktop }) => {
    const { page } = desktop;
    await desktop.waitForX11();
    const open = async (kind: 'wayland' | 'x11', x: number) => {
      let app!: TestApp;
      const window = await desktop.newWindow(async () => { app = await desktop.startProbe(kind, kind); });
      await window.place(x, 40);
      return { app, box: (await window.frame.boundingBox())! };
    };
    const source = await open(from, 40);
    const target = await open(to, 560);
    source.app.do(`files file://${file}`);
    await page.mouse.move(source.box.x + 200, source.box.y + 220);
    await page.mouse.down();
    await page.mouse.move(source.box.x + 260, source.box.y + 220, { steps: 6 });
    await source.app.waitLog('drag begins');
    await page.mouse.move(target.box.x + 200, target.box.y + 220, { steps: 12 });
    // The app's own picture of what's dragged isn't in the way.
    await page.mouse.move(target.box.x + 210, target.box.y + 220, { steps: 4 });
    await page.mouse.up();
    await target.app.waitLog(`dropped file://${file}`);
    await source.app.waitLog('drag ends');
  });
}

test.describe('in the kiosk', () => {
  test('neither is offered: it’s the machine with the files', async ({ desktop }) => {
    const { page } = desktop;
    await page.goto(`${new URL(page.url()).origin}/?kiosk`);
    await desktop.waitConnected();
    await desktop.spawn(`printf 'file://${file}\\r\\n' | wl-copy -t text/uri-list`);
    const { app } = await startDrag(desktop, 40);
    await page.waitForTimeout(500);
    await expect(target(page)).toBeHidden();
    await expect(page.locator('.k-toast').getByRole('button', { name: 'Download' })).toBeHidden();
    await page.mouse.up();
    await app.waitLog('drag ends');
  });
});
