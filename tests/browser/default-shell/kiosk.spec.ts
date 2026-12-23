// The kiosk's settings. There's no kiosk here: the server's answers about it
// are made up.

import type { KioskInfo, KioskPointer } from '../../../web/packages/client/src/index.ts';
import { expect, test } from '../support/test.ts';

const pointer: KioskPointer = { accel_profile: 'adaptive', speed: 0, natural_scroll: false, left_handed: false, scroll_factor: 1, tap: true, disable_while_typing: true };
const KIOSK: KioskInfo = {
  available: true,
  inputs: [{ name: 'pad', type: 'touchpad' }],
  outputs: [{ name: 'DP-1', description: 'Test screen', active: true, scale: 1, adaptive_sync: false, current: '1920x1080@60Hz', modes: ['1920x1080@60Hz'] }],
  settings: { mouse: pointer, touchpad: pointer, keyboard: { layout: 'us', variant: '', options: '', repeat_delay: 600, repeat_rate: 25 }, outputs: [], shortcuts: [] },
};

test('the kiosk’s input, screens and shortcuts', async ({ desktop }) => {
  const { page, settings } = desktop;
  const saved: KioskInfo['settings'][] = [];
  await page.route('**/api/config', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const answer = await route.fetch();
    await route.fulfill({ json: { ...await answer.json(), kiosk: true } });
  });
  await page.route('**/api/kiosk', (route) => {
    if (route.request().method() !== 'PUT') return route.fulfill({ json: KIOSK });
    saved.push(route.request().postDataJSON());
    return route.fulfill({ json: {} });
  });

  await desktop.openSettings();
  await settings.openSection('Displays & input');
  await settings.setting('kiosk.touchpad.tap').getByRole('switch').click();
  await expect.poll(() => saved.at(-1)?.touchpad.tap).toBe(false);

  await settings.search.fill('refresh rate');
  await expect(settings.setting('kiosk.screens')).toBeVisible();
  await settings.search.clear();
  await settings.openSection('Keyboard shortcuts');
  await expect(settings.setting('keys.shortcuts').locator('.sc-list')).toBeVisible();
  await expect(settings.body.getByRole('heading', { level: 3 }).first(), 'the kiosk’s have a heading of their own').toHaveText('Kiosk');
  await expect(settings.setting('kiosk.shortcuts')).toBeVisible();
});
