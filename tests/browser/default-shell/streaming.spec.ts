// Settings → Streaming: how windows and sound are sent to this browser.

import type { Page } from '@playwright/test';
import { expect, test } from '../support/test.ts';

test.beforeEach(({ desktop }) => desktop.openSettings('streaming'));

/** Whether the browser decodes HEVC as the page sets its decoder up (codecs.ts). */
const decodesHevc = (page: Page) => page.evaluate(() => VideoDecoder.isConfigSupported({ codec: 'hev1.1.6.L153.B0', optimizeForLatency: true })
  .then((r) => r.supported === true, () => false));

const kept = () => JSON.parse(localStorage.getItem('webde.stream') ?? '{}');

test('shows live numbers, and keeps the quality picked', async ({ desktop: { page, settings } }) => {
  await expect(settings.section).toHaveText('Streaming');
  await expect(settings.window.locator('.set-live .k-stat')).toHaveCount(5);
  const low = settings.card('stream.own.quality', 'low');
  await low.click();
  await expect(low).toBeChecked();
  await expect.poll(() => page.evaluate(kept)).toMatchObject({ quality: 'low' });
});

test('the video codec is kept and told to the session; a browser that can’t decode HEVC says so', async ({ desktop: { page, settings } }) => {
  await settings.unfold('Motion and video');
  const codec = settings.setting('stream.own.codec');
  const note = codec.getByText('This browser can’t decode HEVC');
  await codec.getByRole('tab', { name: 'HEVC' }).click();
  await expect.poll(() => page.evaluate(kept)).toMatchObject({ codec: 'hevc' });
  await expect.poll(() => page.evaluate(() => (webde.manager.active as any).net?.prefs?.codec)).toBe('hevc');
  // (The test browser decodes HEVC only with the GPU's help: see hevc.spec.ts.)
  if (await decodesHevc(page)) await expect(note).toBeHidden();
  else await expect(note).toBeVisible();
  await codec.getByRole('tab', { name: 'H.264' }).click();
  await expect(note).toBeHidden();
  await expect.poll(() => page.evaluate(() => (webde.manager.active as any).net?.prefs?.codec)).toBe('h264');
});

test('the video encoder is kept and told to the session', async ({ desktop: { page, settings } }) => {
  await settings.unfold('Motion and video');
  const encoder = settings.setting('stream.own.video');
  await expect(encoder.getByRole('tab')).toHaveText(['Automatic', 'VAAPI', 'Vulkan', 'Software', 'Off']);
  await encoder.getByRole('tab', { name: 'Vulkan' }).click();
  await expect.poll(() => page.evaluate(kept)).toMatchObject({ video: 'vulkan' });
  await expect.poll(() => page.evaluate(() => (webde.manager.active as any).net?.prefs?.video)).toBe('vulkan');
});

test('the encoder in use shows by its setting, in the statistics and over games', async ({ desktop: { page, settings } }) => {
  await settings.unfold('Motion and video');
  const note = settings.setting('stream.own.video').locator('.set-note');
  await expect(note).toContainText('No video is being sent');
  // As the session and the worker would say it while a game runs.
  await page.evaluate(() => {
    const session = webde.manager.active as any;
    const said = session.onMessage.bind(session);
    session.onMessage = (m: any) => said(m.t === 'net' ? { ...m, encoder: 'x264' } : m);
    Object.defineProperty(session, 'stats', { get: () => ({ fps: 60, kbps: 900, video: true, hevc: false, decodeMs: 1 }), set: () => {} });
  });
  await expect(note).toHaveText('In use now: software.');
  await expect(settings.window.locator('.set-live')).toContainText('H.264 (software)');
  await page.keyboard.press('Meta+KeyG');
  await expect(page.locator('.game-figures')).toContainText('H.264 (software)');
});

test('what slows the session down shows where it’s looked for', async ({ desktop }) => {
  const { page, settings } = desktop;
  const line = settings.window.locator('.set-now');
  await expect(line).toContainText('No recent slowdowns');
  // As the session would say it, with every `net` message.
  const say = (slow: object) => page.evaluate((slow) => {
    const session = webde.manager.active as any;
    session.said ??= session.onMessage.bind(session);
    session.onMessage = (m: any) => session.said(m.t === 'net' ? { ...m, slow } : m);
  }, slow);
  await say({ cause: 'gpu', sure: true, window: null, ago: 0 });
  await expect(line.locator('.k-notice')).toContainText('The GPU is at its limit');
  await expect(desktop.bar.locator('.quick-btn')).toHaveAttribute('title', /The GPU is at its limit/);
  await desktop.openQuickSettings();
  await expect(desktop.quickSettings.locator('.k-notice')).toContainText('The GPU is at its limit');

  // The status widget, on the bar, and the desktop's.
  await page.evaluate(() => webde.shell.update((config) => {
    config.bars[0].widgets.push({ id: 'status', type: 'status' });
    config.desktop.widgets = [{ id: 'stats', type: 'stats', x: 20, y: 20 }];
    return config;
  }));
  await expect(page.locator('[data-widget=stats]')).toContainText('GPU');
  await desktop.bar.locator('.status-btn').click();
  await expect(page.locator('.status-menu .k-notice')).toContainText('The GPU is at its limit');
  await desktop.openQuickSettings();

  await say({ cause: 'app', sure: false, window: null, ago: 1 });
  await expect(desktop.quickSettings.locator('.k-notice')).toContainText('The app is drawing slowly (probably)');

  await say({ cause: 'network', sure: true, window: null, ago: 150 });
  await expect(desktop.quickSettings.locator('.k-notice')).toBeHidden();
  await expect(line).toContainText('Last slowdown 2 minutes ago: the connection was slow.');
});

