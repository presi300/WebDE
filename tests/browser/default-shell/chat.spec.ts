// The chat with an agent program on the server: chosen in Settings, its
// window and its widget. A stand-in answers (tests/apps/chat_agent.py); what
// the server does with one is tests/wire/server/test_chat.py's.

import type { Page } from '@playwright/test';
import { expect, test } from '../support/test.ts';
import { ROOT } from '../support/webde.ts';

const agent = (folder: string) => `python3 ${ROOT}/tests/apps/chat_agent.py ${folder}/agent --resume`;

/** Turn it on through the API, and wait until the page knows. */
async function turnOn(page: Page, folder: string) {
  await page.evaluate((chat) => fetch('/api/config', {
    method: 'PATCH', headers: { 'X-WebDE': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ assistants: { enabled: true, wait_secs: 0, chat } }),
  }), agent(folder));
  await page.evaluate(() => webde.manager.refresh());
}

const openChat = async (desktop: any) => {
  await desktop.openLauncher();
  await desktop.page.locator('.app-menu').getByRole('button', { name: 'Assistant' }).click();
  return desktop.page.locator('.window.web', { has: desktop.page.locator('.chat') });
};

test('it’s there once a program is chosen', async ({ desktop, webde: server }) => {
  const { page, settings } = desktop;
  await desktop.openLauncher();
  await expect(page.locator('.app-menu').getByRole('button', { name: 'System monitor' })).toBeVisible();
  await expect(page.locator('.app-menu').getByRole('button', { name: 'Assistant' })).toHaveCount(0);
  await page.keyboard.press('Escape');

  await desktop.openSettings('assistants', 'assistants.chat');
  await settings.window.getByRole('switch', { name: 'Let assistants use WebDE' }).click();
  await settings.window.getByLabel('Chat program').selectOption('Another command…');
  await settings.window.getByLabel('Command that starts the program').fill(agent(server.folder));
  await page.keyboard.press('Enter');
  await settings.window.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => page.evaluate(() => webde.manager.active && fetch('/api/sessions').then((r) => r.json()).then((r) => r.chat))).toBe(true);
  await settings.close();
  const chat = await openChat(desktop);
  await expect(chat).toContainText('How can the assistant help?');
});

test('a conversation, with a question', async ({ desktop, webde: server }) => {
  const { page } = desktop;
  await turnOn(page, server.folder);
  const chat = await openChat(desktop);
  const field = chat.getByLabel('Message');
  await expect(field).toBeFocused();
  await field.fill('say December comes to **8|98**.');
  await page.keyboard.press('Enter');
  const log = chat.getByRole('log');
  await expect(log.locator('.k-prose strong')).toHaveText('898');
  await expect(field).toHaveValue('');
  await expect(chat.locator('.chat-foot').getByRole('status')).toHaveText('Ready');

  await field.fill('run');
  await chat.getByRole('button', { name: 'Send' }).click();
  const question = log.getByRole('group', { name: 'Let the assistant run this command?' });
  await expect(question.locator('pre')).toHaveText('rm -r old');
  await expect(chat.locator('.chat-foot').getByRole('status')).toHaveText('Waiting for your answer');
  await question.getByRole('button', { name: 'Don’t allow' }).click();
  await expect(log).toContainText('Not allowed: rm -r old');
  await expect(log).toContainText('Tidy up (failed)');

  await field.fill('run');
  await chat.getByRole('button', { name: 'Send' }).click();
  await expect(question).toBeVisible();
  await question.getByRole('button', { name: 'Allow once' }).click();
  await expect(chat.locator('.chat-foot').getByRole('status')).toHaveText('Ready');

  // With its window closed, the page says when it's done.
  await field.fill('wait');
  await page.keyboard.press('Enter');
  await expect(log).toContainText('working');
  await chat.getByRole('button', { name: 'Close' }).click();
  await expect(chat).toHaveCount(0);
  await page.evaluate(() => { const c = webde.chat.conversations[0]; webde.chat.stop(c.id); });
  const said = page.locator('.k-toast', { hasText: 'The assistant is done' });
  await said.getByRole('button', { name: 'Open' }).click();
  await expect(log).toContainText('You stopped the assistant.');
  await expect(said, 'it’s seen now').toHaveCount(0);

  await chat.getByRole('button', { name: 'Delete conversation' }).click();
  await desktop.dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(chat).toContainText('How can the assistant help?');
  await expect(chat.locator('.k-nav-item')).toHaveCount(0);
});

test('the widget asks, and shows the answer', async ({ desktop, webde: server }) => {
  const { page } = desktop;
  await turnOn(page, server.folder);
  await page.evaluate(() => webde.shell.update((c: any) => {
    c.desktop.widgets = [{ id: 'a', type: 'assistant', size: 'M', x: 24, y: 24 }, { id: 'b', type: 'assistant', size: 'L', x: 400, y: 24 }];
    return c;
  }));
  const small = page.locator('[data-widget="a"]'), large = page.locator('[data-widget="b"]');
  await small.getByLabel('Message to the assistant').fill('say It is **done**.');
  await small.getByRole('button', { name: 'Send' }).click();
  await expect(large.locator('.k-prose strong')).toHaveText('done');
  // (The answer is there a moment before it's done: until then, nothing more can be sent.)
  await expect(large.getByRole('status')).toHaveText('Ready');
  await large.getByLabel('Message to the assistant').fill('run');
  await page.keyboard.press('Enter');
  await large.getByRole('button', { name: 'Allow once' }).click();
  await expect(large).toContainText('o-allow_once');
  await expect(small.getByRole('status')).toHaveText('Ready');
  expect(await page.evaluate(() => webde.chat.conversations.length), 'the large one goes on with it').toBe(1);
  await large.getByRole('button', { name: 'Open' }).click();
  await expect(page.locator('.chat-log')).toContainText('It is done.');
});

test('it’s asked from the app menu’s search', async ({ desktop, webde: server }) => {
  const { page } = desktop;
  await turnOn(page, server.folder);
  await desktop.openLauncher();
  const menu = page.locator('.app-menu'), search = menu.getByRole('searchbox');
  // A command first, where it looks like one.
  await search.fill('zzz --now');
  await expect(menu.locator('.app-item')).toHaveText([/^Run “zzz --now”/, /^Ask “zzz --now”/]);
  await search.fill('say it was zzz easy');
  await expect(menu.locator('.app-item.selected')).toHaveText(/^Ask “say it was zzz easy”/);
  await page.keyboard.press('Enter');
  await expect(menu).toHaveCount(0);
  await expect(page.locator('.chat .k-prose')).toHaveText('it was zzz easy');
});
