// AI assistants (MCP): added in Settings, watched and held up from the bar,
// and asking before they use the user's own session. The test asks what an
// assistant would, over /mcp.

import type { Page } from '@playwright/test';
import { expect, test } from '../support/test.ts';
import { PASSWORD, ROOT } from '../support/webde.ts';

/** What an assistant has WebDE do: the answer's words, and whether it failed.
 * (Over plain HTTP, as one on the server does.) */
async function call(at: { url: string; key: string }, tool: string, args: object = {}): Promise<{ text: string; failed: boolean }> {
  const reply = await fetch(at.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${at.key}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }),
  });
  const { result } = await reply.json() as { result: { content: { text?: string }[]; isError: boolean } };
  return { text: result.content.map((c) => c.text ?? '').join('\n'), failed: result.isError };
}

/** Add one through the API: how to reach it as that assistant. */
const add = (page: Page, userSessions: boolean) => page.evaluate(async ({ password, userSessions }) => {
  const send = async (method: string, path: string, body: object) =>
    (await fetch(`/api/${path}`, { method, headers: { 'X-WebDE': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  await send('PATCH', 'config', { assistants: { enabled: true, wait_secs: 0 } });
  const made = await send('POST', 'assistants', { name: 'Helper', password });
  if (userSessions) await send('POST', `assistants/${made.id}`, { user_sessions: true });
  return { url: made.addresses.here as string, key: made.key as string };
}, { password: PASSWORD, userSessions });

const PROBE = `env GDK_BACKEND=wayland python3 ${ROOT}/tests/apps/probe.py`;

test('the apps they should use are chosen in Settings', async ({ desktop }) => {
  const { page, settings } = desktop;
  // (The server looks for new apps every 30 s only: the page is told of these.)
  const app = (id: string, name: string, categories: string[]) => ({ id, name, exec: 'true', icon: '', comment: '', generic_name: '', keywords: [], categories, terminal: false });
  await page.route('**/api/apps', (route) => route.fulfill({ json: { apps: [app('test-tunes', 'Test Tunes', ['AudioVideo', 'Audio', 'Player']), app('test-plain', 'Test Plain', [])] } }));
  await desktop.reload();
  await desktop.openSettings('assistants', 'assistants.apps');
  const music = settings.window.getByLabel('Music player');
  await expect(music.locator('option', { hasText: 'Test Tunes' })).toHaveCount(1);
  await expect(music.locator('option', { hasText: 'Test Plain' })).toHaveCount(0);
  await music.selectOption('Test Tunes');
  // One that doesn't say what it's for.
  const editor = settings.window.getByLabel('Text editor');
  await editor.selectOption('Another app…');
  await editor.selectOption('Test Plain');
  if (process.env.KINDS_SHOT) await page.screenshot({ path: process.env.KINDS_SHOT });
  await settings.window.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => page.evaluate(() => fetch('/api/config').then((r) => r.json()).then((r) => r.effective.assistants.apps)))
    .toMatchObject({ music: 'test-tunes', editor: 'test-plain', browser: '' });
});

test('one is added in Settings, and removed', async ({ desktop }) => {
  const { page, settings } = desktop;
  await desktop.openSettings('assistants', 'assistants');
  const row = settings.window.locator('[data-setting="assistants"]');
  await expect(row).toContainText('Assistants have the same access as you');
  await expect(row).toContainText('To add an assistant, turn on Let assistants use WebDE.');
  await settings.window.getByRole('switch', { name: 'Let assistants use WebDE' }).click();
  await expect(row).toContainText('Save your changes to add an assistant.');
  await settings.window.getByRole('button', { name: 'Save', exact: true }).click();

  await row.getByLabel('Assistant’s name').fill('Codex');
  await row.getByRole('button', { name: 'Add an assistant' }).click();
  await expect(row).toContainText('until it hasn’t been used for 90 days');
  await row.getByLabel('Password').fill(PASSWORD);
  await page.keyboard.press('Enter');
  const command = row.locator('pre');
  await expect(command).toContainText(/^claude mcp add --transport http webde http:\/\/127\.0\.0\.1:\d+\/mcp --header "Authorization: Bearer webde_[0-9a-f]{64}"$/);
  await row.getByRole('tab', { name: 'Another assistant' }).click();
  const server = JSON.parse(await command.innerText()).mcpServers.webde;
  const at = { url: server.url as string, key: (server.headers.Authorization as string).replace('Bearer ', '') };
  await row.getByRole('button', { name: 'Done' }).click();
  await expect(command).toHaveCount(0);

  const codex = row.locator('.set-assistant');
  await expect(codex).toContainText('Never used');
  expect((await call(at, 'list_sessions')).failed).toBe(false);
  await expect(codex).toContainText('Working', { timeout: 10_000 });
  await codex.getByLabel('Sessions Codex can use').selectOption('mine');
  await expect.poll(async () => (await call(at, 'list_sessions')).text).not.toContain('None');

  await codex.getByRole('button', { name: 'Remove' }).click();
  await desktop.dialog.getByRole('button', { name: 'Remove' }).click();
  await expect(codex).toHaveCount(0);
});

test('its own session shows what it does, and it can be held up there', async ({ desktop, webde: server }) => {
  const { page } = desktop;
  const at = await add(page, false);
  const opened = await call(at, 'launch_app', { command: `${PROBE} ${server.folder}/probe` });
  const id = Number(/window (\d+)/.exec(opened.text)![1]);
  await expect(desktop.bar.locator('.assistant-btn'), 'not in the user’s session').toHaveCount(0);

  // Its session is among the others, to be opened and watched.
  await desktop.bar.locator('.sessions-btn').click();
  const row = page.locator('.session-row', { hasText: 'Helper works in this session' });
  await row.locator('.session-main').click();
  const button = desktop.bar.getByRole('button', { name: 'Helper is working' });
  await expect(button).toBeVisible();

  // The mark is where it clicked.
  await call(at, 'click', { window: id, x: 100, y: 80, picture: false });
  const mark = page.locator('.assistant-mark');
  await expect(mark).toHaveText('Helper');
  const spot = await page.evaluate((id) => {
    const canvas = webde.manager.active!.wins.get(id)!, r = canvas.surface!.canvas.getBoundingClientRect(), p = webde.manager.active!.assistant!.at!;
    return { x: r.left + p.x, y: r.top + p.y };
  }, id);
  const shown = (await mark.boundingBox())!;
  expect(Math.abs(shown.x - spot.x) + Math.abs(shown.y - spot.y)).toBeLessThan(2);

  await button.click();
  const panel = page.locator('.assistant-menu');
  await expect(panel).toContainText('You and the assistant share one pointer and keyboard.');
  await expect(panel.locator('.assistant-log')).toContainText('Clicked');
  await panel.getByRole('button', { name: 'Pause' }).click();
  await expect(panel).toContainText('Helper is paused');
  expect((await call(at, 'click', { window: id, x: 100, y: 80 })).failed).toBe(true);
  await panel.getByRole('button', { name: 'Resume' }).click();
  await expect(panel).toContainText('Helper is working');
  expect((await call(at, 'click', { window: id, x: 100, y: 80 })).failed).toBe(false);
  await panel.getByRole('button', { name: 'Stop' }).click();
  await expect(panel).toContainText('Helper is stopped');
  await expect(mark).toHaveCount(0);
  expect((await call(at, 'look', { window: id })).failed).toBe(true);
});

test('it asks before it uses the user’s session', async ({ desktop }) => {
  const { page } = desktop;
  const at = await add(page, true);
  const session = await page.evaluate(() => webde.manager.active!.id);

  const first = call(at, 'list_windows', { session });
  await expect(desktop.dialog).toContainText('Let Helper use this session?');
  await desktop.dialog.getByRole('button', { name: 'Don’t allow' }).click();
  expect((await first).failed).toBe(true);
  await expect(desktop.dialog).toHaveCount(0);
  await expect(desktop.bar.locator('.assistant-btn')).toHaveCount(0);

  // (It isn't asked again at once: another assistant is.)
  const other = await add(page, true);
  const second = call(other, 'list_windows', { session });
  await desktop.dialog.getByRole('button', { name: 'Allow', exact: true }).click();
  expect((await second).failed).toBe(false);
  await expect(desktop.bar.getByRole('button', { name: 'Helper is working' })).toBeVisible();
});
