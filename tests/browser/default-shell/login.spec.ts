// Asking who you are: the login and pairing screens, and apps that need an
// administrator's password.

import type { Page } from '@playwright/test';
import { expect, test } from '../support/test.ts';
import { PASSWORD } from '../support/webde.ts';

const password = (page: Page) => page.getByRole('main', { name: 'Login screen' }).getByLabel('WebDE password');

test.describe('without access', () => {
  // The browser reports the requests that are refused.
  test.use({ expectedErrors: [/40[13]|WebSocket/] });

  test('a password changed elsewhere locks the page until it’s given', async ({ desktop, webde }) => {
    const { page } = desktop;
    await webde.setPassword('another password', PASSWORD);
    // The page finds out by itself: its connection is dropped, and it
    // reloads into the lock screen. (Reloading it here as well raced
    // with that.)
    const field = password(page);
    await expect(field).toBeFocused({ timeout: 20_000 });
    await page.keyboard.type('wrong');
    await page.getByRole('button', { name: 'Unlock' }).click();
    await expect(page.locator('.login .k-error')).toBeVisible();
    await expect(field, 'to try again at once').toBeFocused();
    await field.fill('another password');
    await page.evaluate(() => { document.title = 'the same page'; });
    await page.keyboard.press('Enter');
    await desktop.waitConnected();
    expect(await page.title(), 'without a reload').toBe('the same page');
    await expect(page.locator('.login')).toHaveCount(0);
    await expect(page.locator('#root')).toHaveCSS('opacity', '1');
  });

  test('the login screen looks as set, and its picture goes on to the desktop', async ({ desktop, webde: server }) => {
    const { page } = desktop;
    await page.evaluate(() => webde.shell.update((c) => {
      c.theme.wallpaper = 'shader:tides';
      c.login = { wallpaper: '', clock: true, greeting: 'Hello from the test' };
      return c;
    }));
    await expect.poll(() => server.read('config/shell.json')).toContain('Hello from the test');
    // (What the server says counts, not what this browser remembers.)
    await page.addInitScript(() => localStorage.removeItem('webde.shell'));
    await server.setPassword('another password', PASSWORD);
    await expect(password(page)).toBeFocused({ timeout: 20_000 });
    const screen = page.getByRole('main', { name: 'Login screen' });
    await expect(screen).toContainText('Hello from the test');
    await expect(screen.locator('time')).toHaveText(/\d+:\d\d/);
    await expect(screen, 'the picture is behind it').toHaveCSS('background-image', 'none');
    await page.locator('.backdrop-shader').evaluate((c) => { c.id = 'the-same'; });
    await password(page).fill('another password');
    await page.keyboard.press('Enter');
    await desktop.waitConnected();
    await expect(page.locator('#the-same')).toBeVisible();
    await expect(desktop.wallpaper).toHaveCSS('background-image', 'none');
  });

  test('a wallpaper of its own, and nothing but the password', async ({ desktop, webde: server }) => {
    const { page } = desktop;
    await page.evaluate(() => webde.shell.update((c) => { c.login = { wallpaper: 'dusk', clock: false, greeting: '' }; return c; }));
    await expect.poll(() => server.read('config/shell.json')).toContain('dusk');
    await server.setPassword('another password', PASSWORD);
    await expect(password(page)).toBeFocused({ timeout: 20_000 });
    const screen = page.getByRole('main', { name: 'Login screen' });
    await expect(screen).toHaveCSS('background-image', /rgb\(199, 107, 75\)/);
    await expect(screen.locator('time, .login-greeting')).toHaveCount(0);
  });

  test('without a login it says how to get one', async ({ desktop: { page } }) => {
    await page.context().clearCookies();
    await page.reload();
    await expect(page.locator('.login-card').getByRole('heading')).toHaveText('Log in to WebDE');
    await expect(page.locator('.login-command')).toHaveText('webde --login-link');
    await expect(page.locator('.login, .backdrop'), 'nothing of the login screen').toHaveCount(0);
  });

  test('a pairing code typed on the login page logs in', async ({ desktop, webde }) => {
    const { page } = desktop;
    await page.context().clearCookies();
    await page.reload();
    const field = page.getByLabel('Have a pairing code?');
    const login = page.locator('.login-code').getByRole('button', { name: 'Log in' });
    await expect(login).toBeDisabled();
    await field.fill(webde.pairingCode().toLowerCase());
    await login.click();
    await desktop.waitConnected();
  });
});

