// The weather: now, the next hours and the next days, of a place picked in
// the widget's settings. Without one nothing is asked of anybody.

import { useEffect, useState, type CSSProperties } from 'react';
import { MapPin, RefreshCw, WifiOff } from 'lucide-react';
import { toasts } from '@webde/client';
import { Button, Chip, cls, Combobox, Icon, Tabs } from '@webde/kit';
import { shell, timeFormat, useShell } from '../../shell/config';
import { findPlaces, look, rainNews, RETRY_MIN, sampleForecast, useForecast, type WeatherPlace } from './forecast';
import type { WidgetProps } from './model';
import { Row } from './parts';

const HOURS = 5, DAYS = 5;
const MILES = 0.621371;

function useMyLocation(set: WidgetProps['set']) {
  // (Browsers offer it over HTTPS only.)
  if (!navigator.geolocation || !isSecureContext) return null;
  return () => navigator.geolocation.getCurrentPosition(
    ({ coords }) => set({ place: { name: 'My location', lat: Number(coords.latitude.toFixed(2)), lon: Number(coords.longitude.toFixed(2)) } }),
    () => toasts.show('The browser didn’t share your location. Enter a place instead.', 5000, 'warning'),
  );
}

export function Weather({ size, props, set, sample, openSettings }: WidgetProps) {
  useShell(); // (12 or 24 hours)
  const place = sample ? { name: 'Lisbon', lat: 0, lon: 0 } : props.place as WeatherPlace | null;
  const { forecast, failed, again } = useForecast(sample ? null : place);
  const here = useMyLocation(set);
  const f = sample ? sampleForecast() : forecast;
  if (!place) {
    return (
      <div className="w-col w-middle w-ask">
        {size !== 'S' && <Icon icon={MapPin} size="lg" className="k-weak" />}
        <b>Choose a location</b>
        {size !== 'S' && <small className="k-weak">Search for a place{here ? ', or use your current location' : ''}.</small>}
        <span className="w-row"><Button size="sm" variant="primary" onClick={openSettings}>Choose a place</Button>{size !== 'S' && here && <Button size="sm" variant="plain" onClick={here}>Use my location</Button>}</span>
      </div>
    );
  }
  if (!f && !failed) return <div className="w-loading" role="status" aria-label="Loading the forecast"><i /><i /><i /><i /></div>;
  const time = (at: number, o: Intl.DateTimeFormatOptions = {}) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', timeZone: f?.zone, ...timeFormat(shell.get().theme), ...o });
  const trouble = failed && (
    <div className="w-col w-trouble">
      <span className="w-row"><Icon icon={WifiOff} size="sm" className="w-warning" />Can’t reach the weather service</span>
      {size !== 'S' && <small className="k-weak">{f ? `Showing the forecast from ${time(f.got, { timeZone: undefined })}. ` : ''}Retrying every {RETRY_MIN} minutes.</small>}
      <Button size="sm" icon={RefreshCw} onClick={again}>Try again</Button>
    </div>
  );
  if (!f) return trouble;
  const deg = (c: number) => `${Math.round(props.units === 'f' ? c * 1.8 + 32 : c)}°`;
  const now = look(f.now.code, f.now.day);
  const show = (k: string) => (props.show as string[]).includes(k);
  const ahead = f.hours.filter((h) => h.at > Date.now()).slice(0, HOURS), days = f.days.filter((d) => d.at + 86_400_000 > Date.now()).slice(0, DAYS);
  const today = days[0];
  const head = (
    <div className="w-now">
      <span className="w-row k-weak"><Icon icon={MapPin} size="sm" /><span className="w-cut">{place.name}</span></span>
      <span className="w-row"><span className="w-big">{deg(f.now.temp)}</span><Icon icon={now.icon} size={34} className={now.bright ? 'w-sun' : 'w-cloud'} /></span>
      <span>{now.words}</span>
      <small className="k-weak">{size === 'S' ? today && `${deg(today.min)} to ${deg(today.max)}` : show('feels') ? `Feels like ${deg(f.now.feels)}` : ''}</small>
    </div>
  );
  if (size === 'S') return failed ? trouble : head;
  const hourName = (at: number) => new Date(at).toLocaleTimeString([], { hour: 'numeric', timeZone: f.zone, ...timeFormat(shell.get().theme) });
  const twelve = /\p{L}/u.test(hourName(f.got));
  // ("12 PM" takes the room of two.)
  const fit = size === 'M' && twelve ? HOURS - 1 : HOURS;
  const hours = show('hours') && (
    <div className="w-hours">
      {ahead.slice(0, fit).map((h) => {
        const l = look(h.code, h.day);
        return <div key={h.at}><small className="k-weak">{hourName(h.at)}</small><Icon icon={l.icon} size={18} className={l.bright ? 'w-sun' : 'w-cloud'} /><span>{deg(h.temp)}</span></div>;
      })}
    </div>
  );
  if (size === 'M') return <div className={cls('w-weather', failed && 'w-old')}>{head}{trouble || hours}</div>;
  const low = Math.min(...days.map((d) => d.min)), high = Math.max(...days.map((d) => d.max), low + 1);
  const rain = rainNews(f, twelve ? hourName : time);
  return (
    <div className={cls('w-weather', 'w-large', failed && 'w-old')}>
      <div className="w-row">{head}
        {trouble || (show('wind') && (
          <small className="w-side k-weak">
            <span>Wind {props.units === 'f' ? `${Math.round(f.now.wind * MILES)} mph` : `${Math.round(f.now.wind)} km/h`}</span>
            {rain && <span>{rain}</span>}
            <span className="w-faint">Updated {time(f.got, { timeZone: undefined })}</span>
          </small>
        ))}
      </div>
      {hours}
      {show('days') && (
        <div className="w-days">
          {days.map((d, i) => {
            const l = look(d.code), at = (t: number) => `${((t - low) / (high - low)) * 100}%`;
            return (
              <div key={d.at} className="w-row">
                <span className="w-day">{i ? new Date(d.at + 43_200_000).toLocaleDateString([], { weekday: 'short', timeZone: f.zone }) : 'Today'}</span>
                <Icon icon={l.icon} size="sm" className={l.bright ? 'w-sun' : 'w-cloud'} /><span className="w-deg k-weak">{deg(d.min)}</span>
                <span className="w-range" style={{ '--from': at(d.min), '--to': at(d.max) } as CSSProperties} /><span className="w-deg">{deg(d.max)}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

const SHOW = [['hours', 'Next hours'], ['days', 'Next days'], ['wind', 'Wind and rain'], ['feels', 'Feels like']] as const;
/** After the last key, before a name is looked up. */
const TYPED_MS = 350;

export function WeatherSettings({ props, set }: WidgetProps) {
  const place = props.place as WeatherPlace | null;
  const [q, setQ] = useState(place?.name ?? '');
  const [found, setFound] = useState<Awaited<ReturnType<typeof findPlaces>> | null>([]);
  const here = useMyLocation(set);
  useEffect(() => { setQ(place?.name ?? ''); }, [place?.name]);
  useEffect(() => {
    if (q.trim().length < 2 || q === place?.name) { setFound([]); return; }
    let current = true;
    const t = setTimeout(() => {
      setFound(null);
      findPlaces(q.trim()).then((x) => { if (current) setFound(x); }, () => { if (current) { setFound([]); toasts.show('Couldn’t search for places, because the weather service isn’t responding.', 5000, 'warning'); } });
    }, TYPED_MS);
    return () => { current = false; clearTimeout(t); };
  }, [q, place?.name]);
  const show = props.show as string[];
  return (
    <>
      <div className="w-col">
        <span>Place</span>
        <Combobox value={q} onChange={setQ} label="Place" placeholder="Town or city" icon={MapPin} highlightFirst loading={found === null}
          suggestions={(found ?? []).map((p, i) => ({ value: String(i), label: p.name, detail: p.detail }))}
          onPick={(x) => { const { name, lat, lon } = found![Number(x.value)]; set({ place: { name, lat, lon } }); setQ(name); }} />
        {here && <Button size="sm" variant="plain" icon={MapPin} className="w-first" onClick={here}>Use my location</Button>}
      </div>
      <Row label="Units"><Tabs size="sm" value={props.units} label="Units" options={[{ value: 'c', label: '°C' }, { value: 'f', label: '°F' }]} onChange={(v) => set({ units: v })} /></Row>
      <div className="w-col"><span>Show</span>
        <span className="w-chips">{SHOW.map(([k, label]) => <Chip key={k} on={show.includes(k)} onChange={(on) => set({ show: on ? [...show, k] : show.filter((x) => x !== k) })}>{label}</Chip>)}</span>
      </div>
      <small className="k-weak">Forecasts come from Open-Meteo.com. This browser contacts it directly, so it receives what you type here, your chosen place and your IP address.</small>
    </>
  );
}
