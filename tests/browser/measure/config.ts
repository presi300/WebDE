import tests from '../playwright.config.ts';

// What WebDE costs (tests/README.md): not among the tests.
export default { ...tests, workers: 1, fullyParallel: false, timeout: 180_000, outputDir: '../test-results/measure', use: { ...tests.use, trace: 'off' as const, viewport: { width: 1920, height: 1080 } }, projects: [{ name: 'measure', testDir: '.' }] };
