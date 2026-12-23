// App windows: their title bars and menus, snapping, and windows that belong
// together.

import { expect, test } from '../support/test.ts';
import { Desktop, TestApp, type AppWindow } from '../support/desktop.ts';
import { ROOT } from '../support/webde.ts';

test.describe('a window’s frame', () => {
  test('has its buttons on the left as icons, and the app’s icon on the right', async ({ desktop }) => {
    const { titleBar } = await desktop.openTerminal();
    await expect(titleBar.locator('.k-wbtns button')).toHaveClass([/k-close/, /k-max/, /k-min/]);
    await expect(titleBar.locator('.k-wbtns.k-circles')).toHaveCount(0);
    await expect(titleBar.locator('> :last-child')).toHaveClass(/k-wicon/);
  });

  test('its buttons leave the keyboard with the app', async ({ desktop }) => {
    const window = await desktop.openTerminal();
    await window.titleBar.locator('.k-min').click();
    await window.expect({ minimized: true });
    await expect(desktop.page.locator('.k-wbtn:focus')).toHaveCount(0);
  });

  test('its menu works by keyboard', async ({ desktop }) => {
    const window = await desktop.openTerminal();
    await desktop.openMenu(window.titleBar);
    const items = desktop.menu.getByRole('menuitem');
    const names = await items.allInnerTexts();
    expect(names).toEqual(expect.arrayContaining(['Minimize', 'Close']));
    const focused = desktop.menu.locator(':focus');
    const first = await focused.innerText();
    await desktop.page.keyboard.press('ArrowDown');
    await expect(focused).not.toHaveText(first);
    await desktop.page.keyboard.press('Escape');
    await expect(desktop.menu).toBeHidden();
  });
});

test.describe('snapping', () => {
  let window: AppWindow, width: number, height: number, own: { w: number; h: number };
  const outline = '.snap-preview';

  test.beforeEach(async ({ desktop }) => {
    window = await desktop.openTerminal();
    const { w, h } = (await window.state())!.geo!;
    own = { w, h };
    ({ w: width, h: height } = await desktop.page.evaluate(() => webde.manager.active!.workArea));
  });

  const drag = (desktop: Desktop, x: number, y: number, hold = false) =>
    desktop.drag(window.titleBar.locator('.k-titlebar-title'), { x, y }, { hold });
  const size = async () => (await window.state())!.geo!;

  test('to a half: an outline first, then the window, and its own size back', async ({ desktop }) => {
    const { page } = desktop;
    await drag(desktop, 1, height / 2, true);
    await expect.poll(() => page.locator(outline).boundingBox()).toEqual({ x: 0, y: 0, width: Math.round(width / 2), height });
    await page.mouse.up();
    await expect(page.locator(outline)).toBeHidden();
    await window.expect({ tiled: 'left' });
    await expect.poll(async () => Math.abs((await size()).w - width / 2), 'the app takes half the screen').toBeLessThanOrEqual(2);

    await drag(desktop, width / 2, height / 3);
    await expect.poll(async () => (await window.state())!.tiled).toBeFalsy();
    await expect.poll(size).toMatchObject(own);
  });

  test('to the top maximizes, and to a corner takes a quarter', async ({ desktop }) => {
    await drag(desktop, width / 2, 1);
    await window.expect({ maximized: true });
    await drag(desktop, width - 1, 1);
    await window.expect({ tiled: 'top-right', maximized: false });
    // (A terminal's size goes in steps of a character.)
    await expect.poll(async () => Math.abs((await size()).w - width / 2)).toBeLessThanOrEqual(2);
    await expect.poll(async () => Math.abs((await size()).h - height / 2)).toBeLessThanOrEqual(66);
  });

  test('from the window’s menu and by keyboard', async ({ desktop }) => {
    await desktop.openMenu(window.titleBar);
    await desktop.chooseFromMenu('Left half');
    await window.expect({ tiled: 'left' });
    await desktop.openMenu(window.titleBar);
    await expect(desktop.menuItem('Left half')).toBeChecked();
    await desktop.chooseFromMenu('Left half');
    await expect.poll(size, 'the same item undoes it').toMatchObject(own);

    await drag(desktop, width - 1, 1);
    await window.expect({ tiled: 'top-right' });
    await desktop.openMenu(window.titleBar);
    await desktop.chooseFromMenu('Own size again');
    await expect.poll(size).toMatchObject(own);

    await window.focus();
    await desktop.page.keyboard.press('Meta+ArrowRight');
    await window.expect({ tiled: 'right' });
    await desktop.page.keyboard.press('Meta+ArrowRight');
    await expect.poll(async () => (await window.state())!.tiled, 'again undoes it').toBeFalsy();
  });

  test('not when it’s off in Settings', async ({ desktop }) => {
    await desktop.page.evaluate(() => webde.shell.update((config) => { config.theme.snap = false; return config; }));
    await drag(desktop, 1, height / 2, true);
    await expect(desktop.page.locator(outline)).toBeHidden();
    await desktop.page.mouse.up();
    expect((await window.state())!.tiled).toBeFalsy();
  });
});

