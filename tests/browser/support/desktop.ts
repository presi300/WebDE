// The default shell as a test uses it: where its parts are, and the state of
// its windows. Tests find things as a person does, by role and name, where
// they can; what several need is here.

import { expect, type Locator, type Page } from '@playwright/test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { chat, manager, Win } from '../../../web/packages/client/src/index.ts';
import { ROOT, type WebDE } from './webde.ts';

declare global {
  /** The shell's own objects, for use inside `page.evaluate`. */
  const webde: {
    manager: typeof manager;
    chat: typeof chat;
    shell: { get(): any; update(change: (config: any) => any): void };
    openSettings(section?: string, setting?: string): void;
    saver: { phase: 'off' | 'on' | 'leaving'; start(): Promise<void> };
    /** Start an app as the launcher does (asking first if it's open elsewhere). */
    launch(session: unknown, cmd: string, name?: string, icon?: string): Promise<boolean>;
  };
}

export class Desktop {
  readonly bar: Locator;
  readonly launcher: Locator;
  readonly launcherSearch: Locator;
  readonly quickSettings: Locator;
  /** The menu that's open: an app's, a window's, the desktop's. */
  readonly menu: Locator;
  readonly dialog: Locator;
  /** The session picker, of a tab showing no session. */
  readonly picker: Locator;
  readonly settings: Settings;

  constructor(readonly page: Page, readonly webde: WebDE) {
    this.bar = page.locator('.bar');
    this.launcher = page.locator('.app-menu');
    this.launcherSearch = this.launcher.getByRole('searchbox');
    this.quickSettings = page.locator('.quick-popover');
    this.menu = page.locator('.k-context-menu');
    this.dialog = page.getByRole('dialog');
    this.picker = page.locator('.picker');
    this.settings = new Settings(page);
  }

  /** Wait until the desktop is there and connected to its session. */
  async waitConnected() {
    await expect(this.bar.locator('.quick-btn .k-dot-ok')).toBeVisible({ timeout: 30_000 });
  }

  /** A new tab offers the sessions: start a new one, and wait for it. */
  async newSession() {
    await this.picker.getByRole('button', { name: 'New session' }).click();
    await this.waitConnected();
  }

  async reload() {
    await this.page.reload();
    await this.waitConnected();
  }

  async openLauncher() {
    await this.page.keyboard.press('Alt+F1');
    await expect(this.launcherSearch).toBeFocused();
  }

  async openQuickSettings() {
    await this.bar.locator('.quick-btn').click();
    await expect(this.quickSettings).toBeVisible();
  }

  async openSettings(section?: string, setting?: string) {
    await this.page.evaluate(([section, setting]) => webde.openSettings(section, setting), [section, setting]);
    await expect(this.settings.window).toBeVisible();
  }

  /** Right-click something and wait for its menu. */
  async openMenu(of: Locator, position?: { x: number; y: number }) {
    await of.click({ button: 'right', position });
    await expect(this.menu).toBeVisible();
  }

  /** An item of the open menu (some have a tick: they're checkboxes). */
  menuItem(name: string | RegExp) {
    return this.menu.getByRole('menuitem', { name }).or(this.menu.getByRole('menuitemcheckbox', { name }));
  }

  async chooseFromMenu(name: string | RegExp) {
    await this.menuItem(name).click();
  }

  /** An empty spot of the desktop. */
  get wallpaper() { return this.page.locator('.desktop-bg'); }

  taskIcon(name: string | RegExp) { return this.bar.locator('.task-icons').getByRole('button', { name }); }

  /** Press on something and drag it to a point, as a person would: with
   * moves in between. `hold` leaves the button pressed. */
  async drag(from: Locator, to: { x: number; y: number }, { hold = false } = {}) {
    const { mouse } = this.page;
    await from.hover();
    await mouse.down();
    await mouse.move(to.x, to.y, { steps: 10 });
    if (!hold) await mouse.up();
  }

  // -- apps and their windows

  /** Run a command in the session. */
  async spawn(command: string) {
    await this.page.evaluate((command) => webde.manager.active!.spawn(command), command);
  }

