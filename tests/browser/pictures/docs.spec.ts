// Takes the documentation's pictures (contrib/docs-pictures.sh runs it): each test is one, named as
// its file in manual/images/.

import type { Locator, Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test as base } from '../support/test.ts';
import type { Desktop } from '../support/desktop.ts';
import { PASSWORD } from '../support/webde.ts';

const NOTE = `Weekend

Saturday
  - Bikes to the workshop before 11
  - Lunch at Mira's, bring the salad

Sunday
  - Finish the shelf in the hall
  - Call Grandma
`;

/** A home folder to show, with nobody's files in it. The script deletes it. */
const home = `${process.env.PICTURES}/home`;
for (const folder of ['Documents', 'Downloads', 'Music', 'Pictures', 'Projects', 'Videos']) mkdirSync(`${home}/${folder}`, { recursive: true });
writeFileSync(`${home}/Documents/Weekend.txt`, NOTE);
mkdirSync(`${home}/.config`, { recursive: true });
writeFileSync(`${home}/.config/user-dirs.dirs`, ['Documents', 'Downloads', 'Music', 'Pictures', 'Videos'].map((f) => `XDG_${f === 'Downloads' ? 'DOWNLOAD' : f.toUpperCase()}_DIR="$HOME/${f}"\n`).join(''));

writeFileSync(`${home}/.config/katerc`, '[General]\nShow Url Nav Bar=false\nShow welcome view for new window=false\n');
// This machine's drives and network folders stay out of the file manager: KDE's list of them is
// an empty one.
writeFileSync(`${home}/.config/no-drives.xml`, '<machine></machine>\n');

// (A camera and a microphone that aren't this machine's.)
const test = base.extend({
  launchOptions: [async ({ launchOptions }, use) => use({
    ...launchOptions, args: [...(launchOptions.args ?? []), '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio'],
  }), { scope: 'worker' }],
});
test.use({ env: { HOME: home, XDG_CONFIG_HOME: `${home}/.config`, SOLID_FAKEHW: `${home}/.config/no-drives.xml` } });
test.setTimeout(120_000);

// WebDE also lists what this machine has installed. Only these are for everyone to see.
const APPS = ['Dolphin', 'Kate', 'KCalc', 'Gwenview', 'Okular'];
test.beforeEach(async ({ page }) => {
  await page.route('**/api/apps*', async (route) => {
    const reply = await route.fetch(), all = await reply.json();
    const apps = APPS.map((name) => all.apps.find((app: { name: string }) => app.name === name)).filter(Boolean);
    await route.fulfill({ response: reply, json: { ...all, apps } });
  });
});

const save = async (page: Page, name: string, of?: { x: number; y: number; width: number; height: number }) => {
  await page.waitForTimeout(900); // (animations, and the sharp picture after them)
  await page.screenshot({ path: `${process.env.PICTURES}/${name}.png`, clip: of });
};

const dark = (page: Page) => page.evaluate(() => webde.shell.update((c: any) => { c.theme.mode = 'dark'; return c; }));

/** A small desk with work on it. */
async function atWork(desktop: Desktop) {
  const { page } = desktop;
  await dark(page);
  const files = await desktop.newWindow(() => desktop.spawn(`dolphin --new-window ${home}`));
  const text = await desktop.newWindow(() => desktop.spawn(`kate -n ${home}/Documents/Weekend.txt`));
  const calculator = await desktop.newWindow(() => desktop.spawn('kcalc'));
  await files.place(40, 40);
  await text.place(360, 170);
  await calculator.place(1250 - (await calculator.frame.boundingBox())!.width, 60);
  await text.focus();
  return { files, text, calculator };
}

/** Numbers on parts of the page, for the text to refer to. */
async function number(page: Page, parts: Locator[]) {
  for (const [i, part] of parts.entries()) {
    const box = (await part.boundingBox())!;
    await page.evaluate(([n, x, y]) => {
      const mark = document.createElement('div');
      mark.textContent = String(n);
      mark.style.cssText = `position:fixed;z-index:99999;left:${x - 13}px;top:${y - 26}px;width:26px;height:26px;border-radius:13px;background:#ffd84d;color:#121218;font:700 15px/26px system-ui;text-align:center;box-shadow:0 0 0 2px #121218`;
      document.body.append(mark);
    }, [i + 1, box.x + box.width / 2, box.y - 4]);
  }
}

test('desktop', async ({ desktop }) => {
  await atWork(desktop);
  await save(desktop.page, 'desktop');
});

