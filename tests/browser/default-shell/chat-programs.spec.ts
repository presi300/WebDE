// Installing the chat's agent programs in Settings, from a list and with
// downloads of the test's own (tests/apps/curl_stand_in.py stands in for curl
// and npm). What the server does is tests/wire/server/test_chat_programs.py's.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test as base } from '../support/test.ts';
import { PASSWORD, ROOT } from '../support/webde.ts';

/** Where the stand-ins get things from. */
class Shop {
  readonly folder = mkdtempSync(join(tmpdir(), 'webde-shop-'));
  readonly loggedIn = `${this.folder}/logged-in`;
  readonly env: Record<string, string>;
  private readonly files = `${this.folder}/files`;
  private readonly agents: Record<string, object> = {};

  constructor() {
    for (const name of ['bin', 'files', 'home']) mkdirSync(`${this.folder}/${name}`);
    for (const name of ['curl', 'npm']) symlinkSync(`${ROOT}/tests/apps/curl_stand_in.py`, `${this.folder}/bin/${name}`);
    symlinkSync('/bin/sh', `${this.folder}/bin/node`);
    this.env = { STAND_IN_FILES: this.files, HOME: `${this.folder}/home`, PATH: `${this.folder}/bin:${process.env.PATH}` };
    writeFileSync(`${this.files}/agent`, this.agent());
  }

  /** Anything it's called with but the chat's own `acp`: a login. */
  private agent = () => `#!/bin/sh
case "$1" in --version) exit;; configure) echo yes > ${this.loggedIn}; exit;; esac
exec python3 ${ROOT}/tests/apps/chat_agent.py ${this.folder}/agent --resume
`;

  /** The list has it, as an archive. "slow" in its name: it doesn't end. */
  has(id: string, version: string, archive: string) {
    writeFileSync(`${this.folder}/${id}`, this.agent());
    chmodSync(`${this.folder}/${id}`, 0o755);
    execFileSync('tar', ['-czf', `${this.files}/${archive}`, '-C', this.folder, id]);
    const sha256 = createHash('sha256').update(readFileSync(`${this.files}/${archive}`)).digest('hex');
    const made = { archive: `https://example.com/${archive}`, cmd: `./${id}`, sha256 };
    const kinds = ['x86_64', 'aarch64'].flatMap((arch) => [`linux-${arch}`, `linux-${arch}-musl`]);
    this.agents[id] = { id, version, authors: ['Somebody'], license: 'MIT', license_url: 'https://example.com/license', distribution: { binary: Object.fromEntries(kinds.map((k) => [k, made])) } };
    writeFileSync(`${this.files}/registry.json`, JSON.stringify({ agents: Object.values(this.agents) }));
  }
}

const test = base.extend<{ shop: Shop }>({
  shop: async ({}, use) => {
    const shop = new Shop();
    shop.has('goose', '1.0', 'goose.tar.gz');
    shop.has('opencode', '2.0', 'slow.tar.gz');
    await use(shop);
    rmSync(shop.folder, { recursive: true });
  },
  env: async ({ shop }, use) => use(shop.env),
});

test.describe('with a wrong password first', () => {
  test.use({ expectedErrors: [/403/] });
  test('one is installed, logged in to, updated and removed', async ({ desktop, shop, webde: server }) => {
    const { page, settings } = desktop;
    await desktop.openSettings('assistants', 'assistants.programs');
    const row = settings.window.locator('[data-setting="assistants.programs"]');
    const goose = row.locator('.set-program', { hasText: 'Goose' });
    await row.getByRole('button', { name: 'Show available programs' }).click();
    await expect(goose).toContainText('Version 1.0, by Somebody. Licence: MIT');

    await goose.getByRole('button', { name: 'Install Goose' }).click();
    await goose.getByLabel('Password').fill('wrong');
    await page.keyboard.press('Enter');
    await expect(goose.locator('.k-error')).toBeVisible();
    await goose.getByLabel('Password').fill(PASSWORD);
    await page.keyboard.press('Enter');
    await expect(goose).toContainText('Installed');
    await expect(goose.getByRole('button', { name: 'Remove Goose' })).toBeVisible();

    // It's chosen, and only needs saving.
    const chat = settings.window.getByLabel('Chat program');
    await expect(chat.locator('option:checked')).toHaveText('Goose');
    await settings.window.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => page.evaluate(() => fetch('/api/config').then((r) => r.json()).then((r) => r.effective.assistants.chat))).toBe('goose acp');

    await settings.window.getByRole('button', { name: 'Log in to Goose' }).click();
    await expect.poll(() => existsSync(shop.loggedIn), { message: 'its login runs in a terminal' }).toBe(true);
    await desktop.openSettings('assistants', 'assistants.programs');

    // Another version. (The server keeps the list for a while: one that's just started doesn't.)
    shop.has('goose', '1.1', 'goose.tar.gz');
    await page.goto('about:blank');
    await server.stopServer();
    await server.startServer();
    await page.goto(server.url);
    await desktop.picker.locator('.session-main').first().click();
    await desktop.waitConnected();
    await desktop.openSettings('assistants', 'assistants.programs');
    await expect(goose).toContainText('Version 1.0');
    await row.getByRole('button', { name: 'Check for more programs and updates' }).click();
    await goose.getByRole('button', { name: 'Update Goose' }).click();
    await goose.getByLabel('Password').fill(PASSWORD);
    await page.keyboard.press('Enter');
    await expect(goose).toContainText('Version 1.1');
    await expect(goose.getByRole('button', { name: 'Update Goose' })).toHaveCount(0);

    await goose.getByRole('button', { name: 'Remove Goose' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
    await expect(goose.getByRole('button', { name: 'Install Goose' })).toBeVisible();
    await expect(chat.locator('option:checked')).toHaveText('None');
  });
});

test('how far it is, and it can be cancelled', async ({ desktop }) => {
  const { page, settings } = desktop;
  await desktop.openSettings('assistants', 'assistants.programs');
  const row = settings.window.locator('[data-setting="assistants.programs"]');
  const opencode = row.locator('.set-program', { hasText: 'OpenCode' });
  await row.getByRole('button', { name: 'Show available programs' }).click();
  await opencode.getByRole('button', { name: 'Install OpenCode' }).click();
  await opencode.getByLabel('Password').fill(PASSWORD);
  await page.keyboard.press('Enter');
  await expect(opencode.getByRole('progressbar', { name: 'Downloading OpenCode' })).toBeVisible();
  await expect(row.getByRole('button', { name: 'Install Goose' })).toBeDisabled();
  await opencode.getByRole('button', { name: 'Cancel' }).click();
  await expect(opencode.getByRole('progressbar')).toHaveCount(0);
  await expect(opencode.getByRole('button', { name: 'Install OpenCode' })).toBeEnabled();
  await expect(opencode.locator('.k-error')).toHaveCount(0);
});

test.describe('without the list', () => {
  test.use({ expectedErrors: [/502/] });
  test('it says so', async ({ desktop, shop }) => {
    rmSync(`${shop.env.STAND_IN_FILES}/registry.json`);
    const { settings } = desktop;
    await desktop.openSettings('assistants', 'assistants.programs');
    const row = settings.window.locator('[data-setting="assistants.programs"]');
    await row.getByRole('button', { name: 'Show available programs' }).click();
    await expect(row.getByRole('alert')).toBeVisible();
    await expect(row.getByRole('button', { name: 'Show available programs' })).toBeEnabled();
  });
});