  /** Wait until apps it starts can use X11. (Xwayland takes a moment after a
   * session starts.) */
  async waitForX11() {
    const file = `${this.webde.folder}/display`;
    await expect.poll(async () => {
      await this.spawn(`echo "$DISPLAY" > ${file}`);
      return existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
    }, { message: 'Xwayland to be ready', timeout: 15_000 }).not.toBe('');
  }

  /** Run something that opens a window; that window. */
  async newWindow(open: () => Promise<unknown>): Promise<AppWindow> {
    const before = await this.windowIds();
    await open();
    let opened: number[] = [];
    await expect.poll(async () => {
      opened = (await this.windowIds()).filter((id) => !before.includes(id));
      return opened.length;
    }, { message: 'a new window', timeout: 20_000 }).toBeGreaterThan(0);
    const window = new AppWindow(this.page, opened[0]);
    await window.waitDrawn();
    return window;
  }

  /** Open a terminal, the simplest ordinary app. */
  openTerminal() { return this.newWindow(() => this.spawn('foot')); }

  /** A half see-through window with solid text that keeps scrolling, as a
   * page in a browser with a see-through frame: `columns` of numbers, four
   * characters each. */
  openScrolling({ columns, options = '' }: { columns: number; options?: string }) {
    const script = `BEGIN { for (i = 0; i < 2000; i++) { for (r = 0; r < 50; r++) { s = "\\033[44m"; for (c = 0; c < ${columns}; c++) s = s (i * r + c) % 900 + 100 " "; print s "\\033[0m" } fflush(); system("sleep 0.03") } }`;
    const file = `${this.webde.folder}/scroll.awk`;
    writeFileSync(file, script);
    return this.newWindow(() => this.spawn(`foot --override=colors-dark.alpha=0.5 --override=colors.alpha=0.5 ${options} awk -f ${file}`));
  }

  /** The apps' windows (not the shell's own, such as Settings), dialogs
   * included, oldest first. */
  windowIds() {
    return this.page.evaluate(() => [...webde.manager.active!.wins.values()].filter((w) => w.kind === 'toplevel').map((w) => w.id).sort((a, b) => a - b));
  }

  /** The app window with that title, once it's there and has drawn. */
  async window(title: string): Promise<AppWindow> {
    const find = () => this.page.evaluate((title) => [...webde.manager.active!.wins.values()].find((w) => w.title === title)?.id, title);
    await expect.poll(find, { message: `a window called “${title}”`, timeout: 15_000 }).toBeDefined();
    const window = new AppWindow(this.page, (await find())!);
    await window.waitDrawn();
    return window;
  }

  focusedId() { return this.page.evaluate(() => webde.manager.active!.focusedId); }

  /** Start tests/apps/protocols.py; what it does is listed in that file. */
  async startTestApp(what: string): Promise<TestApp> {
    const app = new TestApp(this, `${this.webde.folder}/${what}`);
    await this.spawn(`python3 ${ROOT}/tests/apps/protocols.py ${app.folder} ${what}`);
    await app.waitLog('ready');
    return app;
  }

  /** Start tests/apps/probe.py, a GTK app; its commands are listed there. */
  async startProbe(title: string, backend: 'wayland' | 'x11' = 'wayland'): Promise<TestApp> {
    const app = new TestApp(this, `${this.webde.folder}/${title}`);
    await this.spawn(`env GDK_BACKEND=${backend} python3 ${ROOT}/tests/apps/probe.py ${app.folder} ${title}`);
    await app.waitLog('ready');
    return app;
  }

  /** Wait until an app has made a file with something in it; what's in it. */
  async waitFile(path: string): Promise<string> {
    const read = () => existsSync(path) ? readFileSync(path, 'utf8') : null;
    await expect.poll(read, { message: `${path} to be written`, timeout: 15_000 }).not.toBeNull();
    return read()!;
  }
}

/** An app's window: its frame on the page, and what the shell knows of it. */
export class AppWindow {
  readonly frame: Locator;
  readonly titleBar: Locator;