test('bar', async ({ desktop }) => {
  const { page, bar } = desktop;
  await atWork(desktop);
  await number(page, [bar.locator('.menu-btn'), bar.locator('.task-icons').getByRole('button').nth(3), bar.locator('.quick-btn'), bar.locator('.sessions-btn'), bar.locator('.clock').first()]);
  await save(page, 'bar', { x: 0, y: 700, width: 1280, height: 100 });
});

test('snap', async ({ desktop }) => {
  const { page } = desktop;
  const { files, calculator } = await atWork(desktop);
  await calculator.minimize();
  await files.focus();
  await desktop.drag(files.titleBar, { x: 2, y: 380 }, { hold: true });
  await save(page, 'snap');
  await page.mouse.up();
});

test('add-device', async ({ desktop }) => {
  const { page, settings } = desktop;
  // An example's address: the server's own ones stay out of the picture, and of its QR code.
  const urls = ['https://desk.local:8080/login?t=K3T9', 'https://192.168.1.20:8080/login?t=K3T9'];
  const qr = execFileSync('qrencode', ['-t', 'SVG', '-m', '2', '-o', '-', urls[0]], { encoding: 'utf8' });
  await page.route('**/api/devices', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    await route.fulfill({ json: { urls, qr, code: 'K7QM-4XPA-9TZC', expires: Date.now() / 1000 + 600, reachable: true } });
  });
  await dark(page);
  await desktop.openSettings(undefined, 'devices.add');
  await settings.window.getByPlaceholder(/Laptop/).fill('My phone');
  await settings.window.getByRole('button', { name: 'Create link' }).click();
  const link = settings.window.locator('.device-link');
  await link.evaluate((panel) => panel.scrollIntoView({ block: 'end' }));
  const name = (await settings.window.locator('.set-add').boundingBox())!, box = (await link.boundingBox())!;
  await save(page, 'add-device', { x: box.x - 16, y: name.y - 12, width: box.width + 32, height: box.y + box.height - name.y + 12 });
});

test('sessions', async ({ desktop }) => {
  const { page, bar } = desktop;
  await atWork(desktop);
  await page.evaluate(async () => {
    const m = webde.manager, here = m.activeId!;
    await m.rename(here, 'Work');
    const other = await m.create('Games');
    m.detach(other!.id);
    m.activate(here);
  });
  await bar.locator('.sessions-btn').click();
  const list = page.locator('.session-list');
  await expect(list).toContainText('Running in the background');
  await save(page, 'sessions', { x: 640, y: 400, width: 640, height: 400 });
});

test('game-settings', async ({ desktop }) => {
  const { page } = desktop;
  await dark(page);
  const game = await desktop.newWindow(() => desktop.spawn('kpat --gametype Klondike'));
  await page.evaluate((id) => { const s = webde.manager.active!; s.setFullscreen(s.wins.get(id)!, true); }, game.id);
  await expect.poll(() => page.evaluate(() => webde.manager.active!.fullscreenShown)).toBe(true);
  await page.getByRole('button', { name: 'Don’t ask again' }).click();
  await page.waitForTimeout(6000); // (the cards are dealt, and the message is gone)
  await page.keyboard.press('Meta+KeyG');
  await expect(page.getByRole('dialog', { name: 'Game settings' }).locator('.game-figures')).toContainText('fps');
  await save(page, 'game-settings');
});

// -- windows

test('window-menu', async ({ desktop }) => {
  const { page } = desktop;
  const { text } = await atWork(desktop);
  await desktop.openMenu(text.titleBar, { x: 420, y: 12 });
  const menu = (await desktop.menu.boundingBox())!, bar = (await text.titleBar.boundingBox())!;
  await save(page, 'window-menu', { x: bar.x - 24, y: bar.y - 24, width: menu.x + menu.width - bar.x + 72, height: menu.y + menu.height - bar.y + 48 });
});

test('all-windows', async ({ desktop }) => {
  const { page } = desktop;
  await atWork(desktop);
  await page.keyboard.press('Meta+w');
  await expect(page.locator('.overview .k-wcard')).toHaveCount(3);
  await save(page, 'all-windows');
});

test('switcher', async ({ desktop }) => {
  const { page } = desktop;
  await atWork(desktop);
  await page.keyboard.down('Alt');
  await page.keyboard.press('Tab');
  const box = (await page.locator('.switcher').boundingBox())!;
  await save(page, 'switcher', { x: Math.max(0, box.x - 40), y: box.y - 40, width: Math.min(1280, box.width + 80), height: box.height + 80 });
  await page.keyboard.up('Alt');
});

// -- logging in (with devices and addresses of nobody's)

