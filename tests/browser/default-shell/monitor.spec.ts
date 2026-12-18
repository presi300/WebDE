// The system monitor.

import { readdirSync, readFileSync } from 'node:fs';
import { expect, test } from '../support/test.ts';

const isRunning = (command: string) => readdirSync('/proc').filter((name) => /^\d+$/.test(name)).some((pid) => {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').join(' ').trim() === command;
  } catch {
    return false;
  }
});

test.beforeEach(async ({ desktop }) => {
  await desktop.openLauncher();
  await desktop.page.keyboard.type('monitor');
  await desktop.launcher.locator('.app-item', { hasText: 'System monitor' }).click();
  await expect(desktop.page.locator('.mon-processes tbody tr[data-key]').first()).toBeVisible({ timeout: 20_000 });
});

test('finds a process by its command line and ends it, or its whole app', async ({ desktop }) => {
  // An app of two processes; numbers no other test or program uses.
  const [one, two] = [1, 2].map((n) => `sleep ${process.pid}${n}`);
  await desktop.spawn(`sh -c '${one} & ${two}; true'`);
  const { page } = desktop;
  const search = page.locator('.mon-search input'), rows = page.locator('.mon-processes');

  await search.fill(one);
  const row = rows.locator(`tr[data-key^="p:"][title="${one}"]`);
  await row.click();
  await expect(row).toHaveClass(/k-on/);
  await page.keyboard.press('Delete');
  await expect.poll(() => isRunning(one)).toBe(false);
  expect(isRunning(two), 'the app’s other process').toBe(true);

  await search.fill(two);
  await desktop.openMenu(rows.locator('tr[data-key^="a:"]').last());
  await desktop.chooseFromMenu('End task');
  await expect.poll(() => isRunning(two)).toBe(false);
});

test('groups of processes fold', async ({ desktop }) => {
  const group = desktop.page.locator('.mon-processes .k-table-group-toggle', { hasText: /^WebDE/ });
  await expect(group).toHaveAttribute('aria-expanded', 'true');
  await group.click();
  await expect(group).toHaveAttribute('aria-expanded', 'false');
});

test('shows a resource in detail, and the sessions', async ({ desktop: { page } }) => {
  const section = (name: string) => page.locator('.mon-nav .k-nav-item', { hasText: name });
  await section('Performance').click();
  await page.locator('.mon-resource', { hasText: /^Memory/ }).click();
  await expect(page.locator('.mon-detail h2')).toHaveText('Memory');

  await section('Sessions').click();
  await expect(page.locator('.mon-sessions tbody tr .k-badge').first()).toBeVisible();
  await expect(page.locator('.mon-session .mon-detail-head'), 'it’s open here already').not.toContainText('Open in this tab');
  await expect(page.locator('.mon-sessions tbody tr').filter({ has: page.locator('.k-badge') })).toContainText('Open in this browser');
  await expect(page.locator('.mon-viewers li').first()).toHaveText(/^.+, on the server, since .+\.$/);
});
