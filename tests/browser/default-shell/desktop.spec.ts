// The desktop itself: its menu, the widgets on it, and the bar's clock.

import { expect, test } from '../support/test.ts';

test('a login link opens the desktop, connected', async ({ desktop }) => {
  await expect(desktop.bar.locator('.task-icons')).toHaveCount(1);
  await expect(desktop.bar.locator('.task'), 'no button per window, unless chosen').toHaveCount(0);
});

test('the desktop’s menu opens the wallpaper setting', async ({ desktop }) => {
  await desktop.openMenu(desktop.wallpaper, { x: 600, y: 300 });
  await desktop.chooseFromMenu(/Change wallpaper/);
  await expect(desktop.settings.section).toHaveText('Appearance');
  await expect(desktop.settings.target).toHaveAttribute('data-setting', 'theme.wallpaper');
});

for (const [kind, add] of [['clock', 'Add clock'], ['note', 'Add note']]) {
  test(`a ${kind} on the desktop is added and removed from menus`, async ({ desktop }) => {
    const widgets = desktop.page.locator(`.desk-widget.kind-${kind}`);
    const before = await widgets.count();
    await desktop.openMenu(desktop.wallpaper, { x: 600, y: 300 });
    await desktop.chooseFromMenu(add);
    await expect(widgets).toHaveCount(before + 1);
    if (kind === 'clock') await expect(widgets.last()).toHaveText(/\d:\d\d/);
    await desktop.openMenu(widgets.last(), { x: 8, y: 8 });
    await desktop.chooseFromMenu('Remove widget');
    await expect(widgets).toHaveCount(before);
  });
}

test('the clock shows the month, and others by keyboard', async ({ desktop }) => {
  const { page } = desktop;
  await desktop.bar.locator('.clock').click();
  const calendar = page.locator('.calendar-popover'), month = calendar.locator('.k-calendar-month');
  const today = calendar.locator('.k-calendar-day.k-today');
  await expect(today).toBeVisible();
  const thisMonth = await month.innerText();

  await today.focus();
  await page.keyboard.press('PageDown');
  await expect(month).not.toHaveText(thisMonth);
  await expect(calendar.locator('.k-calendar-day:focus'), 'a day keeps the keyboard').toHaveCount(1);
  await calendar.locator('.k-calendar-back').click();
  await expect(month).toHaveText(thisMonth);
  await page.keyboard.press('Escape');
  await expect(calendar).toBeHidden();
});
