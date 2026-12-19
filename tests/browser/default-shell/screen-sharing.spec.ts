// An app shares this device's screen: the question, what the app gets, and
// stopping it. In a PipeWire of the test's own. (The session's part:
// tests/wire's session/test_screens.py.)

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, existsSync, mkdtempSync, openSync, readSync, rmSync, statSync } from 'node:fs';
import type { Desktop } from '../support/desktop.ts';
import { expect, test } from '../support/test.ts';
import { ROOT, type WebDE } from '../support/webde.ts';

const APPS = `${ROOT}/tests/apps`;

test.use({
  // The browser's own question is answered with the tab of this title.
  launchOptions: async ({ launchOptions }, use) => use({
    ...launchOptions, args: [...(launchOptions.args ?? []), '--auto-select-tab-capture-source-by-title=Shared page'],
  }),
  // eslint-disable-next-line no-empty-pattern
  env: async ({}, use) => {
    const folder = mkdtempSync('/tmp/webde-test-pw-');
    const pipewire = spawn('python3', [`${APPS}/pipewire.py`, folder], { stdio: ['pipe', 'pipe', 'inherit'] });
    await once(pipewire.stdout, 'data');
    await use({ PIPEWIRE_REMOTE: `${folder}/pipewire-0`, PULSE_SERVER: `unix:${folder}/pulse/native` });
    pipewire.stdin.end();
    await once(pipewire, 'exit');
    rmSync(folder, { recursive: true });
  },
});

/** tests/apps/screencast.py in the session, and what it got. */
async function meeting(desktop: Desktop, webde: WebDE, name: string) {
  const file = `${webde.folder}/${name}`;
  await desktop.spawn(`timeout 90 python3 ${APPS}/screencast.py org.test.Meeting ${file}`);
  await expect(desktop.dialog).toContainText('org.test.Meeting wants to share your screen', { timeout: 10_000 });
  const said = () => (webde.read(`${name}.log`) ?? '').trim().split('\n');
  return {
    said,
    /** The colour in the middle of the last picture: red, green, blue. */
    colour(): number[] {
      const [, , w, h] = said()[0].split(' ').map(Number);
      const size = w * h * 4, whole = existsSync(file) && size ? Math.floor(statSync(file).size / size) : 0;
      if (!whole) return [];
      const f = openSync(file, 'r'), pixel = Buffer.alloc(3);
      readSync(f, pixel, 0, 3, (whole - 1) * size + (Math.floor(h / 2) * w + Math.floor(w / 2)) * 4);
      closeSync(f);
      return [pixel[2], pixel[1], pixel[0]];
    },
  };
}

const near = (colour: number[], to: number[]) => colour.length === 3 && colour.every((v, i) => Math.abs(v - to[i]) < 14);

test('an app gets what the user chose, until they stop it', async ({ desktop, webde }) => {
  // A tab that stands still: one colour, and another when told.
  const shared = await desktop.page.context().newPage();
  await shared.setContent('<title>Shared page</title><body style="background: rgb(200, 60, 30)">');
  await desktop.page.bringToFront();

  const app = await meeting(desktop, webde, 'screen');
  await desktop.dialog.getByRole('button', { name: 'Choose what to share' }).click();
  const stop = desktop.bar.getByRole('button', { name: 'Stop sharing your screen' });
  await expect(stop).toBeVisible();
  await expect(stop).toHaveText('Sharing your screen: stop');
  await expect.poll(() => near(app.colour(), [200, 60, 30]), { message: 'the app gets the tab’s picture', timeout: 15_000 }).toBe(true);
  expect(app.said()[0]).toMatch(/^shared \d+ \d+ \d+ 2$/);
  await shared.evaluate(() => { document.body.style.background = 'rgb(20, 90, 220)'; });
  await expect.poll(() => near(app.colour(), [20, 90, 220]), { message: 'and its changes', timeout: 10_000 }).toBe(true);

  await stop.click();
  await expect.poll(() => app.said().at(-1)).toBe('closed');
  await expect(stop).toBeHidden();
  await shared.close();
});

test('the user can refuse, and a reload ends what was shared', async ({ desktop, webde }) => {
  const refused = await meeting(desktop, webde, 'refused');
  await desktop.dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect.poll(() => refused.said()).toEqual(['refused']);
  await expect(desktop.dialog).toBeHidden();

  const shared = await desktop.page.context().newPage();
  await shared.setContent('<title>Shared page</title>');
  await desktop.page.bringToFront();
  const app = await meeting(desktop, webde, 'screen');
  await desktop.dialog.getByRole('button', { name: 'Choose what to share' }).click();
  const stop = desktop.bar.getByRole('button', { name: 'Stop sharing your screen' });
  await expect(stop).toBeVisible();
  await desktop.page.reload();
  await expect.poll(() => app.said().at(-1), { timeout: 15_000 }).toBe('closed');
  await expect(stop).toBeHidden();
  await shared.close();
});

test('sharing WebDE’s own tab: full screen is left to the browser’s key', async ({ desktop, webde }) => {
  await desktop.openTerminal();
  await meeting(desktop, webde, 'screen');
  // Whether the page keeps F11 from the browser (then an app gets it).
  const keepsF11 = () => desktop.page.evaluate(() => {
    const press = new KeyboardEvent('keydown', { code: 'F11', key: 'F11', bubbles: true, cancelable: true });
    (document.activeElement ?? document.body).dispatchEvent(press);
    document.activeElement?.dispatchEvent(new KeyboardEvent('keyup', { code: 'F11', key: 'F11', bubbles: true }));
    return press.defaultPrevented;
  });
  const askFull = async () => {
    await desktop.bar.locator('.quick-btn').click();
    await desktop.quickSettings.getByRole('button', { name: 'Full screen' }).click();
  };
  const isFull = () => desktop.page.evaluate(() => !!document.fullscreenElement);
  await desktop.page.evaluate(() => { document.title = 'Shared page'; });
  await desktop.dialog.getByRole('button', { name: 'Choose what to share' }).click();
  const stop = desktop.bar.getByRole('button', { name: 'Stop sharing your screen' });
  await expect(stop).toBeVisible();
  // (The dialog is gone, and the terminal has the keyboard again.)
  await expect.poll(keepsF11, { message: 'F11 is the app’s' }).toBe(true);

  await askFull();
  await expect(desktop.page.getByText('press F11 to enter it')).toBeVisible();
  expect(await isFull(), 'not “full screen” inside the tab').toBe(false);
  expect(await keepsF11(), 'the next F11 is the browser’s').toBe(false);

  // Not shared any more: the page’s own full screen again.
  await stop.click();
  await expect(stop).toBeHidden();
  await askFull();
  await expect.poll(isFull).toBe(true);
});
