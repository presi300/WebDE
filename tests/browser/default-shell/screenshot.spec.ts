// Screenshots: choosing what to capture, the picture that comes of it, the
// editor, and where the result goes.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, test } from '../support/test.ts';
import type { AppWindow, Desktop } from '../support/desktop.ts';

const GREEN = [32, 96, 64], PURPLE = [96, 32, 128];
const hex = (c: number[]) => c.map((v) => v.toString(16).padStart(2, '0')).join('');

/** A terminal of one colour. */
const coloured = (desktop: Desktop, color: number[]): Promise<AppWindow> =>
  desktop.newWindow(() => desktop.spawn(`foot --override=colors-dark.background=${hex(color)} --override=colors.background=${hex(color)} sleep 1000`));

const capture = (page: Page) => page.getByRole('dialog', { name: 'Take a screenshot' });
const editor = (page: Page) => page.locator('.shot-editor');
const tool = (page: Page, name: string) => editor(page).getByRole('button', { name, exact: true }).first();

/** The colour of a pixel of the editor's picture. */
const pixel = (page: Page, x: number, y: number) => editor(page).last().locator('.shot-picture canvas').evaluate((c, [x, y]) =>
  [...(c as HTMLCanvasElement).getContext('2d')!.getImageData(x, y, 1, 1).data.slice(0, 3)], [x, y]);
const size = (page: Page) => editor(page).last().locator('.shot-picture canvas').evaluate((c) => [(c as HTMLCanvasElement).width, (c as HTMLCanvasElement).height]);
/** Where a pixel of the editor's picture is on the page (it's made smaller
 * to fit its window). */
async function at(page: Page, [x, y]: [number, number]): Promise<[number, number]> {
  const box = (await editor(page).last().locator('.shot-picture canvas').boundingBox())!, k = box.width / (await size(page))[0];
  return [box.x + x * k, box.y + y * k];
}
/** A drag over it, in its pixels. */
const drag = async (page: Page, from: [number, number], to: [number, number]) => dragPage(page, await at(page, from), await at(page, to));
async function dragPage(page: Page, from: [number, number], to: [number, number]) {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 5 });
  await page.mouse.up();
}
/** The same colour, but for what a window's first frames lose to
 * compression. */
function expectColor(got: number[], want: number[], what?: string) {
  for (const i of [0, 1, 2]) expect(Math.abs(got[i] - want[i]), `${what ?? 'colour'}: ${got} for ${want}`).toBeLessThanOrEqual(3);
}
/** A saved file's pixels. */
const filePixel = (page: Page, file: string, x: number, y: number) => page.evaluate(async ([data, x, y]) => {
  const image = await createImageBitmap(new Blob([Uint8Array.from(atob(data as string), (c) => c.charCodeAt(0))]));
  const g = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
  g.drawImage(image, 0, 0);
  return { size: [image.width, image.height], color: [...g.getImageData(x as number, y as number, 1, 1).data.slice(0, 3)] };
}, [readFileSync(file).toString('base64'), x, y] as const);

test('a window, though another covers it', async ({ desktop }) => {
  const { page } = desktop;
  const behind = await coloured(desktop, GREEN), front = await coloured(desktop, PURPLE);
  await behind.place(100, 60);
  await front.place(100, 60);
  await page.keyboard.press('PrintScreen');
  await page.getByRole('tab', { name: 'Window' }).click();
  await capture(page).focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(editor(page)).toBeVisible();
  await expect(capture(page)).toBeHidden();
  const [w, h] = await size(page), geo = (await behind.state())!.geo!;
  expect([w, h], 'the window with its title bar').toEqual([geo.w, geo.h + 32]);
  expectColor(await pixel(page, w / 2, h / 2), GREEN);
});

test('an area of the desktop', async ({ desktop }) => {
  const { page } = desktop;
  const win = await coloured(desktop, GREEN);
  await win.place(200, 100);
  await desktop.bar.getByRole('button', { name: 'Take a screenshot' }).click();
  await expect(page.getByRole('button', { name: 'Capture' })).toBeDisabled();
  await dragPage(page, [150, 80], [450, 280]);
  await expect(capture(page).locator('.k-area-size')).toHaveText('300 × 200');
  await page.keyboard.press('Enter');
  await expect(editor(page)).toBeVisible();
  expect(await size(page)).toEqual([300, 200]);
  expectColor(await pixel(page, 200, 150), GREEN, 'the window');
  expect(await pixel(page, 10, 10), 'the wallpaper').not.toEqual([0, 0, 0]);
  expect(await pixel(page, 10, 10)).not.toEqual(GREEN);
});

