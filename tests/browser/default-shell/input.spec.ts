// Touchpads, pens and games that hold the mouse: what the browser gives and
// what apps get.

import { expect, test } from '../support/test.ts';
import type { Desktop } from '../support/desktop.ts';

test('a touchpad pinch and a pen reach an app as such', async ({ desktop }) => {
  const { page } = desktop;
  const app = await desktop.startTestApp('input');
  const window = await desktop.window('protocols input');
  const hit = window.frame.locator('.hit');
  await hit.hover();
  await app.waitLog('pointer enter');
  const box = (await hit.boundingBox())!, x = box.x + box.width / 2, y = box.y + box.height / 2;
  // Playwright has no pens or pinches: the browser is told directly.
  const devtools = await page.context().newCDPSession(page);
  const mouse = (type: 'mousePressed' | 'mouseReleased' | 'mouseMoved' | 'mouseWheel', at: { x: number; y: number }, more: object = {}) =>
    devtools.send('Input.dispatchMouseEvent', { type, ...at, ...more });

  // Browsers give a pinch as the wheel with Ctrl, which isn't held.
  const ctrl = 2;
  for (let i = 0; i < 3; i++) await mouse('mouseWheel', { x, y }, { deltaX: 0, deltaY: -10.5, modifiers: ctrl });
  await app.waitLog('pinch scale=1.4');
  await app.waitLog('pinch end cancelled=0');

  const pen = { pointerType: 'pen', tiltX: 25, tiltY: -5, twist: 40 };
  const end = { x: x + 20, y: y + 10 };
  await mouse('mouseMoved', { x, y }, pen);
  await mouse('mousePressed', { x, y }, { button: 'left', buttons: 1, clickCount: 1, force: 0.25, ...pen });
  await mouse('mouseMoved', end, { button: 'left', buttons: 1, force: 0.75, ...pen });
  await mouse('mouseReleased', end, { button: 'left', buttons: 0, clickCount: 1, ...pen });
  for (const line of ['in pen', 'tilt 25.0,-5.0', 'turn 40.0', 'down', 'pressure 16384', 'pressure 49151', 'up']) await app.waitLog(line);
  expect(app.log().filter((line) => line.startsWith('pointer button')), 'no clicks of a mouse').toEqual([]);
  await mouse('mouseMoved', { x, y: 2 }, pen);
  await app.waitLog('out');
});