const day = 86400, now = Date.now() / 1000;
const device = (id: string, name: string, more: object) => ({ id, name, kind: 'device', created: now - 40 * day, last_seen: now - 60, lock_after: 14 * day, state: 'ok', current: false, ...more });

test('devices', async ({ desktop }) => {
  const { page, settings } = desktop;
  await page.route('**/api/devices', async (route) => {
    const reply = await route.fetch(), all = await reply.json();
    const like = all.devices[0];
    await route.fulfill({ response: reply, json: { ...all, devices: [
      { ...like, ...device('a', 'Desk computer', { kind: 'local', browser: 'Firefox on Linux', current: true }) },
      { ...like, ...device('b', 'My phone', { browser: 'Safari on iPhone', last_seen: now - 3 * 3600 }) },
      { ...like, ...device('c', 'Old laptop', { browser: 'Chrome on Windows', last_seen: now - 21 * day, state: 'locked' }) },
    ] } });
  });
  await dark(page);
  await desktop.openSettings('devices');
  await expect(settings.window).toContainText('Old laptop');
  await save(page, 'devices', (await settings.window.boundingBox())!);
});

test('networks', async ({ desktop }) => {
  const { page, settings } = desktop;
  await page.route('**/api/networks', (route) => route.fulfill({ json: {
    networks: [{ name: 'enp3s0', addrs: ['192.168.1.20'], kind: 'network' }], here: null, listen: false,
  } }));
  await dark(page);
  await desktop.openSettings('remote', 'networks');
  const setting = settings.setting('networks');
  await setting.getByRole('switch').nth(1).click();
  // (To the end: the bar with Save covers the last of it.)
  await setting.evaluate((part) => { for (let p = part.parentElement; p; p = p.parentElement) p.scrollTop = p.scrollHeight; });
  await page.waitForTimeout(3000); // (no longer marked as the one that was looked for)
  const all = (await settings.window.boundingBox())!, part = (await setting.boundingBox())!;
  await save(page, 'networks', { x: part.x - 24, y: part.y - 48, width: all.x + all.width - part.x + 24, height: all.y + all.height - part.y + 48 });
});

test.describe(() => {
  // (The browser reports the requests that are refused.)
  test.use({ expectedErrors: [/40[13]|WebSocket/] });

  test('locked', async ({ desktop, webde: server }) => {
    const { page } = desktop;
    await dark(page);
    await page.waitForTimeout(1500);
    await server.setPassword('another password', PASSWORD);
    await expect(page.getByLabel('WebDE password')).toBeFocused({ timeout: 20_000 });
    await save(page, 'locked');
  });

  test('pairing-code', async ({ desktop: { page } }) => {
    // As another device sees it. (To this browser, it's on the server itself.)
    await page.route('**/api/me', (route) => route.fulfill({ status: 401, json: { error: 'login', local: false } }));
    await page.reload();
    await page.getByLabel('Have a pairing code?').fill('K7QM-4XPA-9TZC');
    const card = (await page.locator('.login-card').boundingBox())!;
    await save(page, 'pairing-code', { x: card.x - 40, y: card.y - 40, width: card.width + 80, height: card.height + 80 });
  });
});

test('set-password', async ({ desktop: { page } }) => {
  await page.route('**/api/me', async (route) => {
    const reply = await route.fetch();
    await route.fulfill({ response: reply, json: { ...await reply.json(), state: 'setup', password: 'none' } });
  });
  await page.reload();
  const card = page.locator('.login-card');
  await expect(card).toContainText('Set a password');
  const box = (await card.boundingBox())!;
  await save(page, 'set-password', { x: box.x - 40, y: box.y - 40, width: box.width + 80, height: box.height + 80 });
});

test.describe(() => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true });
  test('phone', async ({ desktop }) => {
    const { page } = desktop;
    await dark(page);
    await page.evaluate(() => webde.manager.create(undefined, true));
    await expect(page.locator('.shell.mobile .m-nav')).toBeVisible();
    await page.waitForTimeout(1000);
    await save(page, 'phone');
  });
});

// -- apps and the bar

const around = (box: { x: number; y: number; width: number; height: number }, by = 24) => {
  const x = Math.max(0, box.x - by), y = Math.max(0, box.y - by);
  return { x, y, width: Math.min(1280, box.x + box.width + by) - x, height: Math.min(800, box.y + box.height + by) - y };
};

test('app-menu', async ({ desktop }) => {
  await atWork(desktop);
  await desktop.openLauncher();
  await expect(desktop.launcher.locator('.app-item').first()).toBeVisible();
  await save(desktop.page, 'app-menu', { ...around((await desktop.launcher.boundingBox())!), x: 0 });
});

