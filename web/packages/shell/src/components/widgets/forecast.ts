// The weather widget's forecasts, from Open-Meteo (open-meteo.com: no account
// or key, for non-commercial use). This browser asks, only for a place the
// user picked, and keeps the last answer for when it can't be asked.

import { useEffect } from 'react';
import { Cloud, CloudDrizzle, CloudFog, CloudLightning, CloudMoon, CloudRain, CloudSnow, CloudSun, Moon, Sun } from 'lucide-react';
import { Emitter } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import type { LucideIcon } from '@webde/kit';

export interface WeatherPlace { name: string; lat: number; lon: number }

interface Hour { at: number; temp: number; code: number; day: boolean; rain: number }
export interface Forecast {
  /** When it was asked for. */
  got: number;
  zone: string;
  now: { temp: number; feels: number; code: number; day: boolean; wind: number };
  hours: Hour[];
  days: { at: number; code: number; min: number; max: number }[];
}

const FORECAST = 'https://api.open-meteo.com/v1/forecast';
const SEARCH = 'https://geocoding-api.open-meteo.com/v1/search';
/** Forecasts are made hourly at most. */
const FRESH_MS = 30 * 60_000;
export const RETRY_MIN = 10;
const KEPT = 'webde.weather';
/** Digits of a place's position that are sent: about a kilometre. */
const DIGITS = 2;