  constructor(private readonly page: Page, readonly id: number) {
    this.frame = page.locator(`.window[data-id="${id}"]`);
    this.titleBar = this.frame.locator('.k-titlebar');
  }

  /** What the shell knows of it now, or null once it has closed. */
  state(): Promise<Partial<Win> | null> {
    return this.page.evaluate((id) => {
      const w = webde.manager.active!.wins.get(id);
      if (!w) return null;
      const { surface, ...plain } = w;
      return plain;
    }, this.id);
  }

  /** Wait until it's like that: `await window.expect({ minimized: true })`. */
  async expect(state: Partial<Win>, message?: string) {
    await expect.poll(() => this.state(), { message }).toMatchObject(state);
  }

  async waitDrawn() {
    await expect.poll(async () => (await this.state())?.geo, { message: 'the window to draw something', timeout: 20_000 }).toBeTruthy();
  }

  async waitClosed() {
    await expect.poll(() => this.state(), { message: 'the window to close' }).toBeNull();
  }

  focus() { return this.page.evaluate((id) => webde.manager.active!.focus(id), this.id); }

  minimize(minimized = true) {
    return this.page.evaluate(([id, on]) => webde.manager.active!.minimize(webde.manager.active!.wins.get(id as number)!, on as boolean), [this.id, minimized]);
  }

  /** Put it somewhere, as dragging it would. */
  place(x: number, y: number) {
    return this.page.evaluate(([id, x, y]) => {
      const session = webde.manager.active!, w = session.wins.get(id)!;
      Object.assign(w, { x, y });
      session.layout(w);
    }, [this.id, x, y]);
  }
}

/** A test app: it takes commands from a FIFO and logs what happens to it. */
export class TestApp {
  constructor(private readonly desktop: Desktop, readonly folder: string) {}

  do(command: string) { writeFileSync(`${this.folder}/ctl`, `${command}\n`); }

  log(): string[] {
    const file = `${this.folder}/log`;
    return existsSync(file) ? readFileSync(file, 'utf8').split('\n').slice(0, -1) : [];
  }

  /** Wait for a line of its log that starts so. */
  async waitLog(line: string) {
    await expect.poll(() => this.log().some((logged) => logged.startsWith(line)), { message: `“${line}” in the app's log`, timeout: 15_000 }).toBe(true);
  }

  /** End it, as a crash or `kill` would. */
  stop() { return this.desktop.spawn(`pkill -f ${this.folder}`); }
}

/** The Settings window. */
export class Settings {
  readonly window: Locator;
  readonly search: Locator;
  readonly body: Locator;
  readonly saveBar: Locator;
  /** The setting that was linked to, marked. */
  readonly target: Locator;

  constructor(private readonly page: Page) {
    this.window = page.locator('.settings');
    this.search = this.window.locator('.settings-nav').getByRole('searchbox');
    this.body = this.window.locator('.settings-body');
    this.saveBar = this.window.locator('.settings-save');
    this.target = this.window.locator('.k-target');
  }

  /** A setting, by its id in the code: "theme.mode". */
  setting(id: string) { return this.window.locator(`[data-setting="${id}"]`); }

  /** The ids of the settings that show. */
  shown() { return this.body.locator('[data-setting]').evaluateAll((all) => all.map((e) => (e as HTMLElement).dataset.setting!)); }

  sections() { return this.window.locator('.settings-nav .k-nav-item'); }

  get section() { return this.window.locator('.settings-nav .k-nav-item.k-on'); }

  async openSection(name: string) {
    await this.sections().filter({ hasText: name }).click();
    await expect(this.section).toHaveText(name);
  }

  /** Show a group's rarely changed settings, by what they're called together. */
  unfold(name: string) { return this.window.locator('.k-fold-toggle[aria-expanded=false]').filter({ hasText: name }).click(); }

  /** Choose one of a setting's cards or pictures, by its value or text. */
  card(setting: string, value: string) { return this.setting(setting).locator(`[role=radio][data-value="${value}"]`); }

  async close() {
    await this.page.locator('.window', { has: this.window }).getByRole('button', { name: 'Close' }).first().click();
    await expect(this.window).toBeHidden();
  }
}
