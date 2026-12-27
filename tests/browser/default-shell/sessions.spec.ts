// Sessions: renaming, choosing one, and one for a phone.

import { expect, test } from '../support/test.ts';
import type { SessionInfo } from '../../../web/packages/client/src/index.ts';
import type { Desktop } from '../support/desktop.ts';
import { ROOT } from '../support/webde.ts';

test('a new tab offers the sessions; a reload keeps its own', async ({ desktop }) => {
  const { page } = desktop;
  const name = await page.evaluate(() => webde.manager.active!.name);
  // One no tab shows, too: still not chosen for it.
  await page.evaluate(async () => { const here = webde.manager.activeId!; const free = await webde.manager.create('Free'); webde.manager.detach(free!.id); webde.manager.activate(here); });
  const tab = await page.context().newPage();
  await tab.goto(desktop.webde.url);
  await expect(tab.locator('.picker')).toBeVisible();
  await expect(tab.locator('.picker .session-row', { hasText: 'Free' })).toBeVisible();
  await tab.close();
  await desktop.reload();
  expect(await page.evaluate(() => webde.manager.active?.name)).toBe(name);
});

test('after the server starts again, a tab offers the sessions', async ({ desktop }) => {
  const { page } = desktop;
  const name = await page.evaluate(() => webde.manager.active!.name);
  // As the list says after a restart (the sessions themselves outlive it).
  await page.route('**/api/sessions', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    await route.fulfill({ json: { ...await (await route.fetch()).json(), server_start: 'again' } });
  });
  await page.evaluate(() => webde.manager.refresh());
  await expect(desktop.picker).toBeVisible();
  await desktop.picker.locator('.session-row', { hasText: name }).click();
  await desktop.waitConnected();
  // Chosen since: a reload keeps it.
  await desktop.reload();
  expect(await page.evaluate(() => webde.manager.active?.name)).toBe(name);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('renaming one: Enter renames, Escape cancels', async ({ desktop }) => {
  const { page } = desktop;
  const button = desktop.bar.locator('.sessions-btn'), name = button.locator('span').first(), field = desktop.dialog.getByRole('textbox');
  const before = await name.innerText();
  await button.click();
  const rename = async () => {
    await desktop.openMenu(page.locator('.session-row').first());
    await desktop.chooseFromMenu(/^Rename/);
    await expect(field).toBeFocused();
    await expect(field).toHaveValue(before);
  };
  await rename();
  await field.fill('Not this');
  await field.press('Escape');
  await expect(field).toBeHidden();
  await expect(name).toHaveText(before);
  if (!await page.locator('.session-row').first().isVisible()) await button.click();
  await rename();
  await field.fill('Renamed');
  await field.press('Enter');
  await expect(name).toHaveText('Renamed');
});

test('the list says what each one runs and uses', async ({ desktop }) => {
  await desktop.bar.locator('.sessions-btn').click();
  const stats = desktop.page.locator('.session-row').first().locator('.session-stats');
  await expect(stats).toHaveText(/^(\d+ apps?, \d+ windows?|No apps open), [\d.]+ (KB|MB|GB)/);
  // CPU from the second reading on (the average since the first).
  await expect(stats).toHaveText(/, (<1|\d+)% CPU$/, { timeout: 10_000 });
  await expect(stats).toHaveAttribute('title', /^Started .+ ago\./);
});

test('one open on another device says which, and from where', async ({ desktop }) => {
  const { page } = desktop;
  const phone: SessionInfo = {
    id: 'phones', name: 'Phone’s', created: Date.now() / 1000 - 600, state: 'running', attached: 1, app_groups: [],
    viewers: [{ device: 'd1', name: 'Pixel 8', kind: 'device', this_device: false, since: Date.now() / 1000 - 60, addr: '100.70.0.2',
      tailnet: { user: 'tester@github', device: 'pixel-8', relay: 'fra' } }],
  };
  await page.route('**/api/sessions', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const answer = await (await route.fetch()).json();
    await route.fulfill({ json: { ...answer, sessions: [...answer.sessions, phone] } });
  });
  await page.evaluate(() => webde.manager.refresh());
  await desktop.bar.locator('.sessions-btn').click();
  const where = page.locator('.session-row', { hasText: 'Phone’s' }).locator('small').first();
  await expect(where).toHaveText('Open on Pixel 8 over Tailscale, relayed. Click to move it here.');
  await expect(where).toHaveAttribute('title', /^Pixel 8, from 100\.70\.0\.2, since .+\. On the tailnet, it’s pixel-8, owned by tester@github, relayed through a Tailscale server \(fra\)\.$/);
  // The list asks again every few seconds: not of a WebDE that's stopping.
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('hovering one shows how it looked when last shown', async ({ desktop }) => {
  const { page } = desktop;
  await desktop.openTerminal();
  const first = await page.evaluate(() => webde.manager.activeId!);
  // Showing another: the first one's still is taken as it's left.
  await page.evaluate(() => webde.manager.create('Other'));
  await expect.poll(() => page.evaluate((id) => webde.manager.activeId !== id, first)).toBe(true);
  await expect.poll(() => page.evaluate(async (id) => { await webde.manager.refresh(); return !!webde.manager.info(id)?.preview_at; }, first), { timeout: 10_000 }).toBe(true);
  await desktop.bar.locator('.sessions-btn').click();
  const row = page.locator('.session-row').filter({ has: page.locator('.dot.here') }).filter({ hasNotText: 'Current session' }).first();
  await row.hover();
  const card = page.locator('.session-preview');
  await expect(card).toBeVisible();
  await expect(card.locator('small')).toHaveText(/, just now$/);
  // A real picture, with the terminal in it: not all one colour.
  const colours = await card.locator('img').evaluate(async (img: HTMLImageElement) => {
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const g = c.getContext('2d')!;
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data, seen = new Set<number>();
    for (let i = 0; i < d.length; i += 4 * 97) seen.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
    return { width: img.naturalWidth, colours: seen.size };
  });
  expect(colours.width).toBe(480);
  expect(colours.colours).toBeGreaterThan(3);
  await page.mouse.move(5, 5);
  await expect(card).toBeHidden();
});

test('with none open, the page offers them', async ({ desktop }) => {
  await desktop.page.evaluate(() => webde.manager.list.forEach((session) => webde.manager.detach(session.id)));
  const picker = desktop.page.locator('.picker');
  await picker.locator('.session-main').first().click();
  await expect(picker).toBeHidden();
  await desktop.waitConnected();
});

test.describe('a session for a phone', () => {
  const tiles = (desktop: Desktop) => desktop.page.locator('.m-sheet .m-tile');

  test.beforeEach(async ({ desktop: { page } }) => {
    await page.evaluate(() => webde.manager.create(undefined, true));
    await expect(page.locator('.m-home .m-app').first()).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.shell.mobile .m-nav')).toBeVisible();
  });

  test('its quick settings say each setting’s state in words', async ({ desktop }) => {
    await desktop.page.locator('.m-clock').click();
    await expect(tiles(desktop).nth(5)).toBeVisible();
    const keyboard = tiles(desktop).filter({ hasText: 'Keyboard' });
    await expect(keyboard).toHaveAttribute('aria-pressed', /true|false/);
    await expect(keyboard.locator('.k-toggle-tile-state')).toHaveText(/^(On|Off)$/);
    const settings = tiles(desktop).filter({ hasText: 'Settings' });
    await expect(settings.locator('.k-toggle-tile-state'), 'a button isn’t on or off').toHaveCount(0);
    expect(await settings.getAttribute('aria-pressed')).toBeNull();
  });

  test('is solid without translucent panels', async ({ desktop: { page } }) => {
    // (Off for every browser, as it was once chosen: this one has no choice of its own.)
    await page.evaluate(() => {
      localStorage.removeItem('webde.panels');
      dispatchEvent(new StorageEvent('storage', { key: 'webde.panels' }));
      webde.shell.update((c) => { c.theme.blur = false; return c; });
    });
    const look = (of: string) => page.locator(of).evaluate((el) => { const { backgroundColor, backdropFilter } = getComputedStyle(el); return [backgroundColor, backdropFilter]; });
    const solid = [expect.stringMatching(/^rgb\(/), 'none'];
    expect(await look('.m-home')).toEqual(solid);
    await page.getByTitle('Open apps').click();
    expect(await look('.m-switcher')).toEqual(solid);
  });

  test('its app switcher has a card per window, which closes it', async ({ desktop }) => {
    const { page } = desktop;
    await page.locator('.m-clock').click();
    await tiles(desktop).filter({ hasText: 'Settings' }).click();
    await expect(desktop.settings.window).toBeVisible();
    await page.getByTitle('Open apps').click();
    const card = page.locator('.m-switcher .m-card');
    await expect(card.locator('.k-wcard-title')).toHaveText('Settings');
    await card.hover();
    await card.locator('.k-wcard-close').click();
    await expect(card).toHaveCount(0);
    await expect(desktop.settings.window).toBeHidden();
  });
});

test('a single-instance app moves here, even straight after starting it elsewhere', async ({ desktop }) => {
  const { page } = desktop;
  const folder = `${desktop.webde.folder}/single`, cmd = `python3 ${ROOT}/tests/apps/single.py ${folder}`;
  const launch = () => page.evaluate((cmd) => { void webde.launch(webde.manager.active, cmd, 'Single', 'webde-probe'); }, cmd);
  // A session tells what it runs every few seconds: here, not yet.
  await page.route('**/api/sessions', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const answer = await (await route.fetch()).json();
    await route.fulfill({ json: { ...answer, sessions: answer.sessions.map((x: object) => ({ ...x, apps: [], app_groups: [] })) } });
  });
  const first = await page.evaluate(() => webde.manager.active!.name);
  await launch();
  await desktop.window('single');
  await page.evaluate(() => webde.manager.create('Other'));
  await expect.poll(() => page.evaluate(() => webde.manager.active?.name)).toBe('Other');
  await launch();
  const dialog = desktop.dialog;
  await expect(dialog).toContainText(`Single is open in “${first}”`);
  // Its report comes in; moving it follows it there until it has ended.
  await page.unrouteAll({ behavior: 'wait' });
  await expect.poll(() => page.evaluate(async () => { await webde.manager.refresh(); return webde.manager.list.some((x) => x.apps?.includes('webde-probe')); }), { timeout: 10_000 }).toBe(true);
  // Everything it says from here on, besides the question (set up before the click: “Closing” can
  // be gone again soon after it).
  await page.evaluate(() => {
    const said: string[] = (window as any).said = [];
    new MutationObserver(() => {
      for (const e of document.querySelectorAll('.k-toast, [role=dialog]')) if (!said.includes(e.textContent!) && !e.textContent!.includes('is open in')) said.push(e.textContent!);
    }).observe(document.body, { childList: true, subtree: true });
  });
  await dialog.getByRole('button', { name: 'Move it here' }).click();
  await desktop.window('single');
  expect(await page.evaluate(() => webde.manager.active?.name)).toBe('Other');
  // Closed there for the move, it ended with an error code: nothing to
  // report (that would come a few seconds after it ended).
  await page.waitForTimeout(5000);
  expect(await page.evaluate(() => (window as any).said)).toEqual([expect.stringMatching(/^Closing Single/), expect.stringMatching(/^Starting Single here/)]);
});
