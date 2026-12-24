// Sharing a device's microphone and speakers: the page that shares (a
// "laptop", another browser with a login of its own), and the desktop's
// sound controls that use it. (How the sound gets there: tests/wire's
// session/test_sound.py.)

import { existsSync, readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, test } from '../support/test.ts';
import type { WebDE } from '../support/webde.ts';

// A microphone that beeps, allowed without asking. Nothing is heard on the
// computer the test runs on.
test.use({
  launchOptions: async ({ launchOptions }, use) => use({
    ...launchOptions,
    args: [...(launchOptions.args ?? []), '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio'],
  }),
});

/** Another browser, on the page that shares it. */
async function openLaptop(desktop: Page, webde: WebDE): Promise<Page> {
  const context = await desktop.context().browser()!.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1000, height: 700 } });
  const page = await context.newPage();
  await page.goto(webde.loginLink());
  await page.getByRole('button', { name: 'Share this device' }).click();
  await expect(page.getByRole('heading')).toHaveText('Share this device');
  return page;
}

test('a laptop’s microphone and speakers, used on the desktop', async ({ desktop, webde }) => {
  const laptop = await openLaptop(desktop.page, webde);
  // What goes over its connection to the session, by kind.
  const sound = { sent: 0, compressed: 0, largest: 0, received: 0 };
  laptop.on('websocket', (ws) => {
    if (!ws.url().includes('/s/')) return;
    ws.on('framesent', (f) => {
      if (typeof f.payload === 'string' || ![2, 7].includes(f.payload[0])) return;
      sound.sent++;
      if (f.payload[0] === 7) { sound.compressed++; sound.largest = Math.max(sound.largest, f.payload.length); }
    });
    ws.on('framereceived', (f) => { if (typeof f.payload !== 'string' && [4, 8].includes(f.payload[0])) sound.received++; });
  });
  await laptop.getByLabel('Name').fill('Laptop');
  await laptop.getByRole('button', { name: 'Start sharing' }).click();
  await expect(laptop.getByRole('heading')).toHaveText('This device is shared');
  expect(sound.sent, 'nothing is sent before it’s used').toBe(0);

  await desktop.openQuickSettings();
  await desktop.quickSettings.getByRole('button', { name: 'Sound', exact: true, expanded: false }).click();
  const offer = desktop.quickSettings.locator('.share-offer');
  await expect(offer).toContainText('Shares its microphone, speakers and camera');
  await offer.getByRole('button', { name: 'Use' }).click();
  const speakers = desktop.quickSettings.getByRole('combobox', { name: 'Speakers', exact: true }), mic = desktop.quickSettings.getByRole('combobox', { name: 'Microphone', exact: true });
  await expect(speakers.locator('option:checked')).toHaveText('Laptop');
  await expect(mic.locator('option:checked')).toHaveText('Laptop');
  await expect(desktop.bar).toContainText('Microphone on');
  await expect(laptop.getByRole('heading')).toHaveText(/^In use by /);
  await expect.poll(() => sound.compressed, 'the microphone is sent as Opus').toBeGreaterThan(20);
  expect(sound.largest, 'uncompressed, as much sound is 1920 bytes').toBeLessThan(600);
  const recording = `${webde.folder}/recording`;
  await desktop.spawn(`timeout 4 parec --raw --format=s16le --rate=48000 --channels=1 --property=node.dont-reconnect=true > ${recording}`);
  await expect.poll(() => existsSync(recording) && readFileSync(recording).some((b) => b !== 0), { message: 'an app hears its beeps', timeout: 10_000 }).toBe(true);
  await desktop.spawn('head -c 1500000 /dev/urandom | timeout 9 pacat --rate=48000 --channels=2 --format=s16le --property=node.dont-reconnect=true');
  await expect.poll(() => sound.received, 'the session’s sound comes').toBeGreaterThan(20);

  // Each on its own.
  await speakers.selectOption({ label: 'This device' });
  await expect(offer).toContainText('This session uses its microphone');
  await expect(desktop.quickSettings.getByText('Others may hear an echo')).toBeVisible();
  await expect(laptop.locator('.share-part', { hasText: 'Speakers' })).toContainText('Ready');

  // Its network goes, and comes back.
  await laptop.context().setOffline(true);
  await laptop.evaluate(() => (window as any).webde.sharing.lost());
  await laptop.evaluate(() => (window as any).webde.sharing.session.close());
  const toast = desktop.page.locator('.toasts');
  await expect(toast).toContainText('The connection to Laptop was lost. The microphone is off.');
  await expect(toast.getByRole('button', { name: 'Use this device’s microphone' })).toBeVisible();
  await laptop.context().setOffline(false);
  await expect(toast).toContainText('Laptop is connected again.', { timeout: 15_000 });
  await expect(mic.locator('option:checked')).toHaveText('Laptop');

  await laptop.getByRole('button', { name: 'Stop sharing' }).click();
  await expect(laptop.getByRole('heading')).toHaveText('Share this device');
  await expect(toast).toContainText('Laptop stopped sharing.');
  await expect(desktop.bar).not.toContainText('Microphone on');
  await laptop.context().close();
});

test('a device can be stopped from the desktop, and its own microphone used', async ({ desktop, webde }) => {
  const laptop = await openLaptop(desktop.page, webde);
  await laptop.getByRole('button', { name: 'Start sharing' }).click();
  await desktop.openQuickSettings();
  await desktop.quickSettings.getByRole('button', { name: 'Sound', exact: true, expanded: false }).click();
  const offer = desktop.quickSettings.locator('.share-offer'), mic = desktop.quickSettings.getByRole('combobox', { name: 'Microphone', exact: true });
  await offer.getByRole('button', { name: 'Use' }).click();
  await expect(laptop.getByRole('heading')).toHaveText(/^In use by /);
  await offer.getByRole('button', { name: 'Stop using' }).click();
  await expect(laptop.getByRole('heading')).toHaveText('This device is shared');
  await expect(mic.locator('option:checked')).toHaveText('Off');
  await mic.selectOption({ label: 'This device' });
  await expect(desktop.bar).toContainText('Microphone on');
  await mic.selectOption({ label: 'Off' });
  await expect(desktop.bar).not.toContainText('Microphone on');
  // Asked for by the user: no warning about it.
  await expect(desktop.page.locator('.toasts')).not.toContainText('stopped sharing');
  await laptop.context().close();
});
