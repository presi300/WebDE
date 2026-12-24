// The user's own shaders as wallpapers: adding and changing one, what's wrong
// with it, the moment it stands still at, and one that stops the browser's
// graphics.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { difference, picture } from '../support/backdrop.ts';
import type { Desktop } from '../support/desktop.ts';
import { expect, test } from '../support/test.ts';

/** Redder by the second, for ten seconds. */
const CODE = `// Getting red.
void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = fragCoord / iResolution.xy;
  fragColor = vec4(fract(iTime / 10.0), uv.x * 0.2, 0.3, 1.0);
}`;
const VALUE = 'shader:file/Getting red.glsl';

const dialog = (page: Page) => page.locator('.shader-editor');
const code = (page: Page) => dialog(page).getByRole('textbox', { name: 'Code' });
const says = (page: Page) => dialog(page).locator('#shader-says');
const button = (page: Page, name: string) => dialog(page).getByRole('button', { name, exact: true });
/** How red the picture is, 0 to 255. */
const red = async (page: Page) => Number((await picture(page)).split(',')[0]);

async function add(desktop: Desktop, page: Page, text = CODE) {
  await desktop.settings.setting('theme.wallpaper').getByRole('button', { name: 'Add a shader…' }).click();
  await dialog(page).getByRole('textbox', { name: 'Name' }).fill('Getting red');
  await code(page).fill(text);
}

async function added(desktop: Desktop, page: Page) {
  await add(desktop, page);
  await expect(says(page)).toHaveText('The shader works.');
  await button(page, 'Add').click();
  await expect(dialog(page)).toBeHidden();
  await expect(desktop.settings.card('theme.wallpaper', VALUE)).toBeChecked();
  await expect(desktop.wallpaper, 'it’s behind the desktop').toHaveCSS('background-image', 'none');
}

test.beforeEach(({ desktop }) => desktop.openSettings('appearance'));

test('one is pasted, tested and used, and there after a reload', async ({ desktop, page, webde: server }) => {
  await add(desktop, page);
  await expect(dialog(page).locator('.k-code-type').first()).toHaveText('void');
  await expect(dialog(page).locator('.k-code-comment')).toHaveText('// Getting red.');
  await expect(dialog(page).locator('.k-code-name').first()).toHaveText('iResolution');
  await expect(says(page)).toHaveText('The shader works.');
  await expect(dialog(page)).toContainText(/(Light|Fine|Heavy|Too slow): .* ms per frame/);
  await button(page, 'Add').click();

  const card = desktop.settings.card('theme.wallpaper', VALUE);
  await expect(card).toBeChecked();
  await expect(card).toContainText('Your shader');
  await expect(desktop.wallpaper).toHaveCSS('background-image', 'none');
  expect(server.read('share/webde/shaders/Getting red.glsl')).toBe(CODE);
  const before = await picture(page);
  await expect.poll(() => server.read('config/shell.json')).toContain(VALUE);
  await desktop.reload();
  await expect(desktop.wallpaper).toHaveCSS('background-image', 'none');
  expect(difference(await picture(page), before)).toBeLessThan(1);
});

test('what’s wrong with one is said, and on which line', async ({ desktop, page }) => {
  await add(desktop, page, CODE.replace('uv.x * 0.2', 'uvx * 0.2'));
  await expect(says(page)).toContainText('uvx');
  await expect(dialog(page).locator('.k-code-lines .k-on')).toHaveText('4');
  await expect(button(page, 'Add')).toBeDisabled();
  await button(page, 'Line 4').click();
  expect(await code(page).evaluate((e: HTMLTextAreaElement) => e.value.slice(e.selectionStart, e.selectionEnd))).toContain('uvx');

  await code(page).fill(CODE.replace('0.3', 'texture(iChannel0, uv).b'));
  await expect(says(page)).toContainText('iChannel0');
  await expect(button(page, 'Add')).toBeDisabled();
  await code(page).fill(CODE);
  await expect(says(page)).toHaveText('The shader works.');
  await expect(button(page, 'Add')).toBeEnabled();
});