test('Settings shows how the login screen looks', async ({ desktop, page, webde }) => {
  await desktop.newWindow(() => desktop.spawn(`foot sh -c 'read line; echo "$line" > ${webde.folder}/typed; sleep 1000'`));
  await desktop.openSettings('appearance', 'login.preview');
  const greeting = desktop.settings.setting('login.greeting').getByRole('textbox');
  await greeting.fill('Come in');
  await greeting.press('Enter');
  await desktop.settings.setting('login.preview').getByRole('button', { name: 'Preview' }).click();
  const preview = page.getByRole('dialog', { name: 'Preview of the login screen' });
  await expect(preview).toContainText('Come in');
  await expect(preview.getByLabel('WebDE password')).toBeFocused();
  await expect(page.locator('#root')).toHaveCSS('opacity', '0');
  await page.keyboard.type('typed');
  await page.keyboard.press('Escape');
  await expect(preview).toBeHidden();
  await expect(page.locator('#root')).toHaveCSS('opacity', '1');
  await expect(desktop.settings.window).toBeVisible();
  expect(webde.files('.')).not.toContain('typed');
});

test('an app that needs a password asks for it (polkit)', async ({ desktop }) => {
  // There's no polkit here: the server's answers are made up.
  const { page } = desktop;
  const request = {
    id: 7, action: 'org.example.webde.test', message: 'Authentication is needed to change the test settings.', icon: '',
    command: '/usr/bin/true --test', users: ['root'], user: 'root', session: null, prompt: 'Password: ', echo: false, error: '', info: '',
  };
  let answer: { response?: string } | undefined;
  await page.route('**/api/auth/wait/*', async (route) => {
    // It answers once something is new, at once the first time (version 0).
    if (!route.request().url().endsWith('/wait/0')) await new Promise((later) => setTimeout(later, 300));
    await route.fulfill({ json: { version: answer ? 2 : 1, registered: true, status: '', requests: answer ? [] : [request] } }).catch(() => {}); // the page may be gone
  });
  await page.route(/\/api\/auth\/\d+$/, (route) => {
    answer = route.request().postDataJSON();
    return route.fulfill({ json: {} });
  });
  await desktop.reload();

  const dialog = page.locator('.auth-dialog');
  await expect(dialog).toContainText('change the test settings');
  await expect(dialog.getByRole('textbox')).toBeFocused();
  await page.keyboard.type('secret');
  await page.keyboard.press('Enter');
  await expect.poll(() => answer?.response).toBe('secret');
  await expect(dialog).toBeHidden();
});

test('after a wrong password, the next one can be typed (polkit)', async ({ desktop }) => {
  const { page } = desktop;
  // The server's answers, made up: each has a number, and a request waits for
  // one above the number it has.
  const answers: string[] = [];
  let version = 1, asked = 1, error = '', prompt: string | null = 'Password: ';
  await page.route('**/api/auth/wait/*', async (route) => {
    const since = Number(route.request().url().split('/').pop());
    while (version <= since && !page.isClosed()) await new Promise((later) => setTimeout(later, 20));
    const request = {
      id: 7, action: 'org.example.webde.test', message: 'Authentication is needed.', icon: '', command: '', users: ['root'], user: 'root', session: null,
      prompt, asked, echo: false, error, info: '',
    };
    await route.fulfill({ json: { version, registered: true, status: '', requests: answers.at(-1) === 'right' ? [] : [request] } }).catch(() => {}); // the page may be gone
  });
  await page.route(/\/api\/auth\/\d+$/, async (route) => {
    answers.push(route.request().postDataJSON().response);
    [prompt, error] = [null, 'Authentication failed. Try again.'];
    version++;
    await route.fulfill({ json: {} });
    // The third time, the page hears of both at once.
    if (answers.length < 3) await new Promise((later) => setTimeout(later, 300));
    prompt = 'Password: ';
    asked++;
    version++;
  });
  await desktop.reload();

  const dialog = page.locator('.auth-dialog'), field = dialog.getByRole('textbox');
  for (const word of ['wrong', 'again', 'still wrong', 'right']) {
    await expect(field).toBeEnabled();
    await expect(field).toBeFocused();
    await expect(field).toHaveValue('');
    await page.keyboard.type(word);
    await page.keyboard.press('Enter');
    await expect.poll(() => answers.at(-1)).toBe(word);
  }
  await expect(dialog).toBeHidden();
});
