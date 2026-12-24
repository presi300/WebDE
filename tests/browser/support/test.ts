// What a browser test gets: `webde`, a server of its own, and `desktop`, the
// default shell open on it. After each test the page must have reported no
// errors, and no part of WebDE may have crashed.

import { test as base, expect, type Page } from '@playwright/test';
import { Desktop } from './desktop.ts';
import { PASSWORD, WebDE } from './webde.ts';

export { expect };

interface Options {
  /** Added to WebDE's environment: any option, as WEBDE__SECTION__NAME. */
  env: Record<string, string>;
  /** Errors the test causes on purpose (matched to their text). */
  expectedErrors: RegExp[];
  /** See-through panels are left on Automatic, which looks at how fast the browser is. */
  slowBrowser: boolean;
  /** The welcome tour opens, as for someone new. */
  tour: boolean;
}

interface Fixtures {
  webde: WebDE;
  pageErrors: PageErrors;
  desktop: Desktop;
}

export const test = base.extend<Options & Fixtures>({
  env: [{}, { option: true }],
  expectedErrors: [[], { option: true }],
  slowBrowser: [false, { option: true }],
  tour: [false, { option: true }],

  webde: async ({ env, tour, pageErrors }, use, info) => {
    const webde = await WebDE.start(env, { tour });
    try {
      await webde.setPassword(PASSWORD);
      await use(webde);
    } finally {
      pageErrors.stop();
      await webde.stop();
    }
    const panics = webde.panics();
    if (info.status === info.expectedStatus && !panics.length) webde.remove();
    else info.annotations.push({ type: "WebDE's logs", description: `${webde.folder}/logs` });
    expect(panics, 'a part of WebDE crashed').toEqual([]);
  },

  pageErrors: [async ({ page, expectedErrors }, use) => {
    const errors = new PageErrors(page);
    await use(errors);
    expect(errors.list.filter((text) => !expectedErrors.some((expected) => expected.test(text))), 'the page reported errors').toEqual([]);
  }, { auto: true }],

  desktop: async ({ page, webde, slowBrowser }, use) => {
    // (Busy with other tests, this one is slow too: the notice would be in the way.)
    // (A sandboxed page has no storage.)
    if (!slowBrowser) await page.addInitScript(() => { if (origin !== 'null' && !localStorage.getItem('webde.panels')) localStorage.setItem('webde.panels', '{"choice":"on"}'); });
    await page.goto(webde.loginLink());
    const desktop = new Desktop(page, webde);
    await desktop.newSession();
    await use(desktop);
  },
});

/** The errors a page reports. */
class PageErrors {
  readonly list: string[] = [];
  private over = false;

  constructor(page: Page) {
    page.on('pageerror', (error) => this.add(error.stack ?? error.message));
    page.on('console', (message) => {
      const from = message.location().url;
      // An installed app without an icon: the shell shows its first letter.
      if (message.type() === 'error' && !from.includes('/api/icon/')) this.add(`${message.text()} (${from})`);
    });
  }

  /** The test is over: what comes now is about the server going away. */
  stop() { this.over = true; }

  private add(error: string) { if (!this.over) this.list.push(error); }
}
