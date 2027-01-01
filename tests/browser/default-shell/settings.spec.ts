// Settings: finding a setting, changing it, and the Appearance section.

import type { Page } from '@playwright/test';
import { expect, test } from '../support/test.ts';
import { PASSWORD } from '../support/webde.ts';

const SECTIONS = ['Appearance', 'Fonts & cursors', 'Desktop & bars', 'Displays & input', 'Keyboard shortcuts', 'Sound', 'Streaming', 'Apps', 'Sessions', 'Assistants', 'Devices & login', 'Remote access', 'System', 'About'];

test.beforeEach(({ desktop }) => desktop.openSettings());

test('every section has something in it', async ({ desktop: { settings } }) => {
  await expect(settings.sections()).toHaveText(SECTIONS);
  for (const name of SECTIONS) {
    await settings.openSection(name);
    await expect(settings.body.locator('[data-setting]').first(), name).toBeVisible();
  }
});

test.describe('search', () => {
  for (const [words, ids] of [
    ['microphone', ['sound.input', 'sound.echoCancellation']],
    ['dark', ['theme.scheme']], // one of its choices
    ['frame rate', ['stream.own.max_fps', 'stream.max_fps']], // one is folded away
  ] as const) {
    test(`“${words}” finds ${ids.join(' and ')}`, async ({ desktop: { settings } }) => {
      await settings.search.fill(words);
      await expect.poll(() => settings.shown()).toEqual(expect.arrayContaining([...ids]));
      await expect(settings.body.locator('mark').first(), 'the words are marked').toBeVisible();
    });
  }

  test('says when there’s nothing, and Escape clears it', async ({ desktop: { settings } }) => {
    await settings.search.fill('xyzzy');
    await expect(settings.window.locator('.settings-empty')).toContainText('No settings match');
    await settings.search.press('Escape');
    await expect(settings.search).toHaveValue('');
  });

  test('Enter shows the first result in its section', async ({ desktop: { settings } }) => {
    await settings.search.fill('wallpaper');
    await settings.search.press('Enter');
    await expect(settings.section).toHaveText('Appearance');
    await expect(settings.target).toHaveAttribute('data-setting', 'theme.wallpaper');
  });
});

test('rarely changed settings are folded away in their group, and a link unfolds them', async ({ desktop }) => {
  const { settings } = desktop;
  await settings.openSection('Displays & input');
  await expect(settings.setting('keys.test')).toBeHidden();
  const fold = settings.body.getByRole('button', { name: 'Key and mouse tests (2)' });
  await fold.click();
  await expect(settings.setting('keys.test')).toBeVisible();
  await fold.click();
  await expect(settings.setting('keys.test')).toBeHidden();
  await desktop.openSettings(undefined, 'stream.own.codec');
  await expect(settings.setting('stream.own.codec')).toBeInViewport();
  await expect(settings.setting('stream.codec'), 'only its own group').toBeHidden();
});

test('the open section’s groups are listed under it, and lead there by keyboard', async ({ desktop: { page, settings } }) => {
  const links = settings.window.locator('.k-nav-link');
  await expect(links).toHaveText(['Colours', 'Wallpaper', 'Effects', 'Windows', 'Apps', 'Clock', 'Screensaver', 'Login screen']);
  await settings.section.focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowDown');
  await expect(links.filter({ hasText: 'Windows' })).toBeFocused();
  await page.keyboard.press('Enter');
  const windows = settings.body.getByRole('heading', { name: 'Windows', exact: true });
  await expect(windows).toBeInViewport();
  await expect(settings.setting('theme.scheme')).not.toBeInViewport();
  await page.keyboard.press('Tab');
  await expect(settings.setting('theme.buttonStyle').locator(':focus'), 'Tab goes on from there').toHaveCount(1);
  await settings.openSection('Fonts & cursors');
  await expect(links).toHaveText(['Text', 'Pointer']);
});