test('one is changed, and stands still at the moment chosen', async ({ desktop, page, webde: server }) => {
  await added(desktop, page);
  await desktop.settings.card('theme.wallpaper', VALUE).press('F2');
  await expect(code(page)).toHaveValue(CODE);
  await expect(says(page)).toHaveText('The shader works.');
  await dialog(page).getByRole('textbox', { name: 'Name' }).fill('Red');
  await dialog(page).getByRole('combobox', { name: 'Still picture' }).selectOption('at');
  await dialog(page).getByRole('slider', { name: /still picture/ }).fill('8');
  await button(page, 'Save').click();
  await expect(dialog(page)).toBeHidden();
  await expect(desktop.settings.card('theme.wallpaper', VALUE)).toContainText('Red');
  expect(server.read('share/webde/shaders/Getting red.glsl')).toContain('// WebDE: stands still at 8.0 s');
  await expect.poll(() => red(page), 'the moment chosen').toBeCloseTo(204, -1);

  await desktop.settings.setting('wallpaper.animate').getByText('On', { exact: true }).click();
  await page.evaluate(() => webde.saver.start());
  await expect.poll(async () => Math.abs(await red(page) - 204), { timeout: 20_000 }).toBeGreaterThan(20);
  await page.keyboard.press('x');
  await expect.poll(async () => {
    const now = await red(page);
    await page.waitForTimeout(500);
    return now === await red(page) && Math.abs(now - 204) < 3;
  }, { timeout: 20_000, message: 'back at it' }).toBe(true);
});

test('one put into the folder can be added', async ({ desktop, page, webde: server }) => {
  mkdirSync(`${server.folder}/share/webde/shaders`, { recursive: true });
  writeFileSync(`${server.folder}/share/webde/shaders/Dropped in.frag`, CODE);
  await desktop.settings.setting('theme.wallpaper').getByRole('button', { name: 'Add from the server…' }).click();
  await page.getByRole('dialog').getByRole('radio', { name: 'Dropped in' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Add', exact: true }).click();
  const card = desktop.settings.card('theme.wallpaper', 'shader:file/Dropped in.frag');
  await expect(card).toBeChecked();
  await expect(desktop.wallpaper).toHaveCSS('background-image', 'none');
});

test('one that stopped the browser’s graphics isn’t drawn again, unless asked', async ({ desktop, page, webde: server }) => {
  await added(desktop, page);
  await expect.poll(() => server.read('config/shell.json')).toContain(VALUE);
  // As a browser that went down while it tried the shader leaves it.
  await page.evaluate(() => {
    const kept = JSON.parse(localStorage.getItem('webde.animation')!), [key] = Object.keys(kept.took);
    localStorage.setItem('webde.animation', '{}');
    localStorage.setItem('webde.animation.trying', key);
  });
  await desktop.reload();
  await desktop.openSettings('appearance');
  const speed = desktop.settings.setting('wallpaper.speed');
  await expect(speed.getByRole('status')).toContainText('crashed this browser’s graphics');
  await expect(desktop.wallpaper, 'a plain picture instead').not.toHaveCSS('background-image', 'none');
  await speed.getByRole('button', { name: 'Test again' }).click();
  await expect(speed.getByRole('status')).toContainText('ms per frame', { timeout: 20_000 });
  await expect(desktop.wallpaper).toHaveCSS('background-image', 'none');
});

/** The colour of the middle of the picture behind the desktop. */
const colour = (page: Page) => page.locator('.backdrop-shader').evaluate((c: HTMLCanvasElement) => {
  const one = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }), g = one.getContext('2d')!;
  g.drawImage(c, c.width / 2, c.height / 2, 1, 1, 0, 0, 1, 1);
  return [...g.getImageData(0, 0, 1, 1).data.slice(0, 3)];
});
/** Within a few of it. */
const about = (page: Page, want: number[]) => expect.poll(async () => Math.max(...(await colour(page)).map((v, i) => Math.abs(v - want[i]))), { message: `about ${want}`, timeout: 20_000 }).toBeLessThan(6);

async function openFiles(page: Page, click: () => Promise<void>, files: Record<string, string | Buffer>) {
  const chooser = page.waitForEvent('filechooser');
  await click();
  await (await chooser).setFiles(Object.entries(files).map(([name, data]) => ({ name, mimeType: name.endsWith('.png') ? 'image/png' : 'text/plain', buffer: Buffer.from(data) })));
}

/** Add what's in the dialog, and use it. */
async function use(desktop: Desktop, page: Page) {
  await expect(says(page)).toHaveText('The shader works.', { timeout: 20_000 });
  await button(page, 'Add').click();
  await expect(dialog(page)).toBeHidden();
  await expect(desktop.wallpaper).toHaveCSS('background-image', 'none', { timeout: 20_000 });
}

