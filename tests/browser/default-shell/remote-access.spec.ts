// Settings → Remote access: Tailscale's setup, step by step, and the
// networks WebDE is served on. Tailscale's state is made up here (the test
// servers never touch the real one); the networks are the machine's own.

import type { Certificate, NetworkInfo, TailscaleStatus, VpnInfo } from '../../../web/packages/client/src/index.ts';
import { expect, test } from '../support/test.ts';

const LOGGED_OUT: TailscaleStatus = {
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
    json: { networks: [{ name: 'tailscale0', addrs: ['100.70.0.1'], kind: 'tailscale' }] satisfies NetworkInfo[], here: 'tailscale0', listen: false },
  }));
  await desktop.openSettings('remote', 'networks');
  const toggle = page.getByRole('switch', { name: 'Serve WebDE on: tailscale0' });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await toggle.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('This browser is connected to WebDE through this');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
});

test('says when the browser can’t tell that it’s the server', async ({ desktop }) => {
  const { page } = desktop;
  const row = page.locator('[data-setting="remote.connection"]');
  await desktop.openSettings('remote', 'remote.connection');
  await expect(row).toContainText('This browser is running on the server itself');
  let certificate: Certificate = 'self-signed';
  let kind: NetworkInfo['kind'] = 'network';
  await page.route('**/api/networks', (route) => route.fulfill({
    json: { networks: [{ name: 'net0', addrs: ['192.0.2.5'], kind }] satisfies NetworkInfo[], here: 'net0', listen: false, certificate },
  }));
  await expect(row.getByRole('status')).toContainText('can’t verify that this is your server');
  certificate = 'none';
  await expect(row.getByRole('status')).toContainText('Not encrypted');
  // A VPN does the checking and encrypting itself.
  kind = 'wireguard';
  await expect(row).toContainText('The connection goes through WireGuard');
  await expect(row.getByRole('status')).toHaveCount(0);
  certificate = 'tailscale';
  await expect(row).toContainText('a certificate that browsers trust');
});

test.describe('VPNs', () => {
  const VPNS: VpnInfo[] = [
    { name: 'Home', uuid: '11111111-2222-3333-4444-555555555555', kind: 'wireguard', interface: 'wg-home', state: 'activated' },
    { name: 'Work', uuid: '66666666-7777-8888-9999-000000000000', kind: 'vpn', interface: '', state: '' },
  ];

  test.beforeEach(async ({ desktop: { page } }) => {
    // The test servers leave NetworkManager alone; here it's as if on.
    await page.route('**/api/config', async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      json.effective.network_manager = true;
      await route.fulfill({ response, json });
    });
    await page.route('**/api/vpns', (route) => route.fulfill({ json: { vpns: VPNS } }));
    await page.route('**/api/networks', (route) => route.fulfill({
      json: { networks: [{ name: 'wg-home', addrs: ['10.7.0.2'], kind: 'wireguard' }] satisfies NetworkInfo[], here: 'wg-home', listen: false },
    }));
  });

  test('disconnecting the one this browser came by asks first', async ({ desktop }) => {
    const { page } = desktop;
    let asked = '';
    await page.route('**/api/vpns/*/down', (route) => { asked = route.request().url(); return route.fulfill({ json: {} }); });
    await desktop.openSettings('remote', 'vpns');
    const home = page.locator('.rs-vpn', { hasText: 'Home' });
    await expect(home).toContainText('WireGuard, wg-home');
    await expect(page.locator('.rs-vpn', { hasText: 'Work' }).getByRole('button', { name: 'Connect' })).toBeVisible();
    await home.getByRole('button', { name: 'Disconnect' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('This browser is connected to WebDE through this');
    await dialog.getByRole('button', { name: 'Disconnect' }).click();
    await expect.poll(() => asked).toContain(`${VPNS[0].uuid}/down`);
  });

  test('a WireGuard file that takes all traffic is imported after a warning', async ({ desktop }) => {
    const { page } = desktop;
    let sent: { name?: string; conf?: string } = {};
    await page.route('**/api/vpns/import', (route) => { sent = route.request().postDataJSON(); return route.fulfill({ json: { uuid: 'x' } }); });
    await desktop.openSettings('remote', 'vpns');
    const conf = '[Interface]\nPrivateKey = a\n[Peer]\nAllowedIPs = 0.0.0.0/0, ::/0\n';
    await page.getByLabel('WireGuard file').setInputFiles({ name: 'my home.conf', mimeType: 'text/plain', buffer: Buffer.from(conf) });
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('carries all of the server’s traffic');
    await dialog.getByRole('button', { name: 'Import' }).click();
    await expect.poll(() => sent.name).toBe('my-home');
    expect(sent.conf).toBe(conf);
  });
});

test('a slow connection relayed by Tailscale says so', async ({ desktop }) => {
  const { page } = desktop;
  // This browser as the server would see it over a relayed tailnet path.
  await page.route('**/api/me', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    json.device.tailnet = { user: 'tester@github', device: 'phone', relay: 'fra' };
    await route.fulfill({ response, json });
  });
  await page.evaluate(() => {
    const session = webde.manager.active as any;
    session.said ??= session.onMessage.bind(session);
    session.onMessage = (m: any) => session.said(m.t === 'net' ? { ...m, slow: { cause: 'network', sure: true, window: null, ago: 0 } } : m);
  });
  await desktop.openQuickSettings();
  await expect(desktop.quickSettings.locator('.k-notice')).toContainText('The connection is relayed through a Tailscale server (fra), which is slower, because Tailscale found no direct path');
});
