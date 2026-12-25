import { describe, expect, it } from 'vitest';
import { describeBuild, parseBuild } from './build';

describe('build IDs', () => {
  it('say which commit, and when', () => {
    expect(parseBuild('0.1.0-e5afe79+changes-69427c0b')).toEqual({ version: '0.1.0', commit: 'e5afe79', changes: true, built: new Date(0x69427c0b * 1000) });
    expect(parseBuild('0.1.0-test.1-e5afe79-69427c0b'), 'a pre-release').toMatchObject({ version: '0.1.0-test.1', commit: 'e5afe79' });
    expect(parseBuild('0.1.0-e5afe79-69427c0b')?.changes).toBe(false);
    expect(describeBuild('0.1.0-e5afe79-69427c0b')).toMatch(/^e5afe79, built /);
  });

  it('come as they are from a WebDE before commits were in them', () => {
    expect(parseBuild('0.1.0-69427c0b')).toBeNull();
    expect(describeBuild('0.1.0-69427c0b')).toBe('0.1.0-69427c0b');
  });
});