test.describe('with a main function', () => {
  const BOOK = `#ifdef GL_ES
precision mediump float;
#endif
uniform vec2 u_resolution;
uniform vec2 u_mouse;
uniform float u_time;
float round(float x) { return floor(x + 0.5); }
void main() {
  vec2 st = gl_FragCoord.xy / u_resolution;
  gl_FragColor = vec4(round(st.x * 0.4), step(1.0, u_time), 0.2, 1.0);
}`;

  test('as in The Book of Shaders', async ({ desktop, page }) => {
    await add(desktop, page, BOOK);
    await use(desktop, page);
    await about(page, [0, 255, 51]);
  });

  test('as on GLSL Sandbox, with fwidth; and in the newer language', async ({ desktop, page }) => {
    await add(desktop, page, '#extension GL_OES_standard_derivatives : enable\nuniform float time;\nuniform vec2 resolution;\nuniform sampler2D backbuffer;\nvoid main(void) {\n  gl_FragColor = vec4(fwidth(gl_FragCoord.x), step(1.0, time), 0.0, 1.0);\n}');
    await expect(says(page)).toHaveText('The shader works.');
    await code(page).fill('#version 330 core\nout vec4 color;\nuniform float u_time;\nvoid main() { color = vec4(0.2, 0.4, min(u_time, 0.6), 1.0); }');
    await use(desktop, page);
    await about(page, [51, 102, 153]);
  });

  test('what it needs and doesn’t get is said', async ({ desktop, page }) => {
    await add(desktop, page, BOOK.replace('uniform vec2 u_mouse', 'uniform float u_speed').replace('u_time)', 'u_time * u_speed)'));
    await expect(says(page)).toHaveText('Line 5: Nothing sets “u_speed” here. Give it a value in the code.');
    await code(page).fill(BOOK.replace('0.2, 1.0', 'texture2D(u_tex0, st).b, 1.0').replace('uniform vec2 u_mouse', 'uniform sampler2D u_tex0'));
    await expect(says(page)).toContainText('needs a picture (u_tex0)');
    await code(page).fill(BOOK.replace('0.2', 'nothing'));
    await expect(says(page), 'lines are counted from its first').toContainText('Line 10');
  });
});

