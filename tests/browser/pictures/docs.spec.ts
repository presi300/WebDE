// Takes the documentation's pictures (contrib/docs-pictures.sh runs it): each test is one, named as
// its file in docs/images/.

import type { Locator, Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test as base } from '../support/test.ts';
import type { Desktop } from '../support/desktop.ts';

const NOTE = `Weekend

Saturday
  - Bikes to the workshop before 11
  - Lunch at Mira's, bring the salad

Sunday
  - Finish the shelf in the hall
  - Call Grandma
`;

/** A home folder to show, with nobody's files in it. The script deletes it. */
const home = `${process.env.PICTURES}/home`;
for (const folder of ['Documents', 'Downloads', 'Music', 'Pictures', 'Projects', 'Videos']) mkdirSync(`${home}/${folder}`, { recursive: true });
writeFileSync(`${home}/Documents/Weekend.txt`, NOTE);
mkdirSync(`${home}/.config`, { recursive: true });
writeFileSync(`${home}/.config/user-dirs.dirs`, ['Documents', 'Downloads', 'Music', 'Pictures', 'Videos'].map((f) => `XDG_${f === 'Downloads' ? 'DOWNLOAD' : f.toUpperCase()}_DIR="$HOME/${f}"\n`).join(''));

writeFileSync(`${home}/.config/katerc`, '[General]\nShow Url Nav Bar=false\nShow welcome view for new window=false\n');
// This machine's drives and network folders stay out of the file manager: KDE's list of them is
// an empty one.
writeFileSync(`${home}/.config/no-drives.xml`, '<machine></machine>\n');

const test = base.extend({});
test.use({ env: { HOME: home, XDG_CONFIG_HOME: `${home}/.config`, SOLID_FAKEHW: `${home}/.config/no-drives.xml` } });
test.setTimeout(120_000);

// WebDE also lists what this machine has installed. Only these are for everyone to see.
const APPS = ['Dolphin', 'Kate', 'KCalc', 'Gwenview', 'Okular'];
test.beforeEach(async ({ page }) => {
  await page.route('**/api/apps*', async (route) => {
    const reply = await route.fetch(), all = await reply.json();
    const apps = APPS.map((name) => all.apps.find((app: { name: string }) => app.name === name)).filter(Boolean);
    await route.fulfill({ response: reply, json: { ...all, apps } });
  });
});

const save = async (page: Page, name: string, of?: { x: number; y: number; width: number; height: number }) => {
  await page.waitForTimeout(900); // (animations, and the sharp picture after them)
  await page.screenshot({ path: `${process.env.PICTURES}/${name}.png`, clip: of });
};

const dark = (page: Page) => page.evaluate(() => webde.shell.update((c: any) => { c.theme.mode = 'dark'; return c; }));

/** A small desk with work on it. */
async function atWork(desktop: Desktop) {
  const { page } = desktop;
  await dark(page);
  const files = await desktop.newWindow(() => desktop.spawn(`dolphin --new-window ${home}`));
  const text = await desktop.newWindow(() => desktop.spawn(`kate -n ${home}/Documents/Weekend.txt`));
  const calculator = await desktop.newWindow(() => desktop.spawn('kcalc'));
  await files.place(40, 40);
  await text.place(360, 170);
  await calculator.place(1250 - (await calculator.frame.boundingBox())!.width, 60);
  await text.focus();
  return { files, text, calculator };
}

/** Numbers on parts of the page, for the text to refer to. */
async function number(page: Page, parts: Locator[]) {
  for (const [i, part] of parts.entries()) {
    const box = (await part.boundingBox())!;
    await page.evaluate(([n, x, y]) => {
      const mark = document.createElement('div');
      mark.textContent = String(n);
      mark.style.cssText = `position:fixed;z-index:99999;left:${x - 13}px;top:${y - 26}px;width:26px;height:26px;border-radius:13px;background:#ffd84d;color:#121218;font:700 15px/26px system-ui;text-align:center;box-shadow:0 0 0 2px #121218`;
      document.body.append(mark);
    }, [i + 1, box.x + box.width / 2, box.y - 4]);
  }
}

