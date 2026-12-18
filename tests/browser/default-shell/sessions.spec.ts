// Sessions: renaming, choosing one, and one for a phone.

import { expect, test } from '../support/test.ts';
import type { Desktop } from '../support/desktop.ts';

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
  const phone = {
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
  await expect(where).toHaveText('open on Pixel 8 over Tailscale, relayed. Click to move it here.');
  await expect(where).toHaveAttribute('title', /^Pixel 8, from 100\.70\.0\.2, since .+\. It’s tester@github’s pixel-8 on the tailnet, connected through a Tailscale server \(fra\)\.$/);
  // The list asks again every few seconds: not of a WebDE that's stopping.
  await page.unrouteAll({ behavior: 'ignoreErrors' });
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
    await page.evaluate(() => webde.shell.update((c) => { c.theme.blur = false; return c; }));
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