test('an animated wallpaper is in it', async ({ desktop }) => {
  const { page } = desktop;
  await page.evaluate(() => webde.shell.update((c) => { c.theme.wallpaper = 'shader:tides'; return c; }));
  await expect(desktop.wallpaper).toHaveCSS('background-image', 'none');
  await desktop.bar.getByRole('button', { name: 'Take a screenshot' }).click();
  await expect(page.getByRole('button', { name: 'Capture' })).toBeDisabled();
  await dragPage(page, [100, 100], [300, 600]);
  await page.keyboard.press('Enter');
  await expect(editor(page)).toBeVisible();
  // Red in the evening sky, blue in the near waves.
  const sky = await pixel(page, 100, 200), water = await pixel(page, 100, 490);
  expect(sky[0], `sky ${sky}`).toBeGreaterThan(sky[2]);
  expect(water[2], `water ${water}`).toBeGreaterThan(water[0]);
});

test('marks, undo, cropping and saving', async ({ desktop, webde }) => {
  const { page } = desktop;
  const win = await coloured(desktop, GREEN);
  await page.keyboard.press('Alt+PrintScreen');
  await expect(editor(page)).toBeVisible();
  const full = await size(page);
  expect(full[0]).toBe((await win.state())!.geo!.w);

  await tool(page, 'Hide').click();
  await drag(page, [100, 100], [200, 160]);
  expectColor(await pixel(page, 150, 130), [0, 0, 0], 'hidden: solid');
  await tool(page, 'Box').click();
  await drag(page, [300, 100], [400, 200]);
  expectColor(await pixel(page, 350, 100), [255, 92, 92]);
  expectColor(await pixel(page, 350, 150), GREEN, 'only its lines');
  await page.keyboard.press('Control+z');
  expectColor(await pixel(page, 350, 100), GREEN);
  await page.keyboard.press('Control+Shift+Z');
  expectColor(await pixel(page, 350, 100), [255, 92, 92]);

  // Picked by its line and moved, recoloured, then removed.
  await tool(page, 'Select and move').click();
  await drag(page, [300, 150], [320, 150]);
  expectColor(await pixel(page, 320, 150), [255, 92, 92]);
  await editor(page).getByRole('radio', { name: 'White' }).click();
  expectColor(await pixel(page, 320, 150), [255, 255, 255]);
  await page.locator('.shot-editor').focus();
  await page.keyboard.press('Delete');
  expectColor(await pixel(page, 320, 150), GREEN);

  await tool(page, 'Text').click();
  await page.mouse.click(...await at(page, [250, 250]));
  await page.keyboard.type('Here');
  await page.keyboard.press('Enter');
  expectColor(await pixel(page, 253, 262), [255, 255, 255], 'a label in its colour');

  await tool(page, 'Crop').click();
  await drag(page, [50, 50], [250, 250]);
  await page.keyboard.press('Enter');
  expect(await size(page)).toEqual([200, 200]);
  expectColor(await pixel(page, 100, 80), [0, 0, 0], 'marks stay where they were');

  await editor(page).getByRole('button', { name: 'Save to Pictures' }).click();
  const folder = `${webde.folder}/screenshots`;
  await expect.poll(() => existsSync(folder) && readdirSync(folder).length).toBe(1);
  const [name] = readdirSync(folder);
  expect(name).toMatch(/^Screenshot \d{4}-\d\d-\d\d \d\d-\d\d-\d\d\.png$/);
  await expect(page.locator('.toasts')).toContainText(name);
  const saved = await filePixel(page, `${folder}/${name}`, 100, 80);
  expect(saved).toEqual({ size: [200, 200], color: [0, 0, 0] });
});

test('copying is for apps too', async ({ desktop, webde }) => {
  const { page } = desktop;
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await coloured(desktop, GREEN);
  await page.keyboard.press('Alt+PrintScreen');
  await expect(editor(page)).toBeVisible();
  await page.keyboard.press('Control+c');
  await expect(page.locator('.toasts')).toContainText('Image copied');
  expect(await page.evaluate(async () => (await navigator.clipboard.read())[0].types)).toEqual(['image/png']);
  const file = `${webde.folder}/pasted.png`;
  await desktop.spawn(`wl-paste -t image/png > ${file}.part && mv ${file}.part ${file}`);
  await desktop.waitFile(file);
  expectColor((await filePixel(page, file, 100, 100)).color, GREEN);
});

