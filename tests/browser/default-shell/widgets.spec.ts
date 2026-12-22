// Widgets on the desktop: adding, moving, setting up and removing them, and
// what the less simple ones do. (Over games: games.spec.ts.)

import type { Page } from '@playwright/test';
import { expect, test } from '../support/test.ts';
import type { Desktop } from '../support/desktop.ts';

const picker = (page: Page) => page.getByRole('dialog', { name: 'Add widgets' });
/** Wait until the server has the widgets as they are (settings are saved a moment
 * after they change). */
const saved = (page: Page) => expect.poll(() => page.evaluate(async () => {
  const { user } = await (await fetch('/api/shell')).json();
  // (In whatever order the server writes them.)
  const plain = (v: any): any => (Array.isArray(v) ? v.map(plain) : v && typeof v === 'object' ? Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => [k, plain(v[k])]) : v);
  return JSON.stringify(plain(user?.desktop?.widgets)) === JSON.stringify(plain(webde.shell.get().desktop.widgets));
}), 'the widgets are saved').toBe(true);
const kept = (page: Page) => page.evaluate(() => webde.shell.get().desktop.widgets as any[]);

/** Add one through the picker, as large as asked; its frame. */
async function add(desktop: Desktop, name: string, size?: string) {
  const { page } = desktop;
  await desktop.openMenu(desktop.wallpaper, { x: 1200, y: 640 });
  await desktop.chooseFromMenu('Add widgets…');
  await picker(page).getByRole('radio', { name: new RegExp(`^${name}`) }).click();
  if (size) await picker(page).getByRole('tab', { name: size }).click();
  await picker(page).getByRole('button', { name: 'Add to desktop' }).click();
  await expect(picker(page)).toBeHidden();
  const { id } = (await kept(page)).at(-1);
  return page.locator(`[data-widget="${id}"]`);
}

async function openSettings(page: Page, widget: ReturnType<Page['locator']>, name: string) {
  await widget.hover();
  await widget.getByRole('button', { name: `${name} settings` }).click();
  const settings = page.getByRole('dialog', { name: `${name} settings` });
  await expect(settings).toBeVisible();
  return settings;
}

test('every kind of widget is offered, found by a word, and added where there’s room', async ({ desktop }) => {
  const { page } = desktop;
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await desktop.openMenu(desktop.wallpaper, { x: 700, y: 500 });
  await desktop.chooseFromMenu('Add widgets…');
  await expect(picker(page).getByRole('radio')).toHaveCount(9);
  await picker(page).getByRole('searchbox').fill('fps');
  await expect(picker(page).getByRole('radio')).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(page.locator('.kind-stats')).toContainText('fps');

  for (const name of ['Calendar', 'System', 'Storage', 'Now playing', 'Note', 'Timer']) await add(desktop, name);
  await expect(page.locator('.widget-board .k-panel.kind-storage')).toContainText(' of ');
  await expect(page.locator('.widget-board .kind-system')).toContainText('CPU');
  await expect(page.locator('.widget-board .kind-media')).toContainText('Nothing playing');
  const boxes = await Promise.all((await page.locator('.widget-frame').all()).map((w) => w.boundingBox()));
  const over = boxes.some((a, i) => boxes.some((b, j) => i < j && a!.x < b!.x + b!.width && b!.x < a!.x + a!.width && a!.y < b!.y + b!.height && b!.y < a!.y + a!.height));
  expect(over, 'one covers another').toBe(false);
  expect(errors).toEqual([]);
});

test('a widget is dragged, moved with the keys, and removed', async ({ desktop }) => {
  const { page } = desktop;
  const note = await add(desktop, 'Note', 'Small');
  const before = (await note.boundingBox())!;
  // By its edge: what's written in it is selected, not dragged.
  await page.mouse.move(before.x + 5, before.y + 5);
  await page.mouse.down();
  await page.mouse.move(before.x + 405, before.y + 205, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => { const b = (await note.boundingBox())!; return [Math.round(b.x - before.x), Math.round(b.y - before.y)]; }).toEqual([400, 200]);
  await note.focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => Math.round((await note.boundingBox())!.x - before.x)).toBe(408);
  await saved(page);
  await desktop.reload();
  await expect.poll(async () => Math.round((await note.boundingBox())!.x - before.x), { message: 'it stays there' }).toBe(408);

  await desktop.openMenu(note, { x: 5, y: 5 });
  await desktop.chooseFromMenu('Remove widget');
  await expect(note).toHaveCount(0);
});

test('the clock’s face, and other places’ times', async ({ desktop }) => {
  const { page } = desktop;
  const clock = page.locator('.widget-frame.frame-clock');
  await expect(clock).toHaveText(/\d:\d\d/);
  const settings = await openSettings(page, clock, 'Clock');
  await settings.getByRole('radio', { name: /Analog/ }).click();
  await expect(clock.locator('.w-dial')).toBeVisible();
  await settings.getByRole('radio', { name: /World/ }).click();
  await settings.getByRole('combobox', { name: 'Add a place' }).fill('tokyo');
  await page.keyboard.press('Enter');
  await expect(clock.locator('.w-world li')).toContainText('Tokyo');
  await expect(clock.locator('.w-world li')).toContainText(/ahead|behind|same time/);
  await settings.getByRole('tab', { name: 'Small' }).click();
  await expect(clock.locator('.widget')).toHaveClass(/size-S/);
});