test('task-preview', async ({ desktop }) => {
  const { page } = desktop;
  await atWork(desktop);
  const more = await desktop.newWindow(() => desktop.spawn(`dolphin --new-window ${home}/Documents`));
  await more.place(260, 90);
  await desktop.taskIcon(/Dolphin/).hover();
  const preview = page.getByRole('tooltip', { name: 'Dolphin: windows' });
  await expect(preview).toBeVisible();
  await page.waitForTimeout(800);
  const box = (await preview.boundingBox())!;
  await save(page, 'task-preview', { x: 0, y: box.y - 24, width: Math.max(640, box.x + box.width + 40), height: 800 - box.y + 24 });
});

test('quick-settings', async ({ desktop }) => {
  await atWork(desktop);
  await desktop.openQuickSettings();
  const box = (await desktop.quickSettings.boundingBox())!;
  await save(desktop.page, 'quick-settings', { x: box.x - 24, y: box.y - 24, width: 1280 - box.x + 24, height: 800 - box.y + 24 });
});

test('notifications', async ({ desktop }) => {
  const { page, bar } = desktop;
  await dark(page);
  const notify = (app: string, title: string, text: string) => desktop.spawn('gdbus call --session --dest org.freedesktop.Notifications --object-path /org/freedesktop/Notifications '
    + `--method org.freedesktop.Notifications.Notify '${app}' 0 '' '${title}' '${text}' '[]' '{}' 'int32 -1'`);
  await notify('Dolphin', 'Copied', '24 pictures are in Pictures now');
  await notify('Kate', 'Mira', 'Lunch on Saturday at one?');
  await expect(page.locator('.notifications .k-notification')).toHaveCount(2);
  await expect(page.locator('.notifications .k-notification')).toHaveCount(0, { timeout: 20_000 });
  await bar.locator('.clock').click();
  const box = (await page.locator('.calendar-popover').boundingBox())!;
  await save(page, 'notifications', { x: box.x - 24, y: box.y - 24, width: 1280 - box.x + 24, height: 800 - box.y + 24 });
});