test('a dialog of another app’s window stays above it', async ({ desktop }) => {
  const app = await desktop.startTestApp('windows');
  const main = await desktop.window('protocols windows'), dialog = await desktop.window('protocols dialog');
  app.do('join');
  await dialog.expect({ parent: main.id });
  await main.focus();
  expect((await dialog.state())!.z).toBeGreaterThan((await main.state())!.z!);
  expect(await desktop.page.evaluate(() => webde.manager.active!.deskWindows.map((w) => w.title)), 'it has no place of its own in the task bar').not.toContain('protocols dialog');
});

test('a window’s own icon shows in the task bar', async ({ desktop }) => {
  const app = await desktop.startTestApp('windows');
  const main = await desktop.window('protocols windows');
  app.do('icon');
  await expect.poll(async () => (await main.state())!.icon).toBeTruthy();
  const { icon } = (await main.state())!;
  const shown = desktop.bar.locator(`img[src="${icon}"]`);
  await expect.poll(() => shown.first().evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(128);
  app.do('noicon');
  await expect.poll(async () => (await main.state())!.icon).toBeFalsy();
});

test('a tab pulled out of a window goes with the pointer, and snaps', async ({ desktop }) => {
  const { mouse } = desktop.page;
  const app = await desktop.startTestApp('tab');
  const main = await desktop.window('protocols main');
  const box = (await main.frame.locator('.hit').boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await mouse.move(x, y);
  await mouse.down();
  app.do('pull');
  const tab = await desktop.window('protocols tab');
  await tab.expect({ carried: true });

  await mouse.move(x + 40, y + 30);
  await expect.poll(async () => {
    const held = (await tab.frame.locator('.content').boundingBox())!;
    return [Math.round(x + 40 - held.x), Math.round(y + 30 - held.y)];
  }, 'held where the app said').toEqual([20, 10]);
  const below = await desktop.page.evaluate(([x, y]) => document.elementFromPoint(x, y)!.closest('.window')!.getAttribute('data-id'), [x + 40, y + 30]);
  expect(below, 'the pointer reaches what’s below it').toBe(String(main.id));

  await mouse.move(2, 400, { steps: 3 });
  await expect(desktop.page.locator('.snap-preview')).toBeVisible();
  await mouse.up();
  await tab.expect({ tiled: 'left' });
  await expect.poll(async () => (await tab.state())!.carried).toBeFalsy();
});

test('an app’s window comes back where it was', async ({ desktop }) => {
  const app = await desktop.startTestApp('named-launch');
  const window = await desktop.window('protocols named');
  await window.place(333, 211);
  await desktop.page.waitForTimeout(1000); // the page tells the session in batches
  await app.stop();
  await window.waitClosed();

  await desktop.startTestApp('named-launch');
  const again = await desktop.window('protocols named');
  await again.expect({ x: 333, y: 211 });
  expect(await desktop.focusedId(), 'in front').toBe(again.id);
});

test('a see-through window stays see-through as video', async ({ desktop }) => {
  const { page, webde } = desktop;
  const app = await desktop.openScrolling({ columns: 15 });
  const log = () => webde.read(`logs/${webde.files('logs').find((name) => /^session-\w+\.log$/.test(name))}`) ?? '';
  await expect.poll(log, { message: 'it to be sent as video' }).toMatch(/frames drawn, \d+ sent \(video\)/);
  // Pixels right of its text, as the page has them.
  const opacity = () => app.frame.locator('canvas').first().evaluate((c: HTMLCanvasElement) => {
    const copy = document.createElement('canvas');
    [copy.width, copy.height] = [c.width, c.height];
    const ctx = copy.getContext('2d')!;
    ctx.drawImage(c, 0, 0);
    return ctx.getImageData(Math.round(c.width * 0.97), Math.round(c.height / 2), 1, 1).data[3];
  });
  for (let i = 0; i < 10; i++) {
    const a = await opacity();
    expect(a).toBeGreaterThan(110);
    expect(a).toBeLessThan(145);
    await page.waitForTimeout(100);
  }
});

// A window's first picture can be here before the page has made its canvas,
// and an app that draws once sends no other.
test('a window that draws before the page is ready for it isn’t blank', async ({ webde, page }) => {
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage as any;
    Worker.prototype.postMessage = function (this: Worker, message: any, ...rest: unknown[]) {
      if (message?.t === 'canvas') setTimeout(() => post.call(this, message, ...rest), 600);
      else post.call(this, message, ...rest);
    } as any;
  });
  await page.goto(webde.loginLink());
  const desktop = new Desktop(page, webde);
  await desktop.newSession();
  const window = await desktop.newWindow(() => desktop.spawn("foot sh -c 'printf \"\\033[?25l\"; sleep 60'"));
  await expect.poll(() => window.frame.locator('canvas').first().evaluate((c: HTMLCanvasElement) => c.width)).toBeGreaterThan(0);
});