test.describe('a game that fills the screen and holds the mouse', () => {
  const holdsTheMouse = () => document.pointerLockElement !== null;

  async function startGame(desktop: Desktop) {
    const app = await desktop.startTestApp('game');
    const window = await desktop.window('protocols game');
    await expect.poll(async () => (await window.state())!.geo!.w).toBe(1280);
    // Browsers capture the mouse on a click, which the game gets too.
    const clicks = () => app.log().filter((line) => line.startsWith('button'));
    const giveMouse = async () => {
      const before = clicks().length;
      await desktop.page.waitForTimeout(500); // the game asks, the page offers
      await desktop.page.mouse.click(640, 400);
      await expect.poll(() => desktop.page.evaluate(holdsTheMouse)).toBe(true);
      await expect.poll(() => clicks().slice(before)).toEqual(['button 0x110 1', 'button 0x110 0']);
    };
    return { window, giveMouse };
  }

  /** The topmost window, which should have the keyboard too. */
  const front = (desktop: Desktop) => desktop.page.evaluate(() => {
    const session = webde.manager.active!;
    const top = session.deskWindows.filter((w) => !w.minimized).sort((a, b) => b.z - a.z)[0];
    return { title: top?.title, keyboard: top?.id === session.focusedId };
  });

  test('a window that opens comes in front of it and gets the mouse', async ({ desktop }) => {
    const { page } = desktop;
    const game = await startGame(desktop);
    await expect(desktop.bar, 'the bars slide away').not.toBeInViewport();
    await game.giveMouse();

    await desktop.startTestApp('named-launch');
    await desktop.window('protocols named');
    await expect.poll(() => front(desktop)).toEqual({ title: 'protocols named', keyboard: true });
    expect(await page.evaluate(holdsTheMouse)).toBe(false);
    await expect(desktop.bar).toBeInViewport();
    expect((await game.window.state())!.geo!.h, 'the game keeps its size').toBe(800);
    await page.mouse.move(1200, 700);
    await page.waitForTimeout(500);
    expect(await page.evaluate(holdsTheMouse), 'it doesn’t take the mouse from behind').toBe(false);
    expect(await front(desktop)).toEqual({ title: 'protocols named', keyboard: true });
  });

  test('gets the mouse back with a key, once the browser let go of it', async ({ desktop }) => {
    const { page } = desktop;
    const game = await startGame(desktop);
    await game.giveMouse();
    const holding = () => page.evaluate(holdsTheMouse);
    // (What Esc does in a browser. Chromium takes the key itself, so Playwright's wouldn't.)
    await page.evaluate(() => document.exitPointerLock());
    await expect.poll(holding).toBe(false);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Shift');
    await page.waitForTimeout(500);
    expect(await holding(), 'not with these').toBe(false);
    await page.keyboard.press('w');
    await expect.poll(holding).toBe(true);
  });

  test('all windows show over it, with the mouse free to pick one', async ({ desktop }) => {
    const { page } = desktop;
    const game = await startGame(desktop);
    await desktop.startTestApp('named-launch');
    const other = await desktop.window('protocols named');
    await game.window.focus();
    await game.giveMouse();
    await page.keyboard.press('Meta+w');
    const cards = page.locator('.overview .k-wcard');
    await expect(cards).toHaveCount(2);
    expect(await page.evaluate(holdsTheMouse)).toBe(false);
    await page.locator(`.overview-item[data-id="${other.id}"] .k-wcard-still`).click();
    await expect.poll(() => front(desktop)).toEqual({ title: 'protocols named', keyboard: true });
  });

  test('has one size on a zoomed page, whose size isn’t a whole number', async ({ desktop }) => {
    const { page } = desktop;
    const game = await startGame(desktop);
    await desktop.startTestApp('named-launch');
    const other = await desktop.window('protocols named');
    // (800.6 is 800 to innerHeight and 801 to clientHeight.)
    await page.evaluate((id) => {
      Object.assign(document.documentElement.style, { width: '1279.4px', height: '800.6px' });
      webde.manager.active!.maximize(webde.manager.active!.wins.get(id)!, true);
    }, other.id);
    // (What the page asks for: these apps draw one size only.)
    await game.window.expect({ sizeOverride: { w: 1280, h: 801 } }, 'the game fills the page from behind the bars');
    await expect.poll(() => page.evaluate((id) => {
      const desktop = (webde.manager.active as any).desktop.getBoundingClientRect(), window = webde.manager.active!.wins.get(id)!;
      const canvas = window.surface!.canvas.getBoundingClientRect();
      return Math.max(desktop.right - canvas.left - window.sizeOverride!.w, desktop.bottom - canvas.top - window.sizeOverride!.h);
    }, other.id), 'a maximized window reaches the desktop’s edges').toBeLessThan(0.02);

    // Its sizes while it comes in front and the bars hide.
    const sizes = await page.evaluate(async (id) => {
      const session = webde.manager.active!, seen = new Set<string>();
      const watch = setInterval(() => seen.add(JSON.stringify(session.wins.get(id)!.sizeOverride)), 10);
      session.focus(id);
      await new Promise((later) => setTimeout(later, 1000));
      clearInterval(watch);
      return [...seen];
    }, game.window.id);
    await expect(desktop.bar, 'the bars slide away').not.toBeInViewport();
    expect(sizes).toEqual([JSON.stringify({ w: 1280, h: 801 })]);
  });
});
