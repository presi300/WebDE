// The camera: a laptop's (another browser's) and this device's, as an app in
// the session sees them, and the question whether it may. In a PipeWire of
// the test's own. (The session's part: tests/wire's session/test_camera.py.)

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { expect, test } from '../support/test.ts';
import { ROOT } from '../support/webde.ts';

const APPS = `${ROOT}/tests/apps`;
/** Bytes of a picture as the app writes it (1280×720, I420). */
const PICTURE = 1280 * 720 * 1.5;

test.use({
  // A camera that shows a moving disc on green, allowed without asking.
  launchOptions: async ({ launchOptions }, use) => use({
    ...launchOptions,
    args: [...(launchOptions.args ?? []), '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio'],
  }),
  // eslint-disable-next-line no-empty-pattern
  env: async ({}, use) => {
    const folder = mkdtempSync('/tmp/webde-test-pw-');
    const pipewire = spawn('python3', [`${APPS}/pipewire.py`, folder], { stdio: ['pipe', 'pipe', 'inherit'] });
    await once(pipewire.stdout, 'data');
    await use({ WEBDE_CAMERA: 'true', PIPEWIRE_REMOTE: `${folder}/pipewire-0`, PULSE_SERVER: `unix:${folder}/pulse/native` });
    pipewire.stdin.end();
    await once(pipewire, 'exit');
    rmSync(folder, { recursive: true });
  },
});

test('an app sees a laptop’s camera, then this device’s', async ({ desktop, webde }) => {
  const context = await desktop.page.context().browser()!.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1000, height: 760 } });
  const laptop = await context.newPage();
  await laptop.goto(webde.loginLink());
  await laptop.getByRole('button', { name: 'Share this device' }).click();
  await laptop.getByLabel('Name').fill('Laptop');
  await laptop.getByRole('button', { name: 'Start sharing' }).click();
  await expect(laptop.getByRole('heading')).toHaveText('This device is shared');
  const part = laptop.locator('.share-part', { hasText: 'Camera' });

  await desktop.openQuickSettings();
  await desktop.quickSettings.getByRole('button', { name: 'Sound', exact: true, expanded: false }).click();
  const offer = desktop.quickSettings.locator('.share-offer'), camera = desktop.quickSettings.getByRole('combobox', { name: 'Camera', exact: true });
  await expect(offer).toContainText('Shares its microphone, speakers and camera');
  await offer.getByRole('button', { name: 'Use' }).click();
  await expect(camera.locator('option:checked')).toHaveText('Laptop');
  await expect(part).toContainText('Off until an app uses it');
  await expect(desktop.bar).not.toContainText('Camera on');

  const seen = `${webde.folder}/seen`;
  const pictures = () => (existsSync(seen) ? Math.floor(statSync(seen).size / PICTURE) : 0);
  /** The colours in the latest picture's corner, black before any came. */
  const green = () => {
    const n = pictures();
    if (!n) return false;
    const u = readFileSync(seen)[(n - 1) * PICTURE + 1280 * 720 + 640 * 10 + 10];
    return u < 110;
  };
  await desktop.spawn(`timeout 60 gst-launch-1.0 -q pipewiresrc target-object=$(echo webde_$WAYLAND_DISPLAY | tr - _)_camera num-buffers=400 ! videoconvert ! video/x-raw,format=I420 ! filesink buffer-mode=unbuffered location=${seen}`);
  await expect(desktop.bar).toContainText('Camera on', { timeout: 15_000 });
  await expect(part).toContainText('On. An app is using it.');
  await expect.poll(green, { message: 'the app gets the laptop’s picture', timeout: 15_000 }).toBe(true);

  // Another one, while the app goes on.
  await camera.selectOption({ label: 'This device' });
  await expect(part).not.toContainText('On. An app is using it.');
  const before = pictures();
  await expect.poll(() => pictures() - before, 'this device’s pictures come').toBeGreaterThan(40);
  expect(green()).toBe(true);
  await expect(desktop.bar).toContainText('Camera on');

  await camera.selectOption({ label: 'Off' });
  await expect(desktop.bar).not.toContainText('Camera on');
  await laptop.context().close();
});

test('an app that finds no camera chosen says so, and one that asks is answered', async ({ desktop, webde }) => {
  const toast = desktop.page.locator('.toasts');
  // Apps find it a moment after the session starts.
  await desktop.openQuickSettings();
  await desktop.quickSettings.getByRole('button', { name: 'Sound', exact: true, expanded: false }).click();
  await expect(desktop.quickSettings.getByRole('combobox', { name: 'Camera', exact: true })).toBeVisible();
  await desktop.page.keyboard.press('Escape');
  await desktop.spawn('timeout 20 gst-launch-1.0 -q pipewiresrc target-object=$(echo webde_$WAYLAND_DISPLAY | tr - _)_camera ! video/x-raw,format=YUY2 ! fakesink');
  await expect(toast).toContainText('An app wants to use the camera, but no camera is selected.', { timeout: 15_000 });
  await toast.getByRole('button', { name: 'Use this device’s camera' }).click();
  await expect(desktop.bar).toContainText('Camera on');

  const answer = `${webde.folder}/answer`;
  const ask = () => desktop.spawn(`python3 ${APPS}/access.py org.test.Meeting > ${answer}`);
  await ask();
  await expect(desktop.dialog).toContainText('Let org.test.Meeting use the camera?', { timeout: 10_000 });
  await expect(desktop.dialog.getByRole('combobox', { name: 'Camera', exact: true }).locator('option:checked')).toHaveText('This device');
  await desktop.dialog.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect.poll(() => existsSync(answer) && readFileSync(answer, 'utf8').trim()).toBe('allowed');
  await ask();
  await desktop.dialog.getByRole('button', { name: 'Don’t allow' }).click();
  await expect.poll(() => readFileSync(answer, 'utf8').trim()).toBe('refused');
});

test.describe('in a session without sound', () => {
  test.use({ env: async ({ env }, use) => use({ ...env, WEBDE_AUDIO: 'false' }) });

  test('the camera can still be chosen', async ({ desktop }) => {
    await desktop.openQuickSettings();
    await desktop.quickSettings.getByRole('button', { name: 'Sound', exact: true, expanded: false }).click();
    await expect(desktop.quickSettings.getByRole('combobox', { name: 'Camera', exact: true })).toBeVisible();
    await expect(desktop.quickSettings.getByRole('combobox', { name: 'Microphone', exact: true })).toHaveCount(0);
  });
});