// Browsers may take a canvas's picture away (the graphics driver started
// over, the computer slept) and give it back blank.
test('a window whose picture the browser lost is drawn again', async ({ desktop, page }) => {
  const worker = page.workers().find((w) => w.url().includes('net-worker'))!;
  // So that the test can get at the canvases it draws on.
  await worker.evaluate(() => {
    const kept: OffscreenCanvas[] = (self as any).canvases = [], get = OffscreenCanvas.prototype.getContext as any;
    OffscreenCanvas.prototype.getContext = function (this: OffscreenCanvas, ...a: unknown[]) { kept.push(this); return get.apply(this, a); } as any;
  });
  const window = await desktop.openTerminal();
  const solid = () => window.frame.locator('canvas').first().evaluate((canvas: HTMLCanvasElement) => {
    const copy = document.createElement('canvas');
    copy.width = copy.height = 16;
    const context = copy.getContext('2d')!;
    context.drawImage(canvas, 0, 0, 16, 16);
    return context.getImageData(0, 0, 16, 16).data.filter((_, i) => i % 4 === 3).every((alpha) => alpha > 250);
  });
  await expect.poll(solid).toBe(true);
  await page.waitForTimeout(1000); // it's done drawing
  // Twice in a row, as they come: the second right after the first repaint was asked for.
  for (const wait of [150, 0]) {
    await worker.evaluate(() => {
      for (const canvas of (self as any).canvases as OffscreenCanvas[]) {
        canvas.width = canvas.width; // blank
        canvas.dispatchEvent(new Event('contextrestored'));
      }
    });
    await page.waitForTimeout(wait);
  }
  await expect.poll(solid, { timeout: 5000 }).toBe(true);
});

for (const scale of [1.5, 2]) {
  test.describe(`on a screen of ${scale}×`, () => {
    test.use({ deviceScaleFactor: scale });

    test('an X11 app is sharp: each of its pixels is one of the screen', async ({ desktop, webde }) => {
      const app = new TestApp(desktop, `${webde.folder}/x11`);
      await desktop.waitForX11();
      await desktop.spawn(`GDK_BACKEND=x11 python3 ${ROOT}/tests/apps/probe.py ${app.folder} x11`);
      await app.waitLog('ready');
      app.do('stripes');
      const window = await desktop.window('x11 stripes');
      // Its lines are a pixel wide, black and white by turns.
      const lines = () => window.frame.locator('canvas').first().evaluate((canvas: HTMLCanvasElement) => {
        if (!canvas.width) return []; // nothing drawn yet
        const copy = document.createElement('canvas');
        [copy.width, copy.height] = [canvas.width, canvas.height];
        const context = copy.getContext('2d')!;
        context.drawImage(canvas, 0, 0);
        const row = context.getImageData(0, Math.round(canvas.height / 2), canvas.width, 1).data;
        return Array.from({ length: canvas.width - 1 }, (_, x) => row[x * 4]);
      });
      await expect.poll(async () => {
        const row = await lines();
        return row.length > 250 && row.every((v, x) => (x % 2 ? v > 250 : v < 5));
      }, { message: 'lines a pixel wide' }).toBe(true);
    });
  });
}

