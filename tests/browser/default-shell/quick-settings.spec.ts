// The quick settings: the panel behind the bar's status button.

import { expect, test } from '../support/test.ts';

test.beforeEach(({ desktop }) => desktop.openQuickSettings());

test('shows the connection, its tiles and where else to go', async ({ desktop }) => {
  const panel = desktop.quickSettings;
  await expect(panel).toContainText('Connected');
  await expect(panel).toContainText('fps');
  const tiles = await panel.locator('.quick-tile .k-toggle-tile-label').allInnerTexts();
  expect(tiles).toEqual(expect.arrayContaining(['Sound', 'Microphone', 'Do not disturb', 'Full screen']));
  for (const name of ['Send clipboard to apps', 'System monitor', 'Settings']) await expect(panel.locator('.quick-head-actions').getByRole('button', { name })).toBeVisible();
  await panel.locator('.quick-head-actions').getByRole('button', { name: 'Settings' }).click();
  await expect(desktop.settings.window).toBeVisible();
});

test('opens next to the bar, never over it or off the screen', async ({ desktop }) => {
  // (Once its opening animation is over.)
  await expect(async () => {
    const panel = (await desktop.quickSettings.boundingBox())!, bar = (await desktop.bar.boundingBox())!;
    expect(panel.y + panel.height).toBeLessThanOrEqual(bar.y);
    expect(panel.x + panel.width).toBeLessThanOrEqual(1280);
  }).toPass({ timeout: 3000 });
});

test('Do not disturb shows on the bar', async ({ desktop }) => {
  const tile = desktop.quickSettings.locator('.quick-tile', { hasText: 'Do not disturb' });
  const icon = desktop.bar.locator('.quick-btn .lucide-bell-off');
  await tile.click();
  await expect(icon).toBeVisible();
  await tile.click();
  await expect(icon).toBeHidden();
});

test('a quality picked here is kept and used by the session', async ({ desktop }) => {
  const { page } = desktop;
  const kept = () => page.evaluate(() => JSON.parse(localStorage.getItem('webde.stream') ?? '{}').quality);
  const used = () => page.evaluate(() => webde.manager.active!.net?.prefs?.quality);
  await desktop.quickSettings.getByRole('tab', { name: 'High' }).click();
  await expect.poll(kept).toBe('high');
  await expect.poll(used).toBe('high');
  await desktop.quickSettings.getByRole('tab', { name: 'Auto', exact: true }).click();
  await expect.poll(used).toBe('auto');
});

test('the sessions open in place', async ({ desktop }) => {
  await desktop.quickSettings.locator('.quick-parts').getByRole('button', { name: 'Sessions' }).click();
  await expect(desktop.quickSettings.locator('.session-list')).toBeVisible();
  await desktop.bar.locator('.quick-btn').click();
  await expect(desktop.quickSettings).toBeHidden();
});

test('its link scrolls Settings to the setting, and nothing else', async ({ desktop }) => {
  // With Settings partly below the screen's edge, this once scrolled the
  // whole desktop.
  const { page } = desktop;
  await desktop.openSettings();
  await page.evaluate(() => {
    const session = webde.manager.active!;
    const settings = [...session.wins.values()].find((w) => w.kind === 'web')!;
    settings.y = 420;
    session.changed();
  });
  if (!await desktop.quickSettings.isVisible()) await desktop.openQuickSettings();
  await desktop.quickSettings.locator('.quick-quality').getByRole('button', { name: 'More settings' }).click();
  await expect(desktop.settings.target).toHaveAttribute('data-setting', 'stream.own.quality');
  await expect(desktop.settings.target).toBeInViewport();
  const scrolled = await page.evaluate(() => [document.scrollingElement!, ...document.querySelectorAll('*')]
    .filter((e) => (e.scrollTop || e.scrollLeft) && !e.closest('.settings-body')).map((e) => e.className || e.tagName));
  expect(scrolled).toEqual([]);
});

test('another bar button closes it and opens its own menu', async ({ desktop }) => {
  const popovers = desktop.page.locator('.k-popover[role=dialog]');
  await desktop.bar.locator('.clock').click();
  await expect(desktop.quickSettings).toBeHidden();
  await expect(popovers).toHaveCount(1);
  // Its own button still closes it.
  await desktop.bar.locator('.clock').click();
  await expect(popovers).toHaveCount(0);
});
