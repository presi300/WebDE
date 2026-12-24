import { expect, test } from 'vitest';
import { usedBeforeTour } from './config';

test('only what was saved without a word about the tour is from before it', () => {
  expect(usedBeforeTour({}, null), 'someone new').toBe(false);
  expect(usedBeforeTour({ saver: { minutes: 9 } }, null), 'settings on the server').toBe(true);
  expect(usedBeforeTour({}, { version: 5 }), 'all defaults, but used in this browser').toBe(true);
  expect(usedBeforeTour({}, { version: 5, tour: { desktop: false } }), 'new, and reloaded').toBe(false);
  expect(usedBeforeTour({ tour: { desktop: true } }, { version: 5 }), 'seen on another device: the phone’s is still due').toBe(false);
});
