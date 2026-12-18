// Asking who you are: the login and lock screens, and apps that need an
// administrator's password.

import { expect, test } from '../support/test.ts';
import { PASSWORD } from '../support/webde.ts';

test.describe('without access', () => {
  // The browser reports the requests that are refused.
  test.use({ expectedErrors: [/40[13]|WebSocket/] });

  test('a password changed elsewhere locks the page until it’s given', async ({ desktop, webde }) => {
    const { page } = desktop;
    await webde.setPassword('another password', PASSWORD);
    // The page finds out by itself: its connection is dropped, and it
    // reloads into the lock screen. (Reloading it here as well raced
    // with that.)
    const field = page.locator('.login-card input[type=password]');
    await expect(field).toBeFocused({ timeout: 20_000 });
    await page.keyboard.type('wrong');
    await page.keyboard.press('Enter');
    await expect(page.locator('.login-card .k-error')).toBeVisible();
    await field.fill('another password');
    await page.keyboard.press('Enter');
    await desktop.waitConnected();
  });

  test('without a login it says how to get one', async ({ desktop: { page } }) => {
    await page.context().clearCookies();
    await page.reload();
    await expect(page.locator('.login-card').getByRole('heading')).toHaveText('Log in to WebDE');
    await expect(page.locator('.login-command')).toHaveText('webde --login-link');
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