test('the resolution makes apps send fewer pixels, at the same size', async ({ desktop }) => {
  const { page, settings } = desktop;
  const app = await desktop.openTerminal(), canvas = app.frame.locator('canvas').first();
  // (Not getBoundingClientRect, which the opening animation changes.)
  const size = () => canvas.evaluate((c: HTMLCanvasElement) => [c.offsetWidth, c.offsetHeight]);
  const pixels = () => canvas.evaluate((c: HTMLCanvasElement) => c.width / c.offsetWidth);
  await expect.poll(pixels).toBeCloseTo(1, 1);
  const before = await size();

  const slider = settings.setting('stream.own.resolution').getByRole('slider');
  await slider.fill('25');
  await slider.dispatchEvent('pointerup');
  await expect.poll(pixels).toBeCloseTo(0.25, 1);
  // (Apps still draw at 1×: they get smaller scales wrong.)
  expect(await size()).toEqual(before);
  await expect(page.locator('.set-resolution .k-weak')).toHaveText(/^320 × /);

  await slider.fill('100');
  await slider.dispatchEvent('pointerup');
  await expect.poll(pixels).toBeCloseTo(1, 1);
});

test('sound is compressed, unless its quality says not to', async ({ desktop }) => {
  const { page, settings } = desktop;
  // (It says so in its first message, just after connecting.)
  await expect.poll(() => page.evaluate(() => webde.manager.active!.audioAvailable), 'the session has sound (is PipeWire or PulseAudio running?)').toBe(true);
  // Count what comes and what the browser's decoder makes of it.
  await page.evaluate(() => {
    const player = (webde.manager.active as any).player, counts = { opus: 0, uncompressed: 0, decoded: 0 };
    const push = player.push.bind(player), decoded = player.decoded.bind(player);
    player.push = (data: ArrayBuffer) => { counts[new Uint8Array(data, 0, 1)[0] === 8 ? 'opus' : 'uncompressed']++; push(data); };
    player.decoded = (sound: AudioData) => { counts.decoded++; decoded(sound); };
    Object.assign(window, { counts });
    webde.manager.active!.startAudio();
  });
  const counts = () => page.evaluate(() => (window as any).counts as Record<'opus' | 'uncompressed' | 'decoded', number>);
  // Short, with no volume set, and never moved to the user's speakers (see
  // tests/wire/session/test_sound.py).
  await desktop.spawn('head -c 1536000 /dev/urandom | timeout 9 pacat --rate=48000 --channels=2 --format=s16le --property=node.dont-reconnect=true');
  await expect.poll(async () => (await counts()).decoded, { timeout: 15_000 }).toBeGreaterThan(20);
  expect((await counts()).uncompressed).toBe(0);

  await settings.card('stream.own.sound', 'uncompressed').click();
  await expect.poll(async () => (await counts()).uncompressed).toBeGreaterThan(10);
  expect(await page.evaluate(kept)).toMatchObject({ sound: 'uncompressed' });

  await settings.card('stream.own.sound', 'high').click();
  const before = (await counts()).opus;
  await expect.poll(async () => (await counts()).opus).toBeGreaterThan(before + 10);
});

test('games and full screen can have a quality of their own', async ({ desktop: { page, settings } }) => {
  const used = () => page.evaluate(() => webde.manager.active!.net?.prefs);
  await expect.poll(used).toMatchObject({ quality: 'auto', games_quality: 'same' });
  await settings.setting('stream.own.games_quality').getByRole('combobox').selectOption('high');
  await expect.poll(used).toMatchObject({ quality: 'auto', games_quality: 'high' });
});

test('what games are streamed with is as everything else until changed', async ({ desktop: { page, settings } }) => {
  const used = () => page.evaluate(() => (webde.manager.active!.net as any)?.games);
  const fps = settings.setting('stream.games.max_fps'), codec = settings.setting('stream.games.codec');
  await expect(fps.getByRole('slider')).toHaveAttribute('aria-valuetext', '60 fps');
  await expect(fps.getByRole('button', { name: 'Reset' })).toBeHidden();
  await fps.getByRole('slider').press('ArrowRight');
  await codec.getByRole('tab', { name: 'H.264' }).click();
  await expect.poll(used).toMatchObject({ max_fps: 90, codec: 'h264', max_kbps: null, resolution: null });
  expect(await page.evaluate(() => webde.manager.active!.net?.prefs?.max_fps), 'everything else').toBe(60);

  await fps.getByRole('button', { name: 'Reset' }).click();
  await expect.poll(used).toMatchObject({ max_fps: null, codec: 'h264' });
  await settings.setting('stream.games.reset').getByRole('button').click();
  await expect.poll(used).toMatchObject({ codec: null });
});

test('sharp upscaling is on until it’s switched off here', async ({ desktop: { page, settings } }) => {
  const toggle = settings.setting('stream.own.sharp_upscaling').getByRole('switch');
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect.poll(() => page.evaluate(() => (webde.manager.active!.net?.prefs as any)?.sharp_upscaling)).toBe(false);
});

test('Lossless, chosen when there was one, is Best now', async ({ desktop }) => {
  const { page, settings } = desktop;
  await page.evaluate(() => localStorage.setItem('webde.stream', JSON.stringify({ quality: 'lossless' })));
  await desktop.reload();
  await desktop.openSettings('streaming');
  await expect(settings.card('stream.own.quality', 'best')).toBeChecked();
  await expect.poll(() => page.evaluate(() => webde.manager.active!.net?.prefs?.quality)).toBe('best');
});