test('a note keeps what’s written, also as a checklist', async ({ desktop }) => {
  const { page } = desktop;
  const note = await add(desktop, 'Note');
  await note.getByRole('textbox').fill('Milk\nBread');
  const settings = await openSettings(page, note, 'Note');
  await settings.getByRole('switch', { name: 'Checklist' }).click();
  await page.keyboard.press('Escape');
  await expect(note.getByRole('checkbox')).toHaveCount(2);
  await note.getByRole('checkbox', { name: 'Milk' }).check();
  await note.getByRole('textbox', { name: 'Item 2' }).press('Enter');
  await page.keyboard.type('Eggs');
  await expect.poll(async () => (await kept(page)).at(-1).props.text).toBe('[x] Milk\nBread\nEggs');
  await saved(page);
  await desktop.reload();
  await expect(note.getByRole('checkbox', { name: 'Milk' })).toBeChecked();
});

test('a timer counts down, waits, and says when it’s over', async ({ desktop }) => {
  const { page } = desktop;
  const timer = await add(desktop, 'Timer');
  await timer.getByRole('button', { name: '5', exact: true }).click();
  await timer.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(timer.getByRole('timer')).toContainText(/4:[45]/);
  await timer.getByRole('button', { name: 'Pause' }).click();
  await expect(timer).toContainText('Paused');
  // (Five minutes are a long time for a test: nearly over.)
  await page.evaluate(() => webde.shell.update((c) => { const w = c.desktop.widgets.at(-1); w.props = { ...w.props, left: undefined, endsAt: Date.now() + 1500 }; return c; }));
  await expect(page.locator('.toasts')).toContainText('Time’s up: Focus, 5 minutes');
  await timer.getByRole('button', { name: 'Dismiss' }).click();
  await expect(timer.getByRole('timer')).toContainText('5:00');
});

test.describe('the weather', () => {
  test.use({ expectedErrors: [/ERR_FAILED .*open-meteo/] });

  test('asks for nothing until a place is picked', async ({ desktop }) => {
    const { page } = desktop;
    const asked: URL[] = [];
    let reachable = true;
    const day = Math.floor(Date.now() / 86_400_000) * 86_400, hour = Math.floor(Date.now() / 3_600_000) * 3600;
    await page.route(/open-meteo\.com/, async (route) => {
      const url = new URL(route.request().url());
      asked.push(url);
      if (!reachable) return route.abort();
      await route.fulfill({
        headers: { 'access-control-allow-origin': '*' },
        json: url.hostname.startsWith('geocoding')
          ? { results: [{ name: 'Lisbon', admin1: 'Lisboa', country: 'Portugal', latitude: 38.71667, longitude: -9.13333 }] }
          : {
            timezone: 'Europe/Lisbon', current: { temperature_2m: 18.2, apparent_temperature: 16, weather_code: 2, wind_speed_10m: 14, is_day: 1 },
            hourly: { time: [...Array(48)].map((_, i) => hour + i * 3600), temperature_2m: Array(48).fill(17), weather_code: Array(48).fill(3), precipitation_probability: Array(48).fill(0), is_day: Array(48).fill(1) },
            daily: { time: [...Array(6)].map((_, i) => day + i * 86_400), weather_code: Array(6).fill(61), temperature_2m_max: Array(6).fill(18), temperature_2m_min: Array(6).fill(9) },
          },
      });
    });
    const weather = await add(desktop, 'Weather', 'Large');
    await expect(weather).toContainText('Where’s the weather for?');
    expect(asked).toEqual([]);

    await weather.getByRole('button', { name: 'Choose a place' }).click();
    const settings = page.getByRole('dialog', { name: 'Weather settings' });
    await settings.getByRole('combobox', { name: 'Place' }).fill('Lisb');
    await settings.getByRole('option', { name: /Lisbon/ }).click();
    await expect(weather).toContainText('18°');
    await expect(weather).toContainText('Partly cloudy');
    expect(asked.at(-1)!.searchParams.get('latitude'), 'about a kilometre, no closer').toBe('38.72');
    await settings.getByRole('tab', { name: '°F' }).click();
    await expect(weather).toContainText('65°');

    // Out of reach: the last forecast stays, and it says so.
    reachable = false;
    await page.evaluate(() => { const kept = JSON.parse(localStorage.getItem('webde.weather')!); for (const f of Object.values<any>(kept)) f.got -= 3_600_000; localStorage.setItem('webde.weather', JSON.stringify(kept)); });
    await saved(page);
    await desktop.reload();
    await expect(weather).toContainText('Can’t reach the weather service');
    await expect(weather).toContainText('65°');
    reachable = true;
    await weather.getByRole('button', { name: 'Try now' }).click();
    await expect(weather).not.toContainText('Can’t reach');
  });
});

test('a widget this version doesn’t know says so, and can be removed', async ({ desktop }) => {
  const { page } = desktop;
  await page.evaluate(() => webde.shell.update((c) => { c.desktop.widgets.push({ id: 'later', type: 'aquarium', x: 40, y: 40 }); return c; }));
  const later = page.locator('[data-widget=later]');
  await expect(later).toContainText('no widget “aquarium”');
  await later.hover();
  await later.getByRole('button', { name: /^Remove/ }).click();
  await expect(later).toHaveCount(0);
});