test('the whole tab, if the browser shares it', async ({ desktop }) => {
  const { page } = desktop;
  // The browser's question can't be answered here: a picture stands in.
  await page.evaluate(() => {
    let asked = 0;
    navigator.mediaDevices.getDisplayMedia = async () => {
      if (!asked++) throw new DOMException('no', 'NotAllowedError');
      const c = Object.assign(document.createElement('canvas'), { width: innerWidth, height: innerHeight }), g = c.getContext('2d')!;
      setInterval(() => { g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); }, 30);
      return Object.assign(c.captureStream(), { mine: (window as any).shared = c });
    };
  });
  await page.keyboard.press('PrintScreen');
  await page.getByRole('tab', { name: 'Whole screen' }).click();
  await page.getByRole('button', { name: 'Capture' }).click();
  await expect(capture(page), 'refused: choose again').toBeVisible();
  await page.getByRole('button', { name: 'Capture' }).click();
  await expect(editor(page)).toBeVisible();
  expect(await size(page)).toEqual([1280, 800]);
  for (const v of await pixel(page, 600, 400)) expect(v).toBeGreaterThan(245);
});

test('the kiosk’s real screen', async ({ desktop }) => {
  const { page } = desktop;
  await page.route('**/api/me', async (route) => {
    const answer = await route.fetch(), me = await answer.json();
    await route.fulfill({ json: { ...me, device: { ...me.device, kind: 'kiosk' } } });
  });
  await page.route('**/api/config', async (route) => {
    const answer = await route.fetch();
    await route.fulfill({ json: { ...await answer.json(), kiosk: true } });
  });
  // Its "screen" is twice as sharp as the page; what's on it is what the
  // page shows when it's asked for.
  let seen = '';
  await page.route('**/api/kiosk/screenshot', async (route) => {
    seen = await page.evaluate(() => (document.querySelector('.shot, .shot-wait') ? 'in the way' : 'clear'));
    const data = await page.evaluate(() => {
      const c = Object.assign(document.createElement('canvas'), { width: innerWidth * 2, height: innerHeight * 2 }), g = c.getContext('2d')!;
      g.fillStyle = '#206040';
      g.fillRect(200, 100, 400, 200);
      return c.toDataURL().split(',')[1];
    });
    await route.fulfill({ contentType: 'image/png', body: Buffer.from(data, 'base64') });
  });
  const asked = page.waitForResponse('**/api/config');
  await desktop.reload();
  await asked;
  await page.keyboard.press('PrintScreen');
  await expect(capture(page)).toBeVisible();
  await dragPage(page, [100, 50], [300, 790]); // over the bar as well
  await page.keyboard.press('Enter');
  await expect(editor(page)).toBeVisible();
  expect(seen).toBe('clear');
  expect(await size(page)).toEqual([400, 1480]);
  expectColor(await pixel(page, 2, 2), GREEN);
  expectColor(await pixel(page, 2, 198), GREEN);
});

test('a delay, and changing your mind', async ({ desktop }) => {
  const { page } = desktop;
  await coloured(desktop, GREEN);
  await page.keyboard.press('PrintScreen');
  await expect(capture(page)).toBeVisible(); // (it loads the first time)
  await page.keyboard.press('Escape');
  await expect(capture(page)).toBeHidden();

  await page.keyboard.press('PrintScreen');
  await page.getByRole('tab', { name: 'Window' }).click();
  await page.getByRole('combobox', { name: 'Delay' }).selectOption('3');
  await page.getByRole('button', { name: 'Capture' }).click();
  await expect(capture(page), 'out of the way, to open a menu').toBeHidden();
  await expect(page.getByRole('status').filter({ hasText: 'Screenshot in' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.waitForTimeout(3500);
  await expect(editor(page)).toBeHidden();

  await page.keyboard.press('PrintScreen');
  await page.getByRole('button', { name: 'Capture' }).click();
  await expect(editor(page), 'the same choices as last time').toBeVisible();
});

test('Print Screen, where only its release is seen', async ({ desktop }) => {
  const { page } = desktop;
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keyup', { code: 'PrintScreen', key: 'PrintScreen' })));
  await expect(capture(page)).toBeVisible();
});
