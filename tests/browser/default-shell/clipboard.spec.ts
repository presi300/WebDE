// Copying and pasting between the browser's machine and apps: the real keys
// and the browser's real clipboard, but for files, which a page can't put there.

import type { Page } from '@playwright/test';
import { expect, test } from '../support/test.ts';
import type { Desktop } from '../support/desktop.ts';

test.beforeEach(({ page }) => page.context().grantPermissions(['clipboard-read', 'clipboard-write']));

/** What the session's clipboard has of a type. */
async function pasted(desktop: Desktop, type: string) {
  const file = `${desktop.webde.folder}/pasted-${Math.random().toString(36).slice(2)}`;
  await desktop.spawn(`wl-paste -n -t '${type}' | cat > ${file}.new; mv ${file}.new ${file}`);
  return desktop.waitFile(file);
}

/** Put something on the browser's clipboard. */
function copy(page: Page, items: Record<string, string>) {
  return page.evaluate((items) => navigator.clipboard.write([new ClipboardItem(
    Object.fromEntries(Object.entries(items).map(([type, text]) => [type, new Blob([text], { type })])))]), items);
}

/** The next paste is of these files: `Name` → what's in them. */
function copyFiles(page: Page, files: Record<string, string>) {
  return page.evaluate((files) => {
    const data = new DataTransfer();
    for (const [name, text] of Object.entries(files)) data.items.add(new File([text], name));
    window.addEventListener('paste', (e) => Object.defineProperty(e, 'clipboardData', { value: data }), { capture: true, once: true });
  }, files);
}

test('formatted text keeps its formatting, both ways', async ({ desktop }) => {
  const { page } = desktop;
  await (await desktop.openTerminal()).waitDrawn();
  await copy(page, { 'text/plain': 'a word', 'text/html': 'a <b>word</b>' });
  await page.keyboard.press('Control+v');
  await expect.poll(() => pasted(desktop, 'text/html')).toContain('<b>word</b>');
  expect(await pasted(desktop, 'text/plain')).toBe('a word');

  // (wl-copy offers what it's given as plain text too.)
  await desktop.spawn("wl-copy -t text/html 'an <i>app</i>'");
  await expect(page.locator('.toasts')).toContainText('Copied');
  const html = await page.evaluate(async () => (await (await navigator.clipboard.read())[0].getType('text/html')).text());
  expect(html).toContain('<i>app</i>');
});

test('files are pasted once they’re on the server', async ({ desktop }) => {
  const { page, webde } = desktop;
  const typed = `${webde.folder}/typed`;
  const terminal = await desktop.newWindow(() => desktop.spawn(`foot sh -c 'cat > ${typed}'`));
  await terminal.waitDrawn();
  await copyFiles(page, { 'my notes.txt': 'some notes', 'b.txt': 'b'.repeat(3 << 20) });
  await page.keyboard.press('Control+Shift+v');
  // The terminal pastes files as their paths, when the keys reach it.
  await expect.poll(async () => { await page.keyboard.press('Enter'); return desktop.waitFile(typed); }).toContain('b.txt');
  expect(await desktop.waitFile(typed)).toContain(`${webde.folder}/dropped/my notes.txt`);
  expect(await desktop.waitFile(`${webde.folder}/dropped/my notes.txt`)).toBe('some notes');
  expect(await desktop.waitFile(`${webde.folder}/dropped/b.txt`)).toHaveLength(3 << 20);
  // No key is left held.
  await page.keyboard.type('x');
  await page.keyboard.press('Enter');
  await expect.poll(() => desktop.waitFile(typed)).toContain('\nx\n');
});

test('the button sends formatted text too', async ({ desktop }) => {
  const { page } = desktop;
  await desktop.openTerminal();
  await copy(page, { 'text/plain': 'by hand', 'text/html': '<u>by hand</u>' });
  await page.evaluate(() => webde.manager.active!.syncClipboardFromBrowser(true));
  await expect.poll(() => pasted(desktop, 'text/html')).toContain('<u>by hand</u>');
});

test('a paste key let go of with the page is let go of in the app', async ({ desktop }) => {
  const { page } = desktop;
  await (await desktop.openTerminal()).waitDrawn();
  // The keys go down and the page loses focus before the browser has said what’s pasted.
  const keys = await page.evaluate(async () => {
    const session = webde.manager.active as any, sent: string[] = [], { send } = session;
    session.send = (m: any) => { if (m.t === 'key') sent.push(`${m.code} ${m.pressed ? 'down' : 'up'}`); return send.call(session, m); };
    const press = (code: string) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { code, ctrlKey: true, bubbles: true, cancelable: true }));
    press('ControlLeft');
    press('KeyV');
    window.dispatchEvent(new Event('blur'));
    await new Promise((done) => setTimeout(done, 1000));
    return sent;
  });
  expect(keys, 'Ctrl after V').toEqual(['29 down', '47 down', '47 up', '29 up']);
});
