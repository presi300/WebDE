// The unit tests of the web client (`npm test`): `*.test.ts`, next to the
// code they test. What needs a page or a session is in tests/browser.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/src/**/*.test.ts'],
    environment: 'happy-dom',
  },
});
