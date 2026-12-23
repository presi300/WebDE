// Text from the browser's input method in an app that takes it (GTK's text
// field, over text-input-v3): composed, and in place of words that are there.

import type { CDPSession } from '@playwright/test';
import type { AppWindow, Desktop, TestApp } from '../support/desktop.ts';
import { expect, test } from '../support/test.ts';

let app: TestApp, field: AppWindow, ime: CDPSession;

/** What the browser's input method sees: the text around the caret. */
const seen = (desktop: Desktop) => desktop.page.evaluate(() => {
  const k = document.getElementById('keysink') as HTMLTextAreaElement;
  return `${k.value.slice(0, k.selectionStart)}|${k.value.slice(k.selectionEnd)}`;
});
const texts = () => app.log().filter((line) => line.startsWith('text ')).map((line) => line.slice(5));

async function open(desktop: Desktop, text: string) {
  app = await desktop.startProbe('probe');
  app.do(`entry ${text}`);
  field = await desktop.window('entry');
  await field.focus();
  ime = await desktop.page.context().newCDPSession(desktop.page);
  await expect.poll(() => seen(desktop), 'the page has the text of the field').toBe(`${text}|`);
}

test('composing a word', async ({ desktop }) => {
  await open(desktop, 'é ');
  await ime.send('Input.imeSetComposition', { text: 'に', selectionStart: 1, selectionEnd: 1 });
  await ime.send('Input.imeSetComposition', { text: 'にほ', selectionStart: 2, selectionEnd: 2 });
  await ime.send('Input.insertText', { text: '日本' });
  await expect.poll(() => texts().at(-1)).toBe('é 日本|');
  await expect.poll(() => seen(desktop)).toBe('é 日本|');
  expect(texts(), 'nothing else on the way').toEqual(['é 日本|']);
});

test('a word that’s there is composed anew, or corrected', async ({ desktop }) => {
  const { page } = desktop;
  await open(desktop, 'ünd teh cat');
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft');
  await expect.poll(() => seen(desktop), 'it follows the caret').toBe('ünd teh| cat');

  // As a phone keyboard does it: the word becomes what's composed.
  await ime.send('Input.imeSetComposition', { text: 'the', selectionStart: 3, selectionEnd: 3, replacementStart: 4, replacementEnd: 7 });
  await ime.send('Input.insertText', { text: 'the' });
  await expect.poll(() => texts().at(-1)).toBe('ünd the| cat');
  await expect.poll(() => seen(desktop)).toBe('ünd the| cat');

  // As spelling correction does it: the word is replaced.
  await page.evaluate(() => {
    const k = document.getElementById('keysink') as HTMLTextAreaElement;
    k.setRangeText('those', 4, 7, 'end');
    k.dispatchEvent(new InputEvent('input', { inputType: 'insertReplacementText', data: 'those' }));
  });
  await expect.poll(() => texts().at(-1)).toBe('ünd those| cat');
  await expect.poll(() => seen(desktop)).toBe('ünd those| cat');
});

test('typing and Backspace, also with keys', async ({ desktop }) => {
  const { page } = desktop;
  await open(desktop, 'ab');
  await page.keyboard.press('c');
  await expect.poll(() => seen(desktop), 'what keys type is there too').toBe('abc|');
  // A phone keyboard edits the field.
  await ime.send('Input.insertText', { text: 'd😀' });
  await expect.poll(() => seen(desktop)).toBe('abcd😀|');
  await page.evaluate(() => { document.execCommand('delete'); });
  await expect.poll(() => texts().at(-1)).toBe('abcd|');
  await page.evaluate(() => { document.execCommand('delete'); document.execCommand('delete'); });
  await expect.poll(() => texts().at(-1), 'quickly one after the other').toBe('ab|');
  await expect.poll(() => seen(desktop)).toBe('ab|');
});
