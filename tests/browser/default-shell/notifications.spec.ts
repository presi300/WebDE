// Apps' notifications: as they come, and kept behind the clock.

import { expect, test } from '../support/test.ts';
import type { Desktop } from '../support/desktop.ts';

const STAYS = 0, GOES_BY_ITSELF = -1;

/** Send one the way an app does; it has a "Reply" button. */
function notify(desktop: Desktop, title: string, timeout: number) {
  return desktop.spawn('gdbus call --session --dest org.freedesktop.Notifications --object-path /org/freedesktop/Notifications '
    + `--method org.freedesktop.Notifications.Notify Test 0 '' ${title} 'A test notification' `
    + `'["default", "Open", "reply", "Reply"]' '{}' 'int32 ${timeout}'`);
}

const popups = (desktop: Desktop) => desktop.page.locator('.notifications .k-notification');
const list = (desktop: Desktop) => desktop.page.locator('.notice-list');
const dot = (desktop: Desktop) => desktop.bar.locator('.clock .clock-dot');

test('one shows with its actions, and dismissed it’s gone for good', async ({ desktop }) => {
  await notify(desktop, 'Hello', STAYS);
  const popup = popups(desktop).filter({ hasText: 'Hello' });
  await expect(popup).toBeVisible();
  await expect(popup.locator('.k-notification-actions button')).toHaveText(['Reply']);
  await popup.hover();
  await popup.locator('.k-notification-close').click();
  await expect(popups(desktop)).toHaveCount(0);
  expect(await desktop.page.evaluate(() => webde.manager.active!.notificationList)).toEqual([]);
});

test('one that went by itself waits behind the clock, over a reload too', async ({ desktop }) => {
  await notify(desktop, 'Later', GOES_BY_ITSELF);
  await expect(popups(desktop)).toHaveCount(1);
  await expect(popups(desktop)).toHaveCount(0, { timeout: 12_000 });
  for (const when of ['at once', 'after a reload']) {
    await expect(dot(desktop), when).toBeVisible();
    await desktop.bar.locator('.clock').click();
    await expect(list(desktop).locator('.k-notification-title'), when).toHaveText(['Later']);
    if (when === 'at once') await desktop.reload();
  }
  await list(desktop).getByRole('button', { name: 'Clear all' }).click();
  await expect(list(desktop).locator('.k-empty')).toBeVisible();
  await expect(dot(desktop)).toBeHidden();
});

test('with Do not disturb they go straight to the list', async ({ desktop }) => {
  await desktop.bar.locator('.clock').click();
  await desktop.page.locator('.notice-list-quiet').getByRole('switch').click();
  await notify(desktop, 'Quiet', GOES_BY_ITSELF);
  await expect(list(desktop).locator('.k-notification-title')).toHaveText(['Quiet']);
  await expect(popups(desktop)).toHaveCount(0);
});