test('a full-screen window smaller than the screen is in the middle, on black', async ({ desktop, page }) => {
  await desktop.startTestApp('screen');
  const app = await desktop.window('protocols screen');
  await page.evaluate((id) => { const s = webde.manager.active!; s.setFullscreen(s.wins.get(id)!, true); }, app.id);
  const middle = (box: { x: number; y: number; width: number; height: number } | null) => box && [box.x + box.width / 2, box.y + box.height / 2];
  const { width, height } = page.viewportSize()!;
  await expect.poll(async () => middle(await app.frame.locator('canvas').boundingBox())).toEqual([width / 2, height / 2]);
  // (Waited for too: the window's opening animation may be a hair from its end.)
  const size = (box: { width: number; height: number } | null) => box && [box.width, box.height];
  await expect.poll(async () => size(await app.frame.locator('canvas').boundingBox()), { message: 'at its own size' }).toEqual([400, 300]);
  await expect(app.frame.locator('.content')).toHaveCSS('background-color', 'rgb(0, 0, 0)');
});

test('the browser stays full screen while a game leaves it for a moment', async ({ desktop, page }) => {
  const app = await desktop.openTerminal();
  const set = (...states: boolean[]) => page.evaluate(([id, states]) => {
    const s = webde.manager.active!;
    for (const on of states) s.setFullscreen(s.wins.get(id)!, on);
  }, [app.id, states] as const);
  const full = () => page.evaluate(() => !!document.fullscreenElement);
  // (The browser allows it right after a key press.)
  await page.keyboard.press('a');
  await set(true);
  await expect.poll(full).toBe(true);

  // Wine does this as the user comes back to a game.
  await set(false, true);
  await page.waitForTimeout(1500);
  expect(await full()).toBe(true);

  await set(false);
  await expect.poll(full, { message: 'and leaves with it' }).toBe(false);

  // Back just as the browser is leaving.
  await page.keyboard.press('a');
  await set(true);
  await expect.poll(full).toBe(true);
  await page.evaluate((id) => {
    const s = webde.manager.active!, exit = document.exitFullscreen.bind(document);
    document.exitFullscreen = () => { queueMicrotask(() => s.setFullscreen(s.wins.get(id)!, true)); return exit(); };
    s.setFullscreen(s.wins.get(id)!, false);
  }, app.id);
  await page.keyboard.press('a');
  await page.waitForTimeout(1500);
  expect(await full()).toBe(true);
});

test('a browser’s bar sliding in and out doesn’t resize maximized windows', async ({ desktop, page }) => {
  // (As over a slow link: on this machine, resizing is live.)
  await page.evaluate(() => { (webde.manager.active as any).resizeMode = () => 'pause'; });
  const app = await desktop.openTerminal();
  await page.evaluate((id) => {
    const s = webde.manager.active! as any;
    s.maximize(s.wins.get(id), true);
    const send = s.send.bind(s);
    (window as any).sizes = [];
    s.send = (m: any) => { if (m.t === 'configure') (window as any).sizes.push(m.h); return send(m); };
  }, app.id);
  const { width, height } = page.viewportSize()!;
  const slide = async (to: number, step: number) => {
    for (let h = page.viewportSize()!.height; h !== to;) {
      h += step;
      await page.setViewportSize({ width, height: h });
    }
  };
  // The new heights the app was told since the last time. (The same one twice
  // is nothing new to it.)
  let seen = 0;
  const all = () => page.evaluate(() => (window as any).sizes as number[]);
  const sizes = async () => (await all()).filter((h, i, a) => i >= seen && h !== a[i - 1]);
  const forget = async () => { seen = (await all()).length; };
  await page.waitForTimeout(1000);
  await forget();
  await slide(height - 30, -5);
  await slide(height, 5);
  await page.waitForTimeout(1200);
  expect(await sizes(), 'undone at once').toEqual([]);
  await slide(height - 30, -5);
  await expect.poll(sizes, { message: 'it stays: one resize' }).toHaveLength(1);
  await forget();
  // The browser's window itself, made smaller.
  await slide(height - 330, -30);
  await page.waitForTimeout(500);
  const told = await sizes();
  expect(told.length).toBeGreaterThan(0);
  expect(told.length, 'not one for each step').toBeLessThan(5);
  expect(await page.evaluate((id) => {
    const s = webde.manager.active!, w = s.wins.get(id)!;
    return w.y + w.sizeOverride!.h <= s.height;
  }, app.id)).toBe(true);
});
