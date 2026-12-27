import tests from '../playwright.config.ts';

// The documentation's pictures (contrib/docs-pictures.sh): not among the tests.
export default { ...tests, workers: 1, fullyParallel: false, outputDir: '../test-results/pictures', use: { ...tests.use, trace: 'off' as const, colorScheme: 'dark' as const, deviceScaleFactor: 1.5 }, projects: [{ name: 'pictures', testDir: '.' }] };