test('a device is renamed with Edit; when it locks takes the password', async ({ desktop }) => {
  const { page, settings } = desktop;
  await settings.openSection('Devices & login');
  const list = settings.setting('devices'), row = list.locator('.set-device').filter({ hasText: 'This browser' });
  await row.getByRole('button', { name: /^Edit/ }).click();
  const form = row.getByRole('group');
  await expect(form.getByLabel('Name')).toBeFocused();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Test bench');
  await page.keyboard.press('Enter');
  await expect(form).toHaveCount(0);
  await expect(row).toContainText('Test bench');

  await row.getByRole('button', { name: 'Edit Test bench' }).click();
  await form.getByLabel('Lock when unused for').selectOption('3 days');
  await form.getByLabel('Password').fill(PASSWORD);
  await page.keyboard.press('Enter');
  await expect(form).toHaveCount(0);
  await expect(row).toContainText('locks after 3 days');
});

test('a system setting is saved with the Save bar, and can be reset', async ({ desktop: { settings }, webde }) => {
  await settings.search.fill('restore sessions');
  const restore = settings.setting('session.restore'), select = restore.getByRole('combobox');
  await select.selectOption('never');
  await expect(settings.saveBar).toContainText('1 setting changed');
  await settings.saveBar.getByRole('button', { name: 'Save' }).click();
  await expect(settings.saveBar).toBeHidden();
  expect(webde.read('config/config.toml')).toMatch(/\[session\]\s+restore = "never"/);

  await restore.getByRole('button', { name: 'Reset' }).click();
  await expect(select, 'back to the default').toHaveValue('ask');
  await settings.saveBar.getByRole('button', { name: 'Discard' }).click();
  await expect(settings.saveBar).toBeHidden();
  await expect(select).toHaveValue('never');
});

test('the theme is picked from pictures and applies at once', async ({ desktop: { page, settings } }) => {
  await settings.openSection('Appearance');
  await expect(settings.setting('theme.scheme').locator('.k-card .k-mini .k-titlebar'), 'each with a window').toHaveCount(5);
  await expect(page.locator('html')).toHaveClass(/light/);
  await settings.card('theme.scheme', 'dark').click();
  await expect(page.locator('html')).not.toHaveClass(/light/);
});

test('window buttons: their style and their side are separate', async ({ desktop: { page, settings } }) => {
  await settings.openSection('Appearance');
  // (Settings' own title bar, not those in the pictures.)
  const buttons = (side: string, style: string) => page.locator(`.window > .k-titlebar.k-${side} .k-wbtns${style}`);
  await settings.card('theme.buttonStyle', 'circles').click();
  await expect(buttons('left', '.k-circles')).toBeVisible();
  await settings.card('theme.buttons', 'right').click();
  await expect(buttons('right', '.k-circles')).toBeVisible();
  await expect(settings.setting('theme.buttons').locator('.k-mini .k-circles'), 'the pictures of the sides show the style').toHaveCount(2);
  await settings.card('theme.buttonStyle', 'icons').click();
  await expect(buttons('right', ':not(.k-circles)')).toBeVisible();
});

test('the order of the bar’s widgets is changed by keyboard and by dragging', async ({ desktop: { page, settings } }) => {
  await settings.openSection('Desktop & bars');
  const list = settings.window.locator('.set-bar .k-reorder').first(), names = list.locator('.k-reorder-label');
  const before = await names.allInnerTexts(), moved = [before[1], before[0], ...before.slice(2)];

  await list.focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Alt+ArrowDown');
  await expect(names).toHaveText(moved);
  await expect(settings.window.locator('.set-bar .k-sr').first(), 'screen readers hear it').toHaveText(`${before[0]} moved to 2 of ${before.length}`);

  const items = list.locator('.k-reorder-item');
  const grip = (await items.nth(1).locator('.k-reorder-grip').boundingBox())!, first = (await items.nth(0).boundingBox())!;
  const x = grip.x + grip.width / 2;
  await page.mouse.move(x, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, first.y + 4, { steps: 5 });
  await expect(list.locator('.k-lifted')).toBeVisible();
  await page.mouse.up();
  await expect(names).toHaveText(before);
});