const ask = async (url: string, query: Record<string, string>) => {
  // (Nothing of WebDE's address but its origin, which browsers always say.)
  const r = await fetch(`${url}?${new URLSearchParams(query)}`, { credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
};

export async function findPlaces(name: string): Promise<(WeatherPlace & { detail: string })[]> {
  const { results = [] } = await ask(SEARCH, { name, count: '6', format: 'json', language: navigator.language.split('-')[0] });
  return results.map((x: any) => ({ name: String(x.name), lat: x.latitude, lon: x.longitude, detail: [x.admin1, x.country].filter(Boolean).join(', ') }));
}

const keyOf = (p: WeatherPlace) => `${p.lat.toFixed(DIGITS)},${p.lon.toFixed(DIGITS)}`;

function read(d: any): Forecast {
  const h = d.hourly, y = d.daily;
  return {
    got: Date.now(), zone: d.timezone,
    now: { temp: d.current.temperature_2m, feels: d.current.apparent_temperature, code: d.current.weather_code, day: !!d.current.is_day, wind: d.current.wind_speed_10m },
    hours: h.time.map((at: number, i: number) => ({ at: at * 1000, temp: h.temperature_2m[i], code: h.weather_code[i], day: !!h.is_day[i], rain: h.precipitation_probability[i] ?? 0 })),
    days: y.time.map((at: number, i: number) => ({ at: at * 1000, code: y.weather_code[i], min: y.temperature_2m_min[i], max: y.temperature_2m_max[i] })),
  };
}

/** The forecasts of every place shown, each asked for once however many
 * widgets show it. */
const store = new (class extends Emitter {
  kept: Record<string, Forecast> = (() => { try { return JSON.parse(localStorage.getItem(KEPT) || '{}'); } catch { return {}; } })();
  failed = new Set<string>();
  private timers = new Map<string, number>();
  private wanted = new Map<string, number>();

  watch(p: WeatherPlace) {
    const key = keyOf(p), n = this.wanted.get(key) ?? 0;
    this.wanted.set(key, n + 1);
    if (!n) this.look(p);
    return () => {
      const left = this.wanted.get(key)! - 1;
      this.wanted.set(key, left);
      if (!left) clearTimeout(this.timers.get(key));
    };
  }

  async look(p: WeatherPlace, now = false) {
    const key = keyOf(p);
    clearTimeout(this.timers.get(key));
    const age = Date.now() - (this.kept[key]?.got ?? 0);
    let next = FRESH_MS - age;
    if (now || next <= 0) {
      try {
        this.kept[key] = read(await ask(FORECAST, {
          latitude: p.lat.toFixed(DIGITS), longitude: p.lon.toFixed(DIGITS), timezone: 'auto', timeformat: 'unixtime', forecast_days: '6',
          current: 'temperature_2m,apparent_temperature,weather_code,wind_speed_10m,is_day',
          hourly: 'temperature_2m,weather_code,precipitation_probability,is_day', daily: 'weather_code,temperature_2m_max,temperature_2m_min',
        }));
        this.failed.delete(key);
        next = FRESH_MS;
        // (Only of the places shown: one tried once needn't be remembered.)
        localStorage.setItem(KEPT, JSON.stringify(Object.fromEntries(Object.entries(this.kept).filter(([k]) => this.wanted.get(k)))));
      } catch {
        this.failed.add(key);
        next = RETRY_MIN * 60_000;
      }
      this.changed();
    }
    if (this.wanted.get(key)) this.timers.set(key, window.setTimeout(() => this.look(p), next));
  }
})();

export function useForecast(p: WeatherPlace | null) {
  useEmitter(store);
  const key = p && keyOf(p);
  useEffect(() => (p ? store.watch(p) : undefined), [key]);
  return { forecast: key ? store.kept[key] : undefined, failed: !!key && store.failed.has(key), again: () => { if (p) store.look(p, true); } };
}

/** WMO's weather codes, as Open-Meteo gives them: the last code each covers. */
const CODES: [number, string, LucideIcon][] = [
  [0, 'Clear', Sun], [1, 'Mostly clear', CloudSun], [2, 'Partly cloudy', CloudSun], [3, 'Cloudy', Cloud], [48, 'Fog', CloudFog], [57, 'Drizzle', CloudDrizzle],
  [67, 'Rain', CloudRain], [77, 'Snow', CloudSnow], [82, 'Showers', CloudRain], [86, 'Snow showers', CloudSnow], [99, 'Thunderstorm', CloudLightning],
];

export function look(code: number, day = true): { words: string; icon: LucideIcon; bright: boolean } {
  const [, words, icon] = CODES.find(([last]) => code <= last) ?? CODES[3];
  const night = icon === Sun ? Moon : icon === CloudSun ? CloudMoon : icon;
  return { words, icon: day ? icon : night, bright: day && (icon === Sun || icon === CloudSun) };
}

const WET = (h: Hour) => h.code >= 51 || h.rain >= 60;

/** The next change between dry and wet within a day: "Rain from 19:00". */
export function rainNews(f: Forecast, hour: (at: number) => string, now = Date.now()): string | null {
  const next = f.hours.filter((h) => h.at + 3_600_000 > now && h.at < now + 86_400_000);
  const wet = next.length > 0 && WET(next[0]);
  const turn = next.find((h) => WET(h) !== wet);
  const what = (code: number) => (code >= 71 && code <= 77 || code === 85 || code === 86 ? 'Snow' : 'Rain');
  if (wet) return turn ? `Dry from ${hour(turn.at)}` : null;
  return turn ? `${what(turn.code)} from ${hour(turn.at)}` : null;
}

/** A forecast for show, from now on. */
export function sampleForecast(): Forecast {
  const at = Math.floor(Date.now() / 3_600_000) * 3_600_000, codes = [2, 2, 3, 3, 61, 61];
  return {
    got: Date.now(), zone: Intl.DateTimeFormat().resolvedOptions().timeZone, now: { temp: 18, feels: 16, code: 2, day: true, wind: 14 },
    hours: codes.map((code, i) => ({ at: at + i * 3_600_000, temp: 18 - i, code, day: true, rain: 0 })),
    days: [[2, 11, 18], [61, 10, 15], [3, 9, 14], [0, 8, 16], [0, 10, 17]].map(([code, min, max], i) => ({ at: Date.now() + i * 86_400_000, code, min, max })),
  };
}
