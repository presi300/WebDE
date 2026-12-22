import { describe, expect, test } from 'vitest';
import { look, rainNews, sampleForecast, type Forecast } from './forecast';

const HOUR = 3_600_000, NOW = 100 * HOUR;
const [DRY, RAIN, SNOW] = [3, 61, 73];
/** The hours from now on, by their codes. */
const ahead = (...codes: number[]): Forecast => ({ ...sampleForecast(), hours: codes.map((code, i) => ({ at: NOW + i * HOUR, temp: 10, code, day: true, rain: 0 })) });
const news = (f: Forecast) => rainNews(f, (at) => `+${(at - NOW) / HOUR}`, NOW);

describe('when the rain starts or stops', () => {
  test.each([
    ['rain later', [DRY, DRY, RAIN], 'Rain from +2'],
    ['snow later', [DRY, SNOW], 'Snow from +1'],
    ['rain now, dry later', [RAIN, RAIN, DRY], 'Dry from +2'],
    ['dry all day', [DRY, DRY], null],
    ['rain all day', [RAIN, RAIN], null],
    ['rain only after a day', [...Array(24).fill(DRY), RAIN], null],
    ['no hours', [], null],
  ])('%s', (_, codes, words) => expect(news(ahead(...codes))).toBe(words));

  test('hours gone by don’t count', () => {
    const f = ahead(RAIN, DRY);
    f.hours.unshift({ ...f.hours[1], at: NOW - 5 * HOUR });
    expect(news(f)).toBe('Dry from +1');
  });
});

test('each code has words; at night the sun is a moon', () => {
  expect(look(95).words).toBe('Thunderstorm');
  expect(look(80).words).toBe('Showers');
  expect(look(0, false).icon).not.toBe(look(0, true).icon);
  expect(look(0, false).bright).toBe(false);
});