test.describe('in a browser that can’t keep up', () => {
  test.use({ slowBrowser: true });

  test('Automatic makes the panels solid, says so, and tries again when asked', async ({ desktop, page }) => {
    const translucent = () => page.evaluate(() => getComputedStyle(document.querySelector('.bar')!).backdropFilter !== 'none');
    expect(await translucent()).toBe(true);
    // Its page is kept busy, while a terminal scrolls.
    const busy = () => page.evaluate(() => { const w = window as { busy?: number }; w.busy = window.setInterval(() => { const until = performance.now() + 70; while (performance.now() < until); }, 75); });
    const rest = () => page.evaluate(() => clearInterval((window as { busy?: number }).busy));
    await desktop.openScrolling({ columns: 35 });
    await busy();
    const notice = page.locator('.toasts .k-toast').filter({ hasText: 'Translucent panels were turned off' });
    await expect(notice).toBeVisible({ timeout: 25_000 });
    await rest();
    expect(await translucent()).toBe(false);
    await desktop.openSettings('appearance');
    const row = desktop.settings.body.locator('[data-setting="theme.blur"]');
    await expect(row).toContainText('this browser couldn’t keep up');
    await row.getByRole('button', { name: 'Try again' }).click();
    await expect(row).not.toContainText('couldn’t keep up');
    expect(await translucent()).toBe(true);
    await notice.getByRole('button', { name: 'Undo' }).click();
    await expect(row.getByRole('tab', { name: 'On', exact: true })).toHaveAttribute('aria-selected', 'true');
    await page.reload();
    expect(await page.evaluate(() => localStorage.getItem('webde.panels'))).toContain('"on"');
  });
});

