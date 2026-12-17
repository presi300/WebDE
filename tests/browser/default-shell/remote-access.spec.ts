// Settings → Remote access: Tailscale's setup, step by step, and the
// networks WebDE is served on. Tailscale's state is made up here (the test
// servers never touch the real one); the networks are the machine's own.

import { expect, test } from '../support/test.ts';

const LOGGED_OUT = {
  state: 'needslogin', version: '1.0.0', name: 'box.tail1.ts.net', addrs: ['100.70.0.1'], tailnet: '', magic_dns: true, https: true,
  login_url: '', operator: false, user: 'tester', cert: 'none', cert_error: '', error: '', served: [],
};

test('each step opens once the one before is done', async ({ desktop }) => {
  const { page } = desktop;
  let state = { ...LOGGED_OUT };
  await page.route('**/api/tailscale', (route) => route.fulfill({ json: state }));
  await page.route('**/api/tailscale/allow', (route) => {
    state = { ...state, operator: true };
    return route.fulfill({ json: {} });
  });
  await desktop.openSettings('remote');

  const current = page.locator('.rs-step[aria-current=step]');
  await expect(current.locator('.rs-step-title')).toHaveText('Let WebDE manage Tailscale');
  await expect(page.locator('.rs-done .rs-step-title')).toHaveText(['Install Tailscale on the server', 'Start Tailscale']);
  await expect(current).toContainText('sudo tailscale set --operator=tester');
  await current.getByRole('button', { name: 'Allow' }).click();
  await expect(current.locator('.rs-step-title')).toHaveText('Log the server in');
  await expect(current.getByRole('button', { name: 'Log in' })).toBeVisible();
});

test('turning off the network this browser came by asks first', async ({ desktop }) => {
  const { page } = desktop;
  await page.route('**/api/networks', (route) => route.fulfill({
    json: { networks: [{ name: 'tailscale0', addrs: ['100.70.0.1'], kind: 'tailscale' }], here: 'tailscale0', listen: false },
  }));
  await desktop.openSettings('remote', 'networks');
  const toggle = page.getByRole('switch', { name: 'Serve WebDE on: tailscale0' });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await toggle.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('This browser reaches WebDE through it');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
});
