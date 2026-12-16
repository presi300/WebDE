import { defineConfig } from '@playwright/test';

// Each test has a WebDE and a browser page of its own, so they can run in any
// order and several at once.
export default defineConfig({
  fullyParallel: true,
  workers: 4,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: 'list',
  outputDir: 'test-results',
  use: {
    // The dev shell's Chromium: Playwright's own doesn't run on NixOS.
    launchOptions: { executablePath: process.env.CHROMIUM, args: ['--autoplay-policy=no-user-gesture-required'] },
    viewport: { width: 1280, height: 800 },
    ignoreHTTPSErrors: true, // WebDE's certificate is its own
    actionTimeout: 10_000,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'default-shell', testDir: 'default-shell' },
    { name: 'example-shell', testDir: 'example-shell' },
  ],
});