// Blurring what's behind them is most of what drawing the shell costs a
// browser without a GPU.
test('without translucent panels nothing is see-through, nor blurred', async ({ desktop, page }) => {
  await desktop.openTerminal();
  await desktop.settings.search.fill('transparency');
  await desktop.settings.body.locator('[data-setting="theme.blur"]').getByRole('tab', { name: 'Off' }).click();
  const glass = () => page.evaluate(() => [...document.querySelectorAll('body *')]
    .filter((el) => getComputedStyle(el).backdropFilter !== 'none').map((el) => el.className));
  const background = (of: string) => page.locator(of).evaluate((el) => getComputedStyle(el).backgroundColor);
  const solid = /^rgb\(/;

  expect(await glass()).toEqual([]);
  expect(await background('.bar')).toMatch(solid);
  await desktop.openLauncher();
  expect(await glass()).toEqual([]);
  await page.keyboard.press('Escape');

  await page.keyboard.press('Meta+w');
  await expect(page.locator('.overview')).toBeVisible();
  expect(await glass()).toEqual([]);
  expect(await background('.overview')).toMatch(solid);
  await page.keyboard.press('Escape');

  // A colour scheme brings colours of its own for the panels: with one too,
  // and see-through again when they're wanted.
  await page.evaluate(() => webde.shell.update((c) => {
    c.theme.scheme = { name: 'Test', colors: ['#1e1e2e', '#181825', '#313244', '#45475a', '#585b70', '#cdd6f4', '#f5e0dc', '#b4befe', '#f38ba8', '#fab387', '#f9e2af', '#a6e3a1', '#94e2d5', '#89b4fa', '#cba6f7', '#f2cdcd'] };
    return c;
  }));
  await expect.poll(() => background('.bar')).toBe('rgb(24, 24, 37)');
  await desktop.settings.body.locator('[data-setting="theme.blur"]').getByRole('tab', { name: 'On', exact: true }).click();
  await expect.poll(() => background('.bar')).toMatch(/^rgba\(24, 24, 37, 0\.86\)$/);
});

test('About says which build this is, and where its source is', async ({ desktop: { settings, page } }) => {
  await settings.openSection('About');
  const build = settings.body.locator('.set-about dt', { hasText: 'Build' }).locator('xpath=following-sibling::dd[1]');
  await expect(build).toHaveText(/^([0-9a-f]{7,}|unknown)( with uncommitted changes)?, built .*\d:\d\d/);
  await expect(settings.body.getByRole('link', { name: 'github.com/presi300/WebDE' })).toHaveAttribute('href', 'https://github.com/presi300/WebDE');
});

test.describe("a list the server can't give", () => {
  test.use({ expectedErrors: [/500/] });

  test('leaves the page of fonts and cursors working', async ({ page, desktop }) => {
    for (const what of ['cursor-themes', 'icon-themes', 'fonts']) {
      await page.route(`**/api/${what}`, (route) => route.fulfill({ status: 500, json: { error: 'no' } }));
    }
    const answered = page.waitForResponse('**/api/cursor-themes');
    await page.evaluate(() => webde.openSettings('fonts'));
    await answered;
    await expect(page.getByRole('combobox', { name: 'Cursor theme' })).toBeVisible();
    await expect(desktop.bar).toBeVisible();
  });
});

test.describe('the desktop’s settings in two browsers', () => {
  const saved = (page: Page) => page.evaluate(async () => (await (await fetch('/api/shell')).json()).user);

  test('each keeps what the other changed, and shows it', async ({ desktop: { page }, webde: server }) => {
    const other = await page.context().newPage();
    await other.goto(server.loginLink());
    await expect.poll(() => other.evaluate(() => (webde.shell as any).loaded)).toBe(true);
    await page.evaluate(() => webde.shell.update((c) => ({ ...c, theme: { ...c.theme, radius: 3 } })));
    await other.evaluate(() => webde.shell.update((c) => ({ ...c, saver: { ...c.saver, minutes: 17 } })));
    await expect.poll(() => saved(page)).toMatchObject({ theme: { radius: 3 }, saver: { minutes: 17 } });
    // (Heard of with the sessions, every few seconds.)
    await expect.poll(() => page.evaluate(() => webde.shell.get().saver.minutes), { timeout: 15_000 }).toBe(17);
    await expect.poll(() => other.evaluate(() => webde.shell.get().theme.radius), { timeout: 15_000 }).toBe(3);
    // A list changed there, then here: on top of it.
    const add = (name: string) => webde.shell.update((c) => ({ ...c, pinned: [...c.pinned, { id: name, name, cmd: name, icon: '' }] }));
    await page.evaluate(add, 'first');
    await expect.poll(() => other.evaluate(() => webde.shell.get().pinned.some((p: any) => p.id === 'first')), { timeout: 15_000 }).toBe(true);
    await other.evaluate(add, 'second');
    await expect.poll(async () => (await saved(page)).pinned?.map((p: any) => p.id)).toEqual(['p-foot', 'first', 'second']);
    await other.close();
  });

  test.describe('when they can’t be loaded', () => {
    test.use({ expectedErrors: [/shell settings|Failed to load resource/] });

    test('nothing is saved until they are', async ({ desktop, page }) => {
      await page.evaluate(() => webde.shell.update((c) => ({ ...c, theme: { ...c.theme, radius: 3 } })));
      await expect.poll(() => saved(page)).toMatchObject({ theme: { radius: 3 } });
      // As in a browser that never had them, and a server that doesn't answer at first.
      let refused = 0, sent = 0;
      await page.route('**/api/shell', (route) => {
        if (route.request().method() !== 'GET') { sent++; return route.continue(); }
        // (Asked for ahead, and then again.)
        return refused++ < 2 ? route.abort() : route.continue();
      });
      await page.evaluate(() => localStorage.removeItem('webde.shell'));
      await desktop.reload();
      await page.evaluate(() => webde.shell.update((c) => ({ ...c, saver: { ...c.saver, minutes: 17 } })));
      await page.waitForTimeout(800);
      expect(sent, 'before they’re loaded').toBe(0);
      await expect.poll(() => saved(page), { timeout: 15_000 }).toMatchObject({ theme: { radius: 3 }, saver: { minutes: 17 } });
      expect(await page.evaluate(() => webde.shell.get().theme.radius)).toBe(3);
    });
  });
});