test.describe('in several files', () => {
  // (It looks for the ones that are missing.)
  test.use({ expectedErrors: [/404 .*\/api\/shaders\//] });
  const MAIN = '#include "lib/colours.glsl"\nvoid mainImage(out vec4 c, in vec2 p) {\n  c = vec4(warm(), 1.0);\n}';
  const COLOURS = '#include "numbers.glsl"\n\nvec3 warm() { return vec3(1.0, HALF, 0.0); }';

  test('opened together, changed, and there after a reload', async ({ desktop, page, webde: server }) => {
    await desktop.settings.setting('theme.wallpaper').getByRole('button', { name: 'Add a shader…' }).click();
    await openFiles(page, () => button(page, 'Open files…').click(), { 'colours.glsl': COLOURS, 'numbers.glsl': '#define HALF 0.5', 'warm.glsl': MAIN });
    await expect(dialog(page).getByRole('textbox', { name: 'Name' })).toHaveValue('warm');
    await expect(code(page)).toHaveValue(MAIN);
    await use(desktop, page);
    await about(page, [255, 128, 0]);
    const folder = 'share/webde/shaders/warm';
    expect(server.read(`${folder}/warm.glsl`)).toBe(MAIN);
    expect(server.read(`${folder}/lib/colours.glsl`)).toBe(COLOURS);

    const card = desktop.settings.card('theme.wallpaper', 'shader:file/warm/warm.glsl');
    await card.press('F2');
    await dialog(page).getByRole('combobox', { name: 'File' }).selectOption('lib/colours.glsl');
    await code(page).fill(COLOURS.replace('0.0', 'x'));
    await dialog(page).getByRole('combobox', { name: 'File' }).selectOption('');
    await button(page, 'lib/colours.glsl, line 3').click();
    expect(await code(page).evaluate((e: HTMLTextAreaElement) => e.value.slice(e.selectionStart, e.selectionEnd))).toContain('vec3 warm');
    await code(page).fill(COLOURS.replace('0.0', '1.0'));
    await expect(says(page)).toHaveText('The shader works.');
    await button(page, 'Save').click();
    await about(page, [255, 128, 255]);
    await expect.poll(() => server.read('config/shell.json')).toContain('warm/warm.glsl');
    await desktop.reload();
    await expect(desktop.wallpaper).toHaveCSS('background-image', 'none');
    await about(page, [255, 128, 255]);
  });

  test('a file that isn’t there is written here, or found in the folder', async ({ desktop, page, webde: server }) => {
    await add(desktop, page, MAIN);
    await expect(says(page)).toContainText('There’s no file “lib/colours.glsl”.');
    await button(page, 'create it here').click();
    await code(page).fill('#include "shared/half.glsl"\nvec3 warm() { return vec3(HALF); }');
    await expect(says(page)).toContainText('There’s no file “shared/half.glsl”.');
    await button(page, 'Cancel').click();
    await page.getByRole('dialog', { name: /Discard/ }).getByRole('button', { name: 'Discard' }).click();
    await expect(dialog(page)).toHaveCount(0); // (it's there while it fades)
    mkdirSync(`${server.folder}/share/webde/shaders/shared`, { recursive: true });
    writeFileSync(`${server.folder}/share/webde/shaders/shared/half.glsl`, '#define HALF 0.4');
    await add(desktop, page, MAIN.replace('lib/colours', 'shared/half').replace('warm()', 'vec3(HALF)'));
    await use(desktop, page);
    await about(page, [102, 102, 102]);
  });
});

test.describe('with inputs', () => {
  const pick = (page: Page, n: number) => dialog(page).getByRole('combobox', { name: `iChannel${n}` });

  test('a picture', async ({ desktop, page, webde: server }) => {
    const picture = await page.evaluate(() => {
      const c = Object.assign(document.createElement('canvas'), { width: 8, height: 8 }), g = c.getContext('2d')!;
      [g.fillStyle] = ['#ff0000']; g.fillRect(0, 0, 8, 4); // red above
      [g.fillStyle] = ['#0000ff']; g.fillRect(0, 4, 8, 4);
      return c.toDataURL('image/png').split(',')[1];
    });
    await add(desktop, page, 'void mainImage(out vec4 c, in vec2 p) {\n  c = texture(iChannel0, vec2(0.5, 0.75)) + vec4(0.0, iChannelResolution[0].x / 16.0, 0.0, 0.0);\n}');
    await expect(says(page)).toContainText('Choose what iChannel0 is');
    await openFiles(page, () => pick(page, 0).selectOption('+picture').then(() => {}), { 'two "tone".png': Buffer.from(picture, 'base64') });
    await expect(code(page)).toHaveValue(/^#iChannel0 "two {2}tone .png"\n/);
    await use(desktop, page);
    await about(page, [255, 128, 0]);
    expect(readFileSync(`${server.folder}/share/webde/shaders/Getting red/two  tone .png`).toString('base64')).toBe(picture);
    await expect.poll(() => server.read('config/shell.json')).toContain('Getting red');
    await desktop.reload();
    await about(page, [255, 128, 0]);
  });

  test('another pass, and its own last frame', async ({ desktop, page, webde: server }) => {
    // Buffer A counts frames, up to 100 of them; the shader shows how many.
    await add(desktop, page, 'void mainImage(out vec4 c, in vec2 p) {\n  c = vec4(texelFetch(iChannel0, ivec2(p), 0).r / 200.0, 0.0, 0.0, 1.0);\n}');
    await pick(page, 0).selectOption('+pass');
    await expect(dialog(page).getByRole('combobox', { name: 'File' })).toHaveValue('bufferA.glsl');
    await code(page).fill('void mainImage(out vec4 c, in vec2 p) {\n  c = iFrame == 0 ? vec4(1.0) : min(texture(iChannel0, p / iResolution.xy) + 1.0, 100.0);\n}');
    await pick(page, 0).selectOption('self');
    await expect(code(page)).toHaveValue(/^#iChannel0 "self"\n/);
    await use(desktop, page);
    await about(page, [128, 0, 0]);
    expect(server.read('share/webde/shaders/Getting red/Getting red.glsl')).toContain('#iChannel0 "bufferA.glsl"');
    await page.setViewportSize({ width: 900, height: 700 });
    await about(page, [128, 0, 0]);
  });

  test('one that grows comes back to the moment chosen', async ({ desktop, page }) => {
    // Its own last frame and a little more, for ten seconds and on.
    await add(desktop, page, '#iChannel0 "self"\nvoid mainImage(out vec4 c, in vec2 p) {\n  c = vec4(texture(iChannel0, p / iResolution.xy).r + 1.0 / 300.0, 0.0, 0.0, 1.0);\n}');
    await expect(says(page)).toHaveText('The shader works.', { timeout: 20_000 });
    await dialog(page).getByRole('combobox', { name: 'Still picture' }).selectOption('at');
    await dialog(page).getByRole('slider', { name: /still picture/ }).fill('5');
    await use(desktop, page);
    await about(page, [128, 0, 0]);
    await desktop.settings.setting('wallpaper.animate').getByText('On', { exact: true }).click();
    await page.evaluate(() => webde.saver.start());
    await expect.poll(async () => (await colour(page))[0], { timeout: 20_000 }).toBeGreaterThan(150);
    await page.keyboard.press('x');
    await about(page, [128, 0, 0]);
  });

  test('Shadertoy’s tabs as files', async ({ desktop, page }) => {
    await desktop.settings.setting('theme.wallpaper').getByRole('button', { name: 'Add a shader…' }).click();
    await openFiles(page, () => button(page, 'Open files…').click(), {
      'Common.glsl': 'const float LEVEL = 0.6;',
      'Buffer A.glsl': 'void mainImage(out vec4 c, in vec2 p) { c = vec4(LEVEL, 0.0, 0.0, 1.0); }',
      'Image.glsl': 'void mainImage(out vec4 c, in vec2 p) { c = texture(iChannel0, p / iResolution.xy) + vec4(0.0, LEVEL, 0.0, 0.0); }',
    });
    await expect(says(page)).toContainText('Choose what iChannel0 is');
    await pick(page, 0).selectOption('Buffer A.glsl');
    await use(desktop, page);
    await about(page, [153, 153, 0]);
  });
});

test.describe('the editor is a window', () => {
  const asks = (page: Page) => page.getByRole('dialog', { name: /Discard/ });

  test('other windows can be used next to it, and the code stays', async ({ desktop, page }) => {
    await add(desktop, page);
    await page.mouse.click(5, 400); // the desktop, past the window
    await expect(code(page)).toHaveValue(CODE);
    await page.evaluate(() => webde.openSettings('appearance'));
    await desktop.settings.card('theme.wallpaper', 'dusk').click();
    await desktop.settings.setting('theme.wallpaper').getByRole('button', { name: 'Add a shader…' }).click();
    await expect(dialog(page), 'the same one again').toHaveCount(1);
    await expect(code(page)).toHaveValue(CODE);
  });

  test('closed with unsaved work, it asks', async ({ desktop, page }) => {
    const close = () => page.locator('.window', { has: dialog(page) }).getByRole('button', { name: 'Close' }).first().click();
    await add(desktop, page);
    await close();
    await asks(page).getByRole('button', { name: 'Keep editing' }).click();
    await expect(code(page)).toHaveValue(CODE);
    await button(page, 'Cancel').click();
    await asks(page).getByRole('button', { name: 'Discard' }).click();
    await expect(dialog(page)).toBeHidden();

    await desktop.settings.setting('theme.wallpaper').getByRole('button', { name: 'Add a shader…' }).click();
    await expect(code(page)).toHaveValue('');
    await close();
    await expect(dialog(page), 'nothing to lose').toBeHidden();
  });
});

test('how fast it moves is kept for each', async ({ desktop, page, webde: server }) => {
  await added(desktop, page);
  const pace = desktop.settings.setting('wallpaper.pace').getByRole('slider');
  const before = await red(page);
  await pace.fill('0.1');
  // (It moves to show the change. The red's back at 0 every ten seconds.)
  await expect.poll(async () => Math.abs(await red(page) - before), { timeout: 10_000 }).toBeGreaterThan(1);
  await expect.poll(() => JSON.parse(server.read('config/shell.json') ?? '').theme.wallpapers.find((w: { value: string }) => w.value === VALUE).speed).toBe(0.1);
  await expect.poll(() => page.evaluate(() => (webde.saver as unknown as { peeking: boolean }).peeking), { timeout: 10_000 }).toBe(false);

  await desktop.settings.setting('wallpaper.animate').getByText('On', { exact: true }).click();
  const moved = async () => {
    const from = await red(page);
    await page.evaluate(() => webde.saver.start());
    await page.waitForTimeout(3000);
    const by = (await red(page) - from + 256) % 256;
    await page.mouse.click(5, 400);
    return by;
  };
  expect(await moved(), 'slowly').toBeLessThan(15);
  await desktop.settings.card('theme.wallpaper', 'dusk').click();
  await expect(desktop.settings.setting('wallpaper.pace'), 'only for animated ones').toHaveCount(0);
  await desktop.settings.card('theme.wallpaper', VALUE).click();
  await expect(pace).toHaveValue('0.1');
  await pace.fill('1');
  await expect.poll(() => page.evaluate(() => (webde.saver as unknown as { peeking: boolean }).peeking), { timeout: 10_000 }).toBe(false);
  expect(await moved(), 'as it was made').toBeGreaterThan(25);
});