test('system-monitor', async ({ desktop }) => {
  const { page } = desktop;
  // Nothing else that this machine runs.
  await page.route('**/api/monitor', async (route) => {
    const reply = await route.fetch(), all = await reply.json(), seen = new Set<string>();
    const processes = all.processes.filter((p: { name: string }) => /^(\.?dolphin|\.?kate|\.?kcalc|webde|Xwayland|dbus-daemon)/.test(p.name) && !seen.has(p.name) && seen.add(p.name));
    await route.fulfill({ response: reply, json: { ...all, processes, system: { ...all.system, hostname: 'desk', processes: processes.length } } });
  });
  await atWork(desktop);
  await desktop.openLauncher();
  await page.keyboard.type('monitor');
  await desktop.launcher.locator('.app-item', { hasText: 'System monitor' }).click();
  await expect(page.locator('.mon-processes')).toContainText('Dolphin');
  await page.waitForTimeout(2500);
  const window = page.locator('.window', { has: page.locator('.mon-processes') });
  await save(page, 'system-monitor', (await window.boundingBox())!);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('screenshot-editor', async ({ desktop }) => {
  const { page } = desktop;
  const { text } = await atWork(desktop);
  await text.focus();
  await page.keyboard.press('Alt+PrintScreen');
  const editor = page.locator('.shot-editor');
  await expect(editor).toBeVisible();
  const canvas = (await editor.locator('.shot-picture canvas').boundingBox())!;
  const mark = async (tool: string, from: [number, number], to: [number, number]) => {
    await editor.getByRole('button', { name: tool, exact: true }).first().click();
    await page.mouse.move(canvas.x + from[0] * canvas.width, canvas.y + from[1] * canvas.height);
    await page.mouse.down();
    await page.mouse.move(canvas.x + to[0] * canvas.width, canvas.y + to[1] * canvas.height, { steps: 6 });
    await page.mouse.up();
  };
  await mark('Box', [.145, .345], [.62, .465]);
  await mark('Arrow', [.85, .65], [.64, .42]);
  const window = page.locator('.window', { has: editor });
  await save(page, 'screenshot-editor', (await window.boundingBox())!);
});

// -- settings and the look

for (const [name, section] of [['settings', undefined], ['appearance', 'appearance'], ['bars', 'desktop'], ['shortcuts', 'shortcuts'], ['streaming', 'streaming']] as const) {
  test(`set-${name}`, async ({ desktop }) => {
    const { page, settings } = desktop;
    await dark(page);
    await desktop.openSettings(section);
    if (name === 'settings') await settings.window.getByRole('searchbox').fill('wallpaper');
    await save(page, `set-${name}`, (await settings.window.boundingBox())!);
  });
}

test('widgets', async ({ desktop }) => {
  const { page } = desktop;
  const day = Math.floor(Date.now() / 86_400_000) * 86_400, hour = Math.floor(Date.now() / 3_600_000) * 3600;
  await page.route(/open-meteo\.com/, (route) => route.fulfill({
    headers: { 'access-control-allow-origin': '*' },
    json: new URL(route.request().url()).hostname.startsWith('geocoding')
      ? { results: [{ name: 'Lisbon', admin1: 'Lisboa', country: 'Portugal', latitude: 38.71667, longitude: -9.13333 }] }
      : {
        timezone: 'Europe/Lisbon', current: { temperature_2m: 18.2, apparent_temperature: 16, weather_code: 2, wind_speed_10m: 14, is_day: 1 },
        hourly: { time: [...Array(48)].map((_, i) => hour + i * 3600), temperature_2m: [...Array(48)].map((_, i) => 18 - i % 6), weather_code: Array(48).fill(2), precipitation_probability: Array(48).fill(0), is_day: Array(48).fill(1) },
        daily: { time: [...Array(6)].map((_, i) => day + i * 86_400), weather_code: [2, 1, 61, 3, 1, 2], temperature_2m_max: [19, 21, 17, 18, 20, 22], temperature_2m_min: [11, 12, 10, 9, 11, 13] },
      },
  }));
  await dark(page);
  for (const [name, x, y] of [['Calendar', 60, 60], ['Weather', 420, 60], ['Note', 420, 236]] as const) {
    await desktop.openMenu(desktop.wallpaper, { x: 1200, y: 640 });
    await desktop.chooseFromMenu('Add widgets…');
    const picker = page.getByRole('dialog', { name: 'Add widgets' });
    await picker.getByRole('radio', { name: new RegExp(`^${name}`) }).click();
    await picker.getByRole('button', { name: 'Add to desktop' }).click();
    await expect(picker).toBeHidden();
    await page.evaluate(([x, y]) => webde.shell.update((c: any) => { Object.assign(c.desktop.widgets.at(-1), { x, y }); return c; }), [x, y]);
  }
  await page.waitForTimeout(500);
  const weather = page.locator('.widget-frame.frame-weather');
  await weather.hover();
  await weather.getByRole('button', { name: 'Weather settings' }).click();
  await page.getByRole('dialog', { name: 'Weather settings' }).getByRole('combobox').first().fill('Lisbon');
  await page.getByRole('option').first().click();
  await page.keyboard.press('Escape');
  const note = page.locator('.widget-frame.frame-note').getByRole('textbox').first();
  await note.fill('Bikes to the workshop\nLunch at Mira’s: bring the salad\nCall Grandma');
  await note.blur();
  await page.mouse.move(1200, 600);
  await save(page, 'widgets');
});

test('another-look', async ({ desktop }) => {
  const { page } = desktop;
  await atWork(desktop);
  await page.evaluate(() => webde.shell.update((c: any) => { c.bars[0].edge = 'top'; return c; }));
  await desktop.openSettings('appearance');
  await desktop.settings.card('theme.scheme', 'latte').click();
  await page.locator('.window', { has: page.locator('.settings') }).locator('.k-titlebar').getByRole('button', { name: /Close/ }).click();
  await page.waitForTimeout(1500);
  await save(page, 'another-look');
});

// -- another device's microphone and camera

test('share-device', async ({ desktop, webde: server }) => {
  await dark(desktop.page);
  const context = await desktop.page.context().browser()!.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1000, height: 700 }, deviceScaleFactor: 1.5, colorScheme: 'dark' });
  const page = await context.newPage();
  await page.goto(server.loginLink());
  await page.getByRole('button', { name: 'Share this device' }).click();
  await page.getByLabel('Name').fill('My laptop');
  await save(page, 'share-device');
  await context.close();
});

test.describe(() => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true });
  test('phone-apps', async ({ desktop }) => {
    const { page } = desktop;
    await dark(page);
    await page.evaluate(() => webde.manager.create(undefined, true));
    await expect(page.locator('.shell.mobile .m-nav')).toBeVisible();
    await page.waitForTimeout(3000); // (until the session takes commands)
    await desktop.newWindow(() => desktop.spawn('kcalc'));
    await desktop.newWindow(() => desktop.spawn(`kate -n ${home}/Documents/Weekend.txt`));
    await page.locator('.m-nav').getByRole('button', { name: 'Open apps' }).click();
    await page.waitForTimeout(1000);
    await save(page, 'phone-apps');
  });
});
