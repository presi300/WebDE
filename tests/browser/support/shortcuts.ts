// Settings → Keyboard shortcuts: its list, and the editor of one shortcut.

import { expect, type Locator } from '@playwright/test';
import type { Desktop } from './desktop.ts';

/** A shortcut as it's kept in the browser. */
export type Kept = { keys: string; action: string; [more: string]: unknown };

export class ShortcutsPage {
  readonly root: Locator;
  readonly rows: Locator;
  readonly editor: Locator;

  constructor(private readonly desktop: Desktop) {
    this.root = desktop.settings.setting('keys.shortcuts');
    this.rows = this.root.locator('.sc-row');
    this.editor = desktop.page.locator('.sc-editor');
  }

  async open() {
    await this.desktop.openSettings('shortcuts', 'keys.shortcuts');
    await expect(this.rows.first()).toBeVisible();
  }

  row(title: string) { return this.rows.filter({ has: this.desktop.page.getByText(title, { exact: true }) }); }

  /** The list as text: what each shortcut does and its keys. */
  async list(): Promise<{ keys: string; title: string; kind: string; note: string }[]> {
    return this.rows.evaluateAll((rows) => rows.map((row) => {
      const text = (part: string) => (row.querySelector(part) as HTMLElement | null)?.innerText.replace(/\s+/g, ' ').trim() ?? '';
      return { keys: text('.sc-keys'), title: text('.sc-title'), kind: text('.sc-kind'), note: text('.sc-row-note') };
    }));
  }

  /** "Add a shortcut", and the kind. */
  async add(kind: string) {
    await this.root.getByRole('button', { name: 'Add a shortcut' }).click();
    await this.desktop.page.locator('.sc-add .k-menu-item').filter({ has: this.desktop.page.locator('.k-menu-label').getByText(kind, { exact: true }) }).click();
    await expect(this.editor).toBeVisible();
  }

  async edit(title: string) {
    await this.row(title).click();
    await expect(this.editor).toBeVisible();
  }

  /** Give the editor's first field for keys (or another) the keys pressed. */
  async record(keys: string, field = 0) {
    await this.editor.locator('.k-keyfield').nth(field).click();
    await this.desktop.page.keyboard.press(keys);
  }

  /** How the keys read in one of the editor's fields: "Ctrl Alt T". */
  recorded(field = 0) {
    return this.editor.locator('.k-keyfield').nth(field).innerText().then((text) => text.replace(/\s+/g, ' ').trim());
  }

  /** Press one of the editor's buttons that close it. */
  async finish(button: string | RegExp) {
    await this.editor.getByRole('button', { name: button }).last().click();
    await expect(this.editor).toBeHidden();
  }

  /** What's kept in the browser: null while they're the default ones. */
  kept(): Promise<Kept[] | null> {
    return this.desktop.page.evaluate(() => JSON.parse(localStorage.getItem('webde.shortcuts') ?? 'null'));
  }

  /** Add some without the editor (the first time, in place of the default
   * ones). */
  async keep(...added: Kept[]) {
    const all = JSON.stringify([...await this.kept() ?? [], ...added]);
    await this.desktop.page.evaluate((all) => localStorage.setItem('webde.shortcuts', all), all);
  }
}