test('desktop', async ({ desktop }) => {
  await atWork(desktop);
  await save(desktop.page, 'desktop');
});

test('bar', async ({ desktop }) => {
  const { page, bar } = desktop;
  await atWork(desktop);
  await number(page, [bar.locator('.menu-btn'), bar.locator('.task-icons').getByRole('button').nth(3), bar.locator('.quick-btn'), bar.locator('.sessions-btn'), bar.locator('.clock').first()]);
  await save(page, 'bar', { x: 0, y: 700, width: 1280, height: 100 });
});

test('snap', async ({ desktop }) => {
  const { page } = desktop;
  const { files, calculator } = await atWork(desktop);
  await calculator.minimize();
  await files.focus();
  await desktop.drag(files.titleBar, { x: 2, y: 380 }, { hold: true });
  await save(page, 'snap');
  await page.mouse.up();
});

test('add-device', async ({ desktop }) => {
  const { page, settings } = desktop;
  // An example's address: the server's own ones stay out of the picture, and of its QR code.
  const urls = ['https://desk.local:8080/login?t=K3T9', 'https://192.168.1.20:8080/login?t=K3T9'];
  const qr = execFileSync('qrencode', ['-t', 'SVG', '-m', '2', '-o', '-', urls[0]], { encoding: 'utf8' });
  await page.route('**/api/devices', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    await route.fulfill({ json: { urls, qr, code: 'K7QM-4XPA-9TZC', expires: Date.now() / 1000 + 600, reachable: true } });
  });
  await dark(page);
  await desktop.openSettings(undefined, 'devices.add');
  await settings.window.getByPlaceholder(/Laptop/).fill('My phone');
  await settings.window.getByRole('button', { name: 'Create link' }).click();
  const link = settings.window.locator('.device-link');
  await link.evaluate((panel) => panel.scrollIntoView({ block: 'end' }));
  const name = (await settings.window.locator('.set-add').boundingBox())!, box = (await link.boundingBox())!;
  await save(page, 'add-device', { x: box.x - 16, y: name.y - 12, width: box.width + 32, height: box.y + box.height - name.y + 12 });
});

test('sessions', async ({ desktop }) => {
  const { page, bar } = desktop;
  await atWork(desktop);
  await page.evaluate(async () => {
    const m = webde.manager, here = m.activeId!;
    await m.rename(here, 'Work');
    const other = await m.create('Games');
    m.detach(other!.id);
    m.activate(here);
  });
  await bar.locator('.sessions-btn').click();
  const list = page.locator('.session-list');
  await expect(list).toContainText('Running in the background');
  await save(page, 'sessions', { x: 640, y: 400, width: 640, height: 400 });
});

test('game-settings', async ({ desktop }) => {
  const { page } = desktop;
  await dark(page);
  const game = await desktop.newWindow(() => desktop.spawn('kpat --gametype Klondike'));
  await page.evaluate((id) => { const s = webde.manager.active!; s.setFullscreen(s.wins.get(id)!, true); }, game.id);
  await expect.poll(() => page.evaluate(() => webde.manager.active!.fullscreenShown)).toBe(true);
  await page.getByRole('button', { name: 'Don’t ask again' }).click();
  await page.waitForTimeout(6000); // (the cards are dealt, and the message is gone)
  await page.keyboard.press('Meta+KeyG');
  await expect(page.getByRole('dialog', { name: 'Game settings' }).locator('.game-figures')).toContainText('fps');
  await save(page, 'game-settings');
});

test.describe(() => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true });
  test('phone', async ({ desktop }) => {
    const { page } = desktop;
    await dark(page);
    await page.evaluate(() => webde.manager.create(undefined, true));
    await expect(page.locator('.shell.mobile .m-nav')).toBeVisible();
    await page.waitForTimeout(1000);
    await save(page, 'phone');
  });
});
