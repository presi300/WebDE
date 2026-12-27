// The time's widgets: the clock and its faces (digital, analog, other
// places), the calendar, and the timer.

import { useMemo, useState } from 'react';
import { Moon, Pause, Play, Plus, RotateCcw, Sun, Timer as TimerIcon, X } from 'lucide-react';
import { Button, Calendar, Chip, Combobox, Icon, IconButton, List, ListItem, Miniature, OptionCards, TextField, Toggle } from '@webde/kit';
import { shell, timeFormat, useShell } from '../../shell/config';
import { useNow } from '../bar/Clock';
import type { WidgetProps } from './model';
import { Row } from './parts';
import { minutes } from './timers';

// ------------------------------------------------------------ the clock

const clockTime = (d: Date, more: Intl.DateTimeFormatOptions = {}) =>
  d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', ...timeFormat(shell.get().theme), ...more });

/** The time large, and smaller the seconds and what comes with a 12-hour
 * clock ("PM"; before the time in some languages). */
function Digits({ now, seconds }: { now: Date; seconds?: boolean }) {
  const parts = new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit', ...timeFormat(shell.get().theme) }).formatToParts(now);
  const half = parts.some((p) => p.type === 'dayPeriod');
  return (
    <span className={half ? 'w-big w-half' : 'w-big'}>
      {parts.map((p, i) => (p.type === 'dayPeriod' ? <small key={i}>{p.value}</small>
        : p.type === 'minute' && seconds ? <span key={i}>{p.value}<small>:{String(now.getSeconds()).padStart(2, '0')}</small></span> : p.value))}
    </span>
  );
}

function Dial({ now, seconds }: { now: Date; seconds?: boolean }) {
  const s = now.getSeconds(), m = now.getMinutes() + s / 60, h = (now.getHours() % 12) + m / 60;
  const hand = (turn: number, length: number, name: string) => <line x1="50" y1="50" x2="50" y2={50 - length} className={name} transform={`rotate(${turn} 50 50)`} />;
  return (
    <svg className="w-dial" viewBox="0 0 100 100" role="img" aria-label={clockTime(now)}>
      <circle cx="50" cy="50" r="48.5" className="w-dial-face" />
      {[...Array(60)].map((_, i) => <line key={i} x1="50" x2="50" y1="3" y2={i % 5 ? 5.5 : 10} className={i % 5 ? 'w-tick' : 'w-tick w-hour'} transform={`rotate(${i * 6} 50 50)`} />)}
      {hand(h * 30, 24, 'w-hand w-hour')}
      {hand(m * 6, 36, 'w-hand')}
      {seconds && hand(s * 6, 39, 'w-hand w-second')}
      <circle cx="50" cy="50" r="2.8" className="w-dial-hub" />
    </svg>
  );
}

/** A time zone's place, by its name ("America/New_York"). */
const placeName = (zone: string) => zone.slice(zone.lastIndexOf('/') + 1).replaceAll('_', ' ');

/** The same moment there, as this computer's clock would show it. */
function there(now: Date, zone: string): Date | null {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
      .formatToParts(now).map((x) => [x.type, Number(x.value)]));
    return new Date(p.year, p.month - 1, p.day, p.hour, p.minute);
  } catch { return null; }
}

/** Hours ahead of here (negative: behind), by the clocks on the wall. */
const hoursAhead = (now: Date, d: Date) => Math.round((d.getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours(), now.getMinutes()).getTime()) / 900_000) / 4;

function difference(now: Date, d: Date): string {
  const h = hoursAhead(now, d);
  const day = d.getDate() === now.getDate() ? 'Today' : h > 0 ? 'Tomorrow' : 'Yesterday';
  return h === 0 ? `${day}, same time` : `${day}, ${Math.abs(h)} h ${h > 0 ? 'ahead' : 'behind'}`;
}

const MOST_PLACES = 3;

export function Clock({ size, props }: WidgetProps) {
  useShell(); // (12 or 24 hours)
  const now = useNow(props.seconds ? 1000 : 5000);
  const day = (o: Intl.DateTimeFormatOptions) => now.toLocaleDateString([], o);
  const twoLines = props.date !== false && <><span className="k-weak">{day({ weekday: 'long' })}</span><span className="k-weak">{day({ day: 'numeric', month: 'long' })}</span></>;
  if (props.face === 'world') {
    const places = (props.places as string[]).slice(0, MOST_PLACES).flatMap((zone) => { const d = there(now, zone); return d ? [{ zone, d }] : []; });
    return (
      <div className="w-world">
        <div className="w-row"><Digits now={now} seconds={props.seconds && size !== 'S'} />{size !== 'S' && props.date !== false && <span className="k-weak w-end">Here, {day({ weekday: 'short', day: 'numeric', month: 'short' })}</span>}</div>
        <ul>
          {places.map(({ zone, d }) => {
            const light = d.getHours() >= 7 && d.getHours() < 19;
            return (
              <li key={zone} className="w-row">
                {size !== 'S' && <Icon icon={light ? Sun : Moon} size="sm" className={light ? 'w-sun' : 'k-weak'} />}
                <span className="w-cut">{placeName(zone)}</span>
                {size !== 'S' && <small className="k-weak w-cut">{difference(now, d)}</small>}
                <b className="w-end">{clockTime(d)}</b>
              </li>
            );
          })}
        </ul>
        {!places.length && <p className="k-weak">Add places in the widget’s settings.</p>}
      </div>
    );
  }
  if (props.face === 'analog') {
    return size === 'S'
      ? <div className="w-centre"><Dial now={now} seconds={props.seconds} />{props.date !== false && <small className="k-weak">{day({ weekday: 'short', day: 'numeric', month: 'short' })}</small>}</div>
      : <div className="w-analog"><Dial now={now} seconds={props.seconds} /><div className="w-col"><Digits now={now} />{twoLines}</div></div>;
  }
  return size === 'S'
    ? <div className="w-col w-middle"><Digits now={now} />{twoLines}</div>
    : <div className="w-col w-middle w-right w-huge"><Digits now={now} seconds={props.seconds} />{props.date !== false && <span className="k-weak">{day({ weekday: 'long', day: 'numeric', month: 'long' })}</span>}</div>;
}

export function ClockSettings({ props, set, ...rest }: WidgetProps) {
  const now = useNow(60_000);
  const [q, setQ] = useState('');
  const zones = useMemo(() => Intl.supportedValuesOf('timeZone'), []);
  const places = props.places as string[];
  const typed = q.trim().toLowerCase();
  const found = !typed ? [] : zones.filter((z) => !places.includes(z) && z.replaceAll('_', ' ').toLowerCase().includes(typed))
    .sort((a, b) => Number(!placeName(a).toLowerCase().startsWith(typed)) - Number(!placeName(b).toLowerCase().startsWith(typed))).slice(0, 6);
  const face = (f: string) => (
    <Miniature width={160} height={160} fit label={f}>
      <div className="widget k-panel size-S"><Clock {...rest} set={set} size="S" props={{ ...props, face: f, seconds: false, places: places.length ? places : ['Asia/Tokyo', 'America/New_York'] }} /></div>
    </Miniature>
  );
  return (
    <>
      <OptionCards value={props.face} label="Face" columns={3} onChange={(v) => set({ face: v })}
        options={[{ value: 'digital', label: 'Digital', preview: face('digital') }, { value: 'analog', label: 'Analog', preview: face('analog') }, { value: 'world', label: 'World', preview: face('world') }]} />
      <Row label="Seconds"><Toggle value={!!props.seconds} label="Seconds" onChange={(v) => set({ seconds: v })} /></Row>
      <Row label="Date"><Toggle value={props.date !== false} label="Date" onChange={(v) => set({ date: v })} /></Row>
      {props.face === 'world' && (
        <div className="w-col">
          <span>Other places</span>
          {places.length > 0 && (
            <List label="Other places">
              {places.map((z) => {
                const d = there(now, z), h = d ? hoursAhead(now, d) : 0;
                return <ListItem key={z} title={placeName(z)} badge={<small className="k-weak">{h > 0 ? '+' : h < 0 ? '−' : ''}{Math.abs(h)} h</small>}
                  trailing={<IconButton size="sm" icon={X} label={`Remove ${placeName(z)}`} onClick={() => set({ places: places.filter((x) => x !== z) })} />} />;
              })}
            </List>
          )}
          {places.length < MOST_PLACES
            ? <Combobox value={q} onChange={setQ} label="Add a place" placeholder="Add a place" icon={Plus} highlightFirst
              suggestions={found.map((z) => ({ value: z, label: placeName(z), detail: z.split('/')[0] }))}
              onPick={(x) => { set({ places: [...places, x.value] }); setQ(''); }} />
            : <small className="k-weak">Up to {MOST_PLACES} places.</small>}
        </div>
      )}
    </>
  );
}

// ------------------------------------------------------------ the calendar

export function CalendarWidget({ size }: WidgetProps) {
  const now = useNow(30_000);
  const [month, setMonth] = useState(() => new Date(now.getFullYear(), now.getMonth(), 1));
  if (size === 'L') return <Calendar month={month} onMonth={setMonth} today={now} />;
  return (
    <div className="w-centre w-date">
      <span className="k-weak">{now.toLocaleDateString([], { weekday: 'long' })}</span>
      <span className="w-big">{now.getDate()}</span>
      <span className="k-weak">{now.toLocaleDateString([], { month: 'long', year: 'numeric' })}</span>
    </div>
  );
}

// ------------------------------------------------------------ the timer

const PRESETS = [5, 10, 25];
/** A day: past that it's an appointment. */
const MOST_MINUTES = 24 * 60;

const left = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000)), h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, '0'), ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
};

/** Its state is when it ends (`endsAt`), or once paused what's `left`, so it
 * runs on with no page open. */
export function Timer({ size, props, set, sample }: WidgetProps) {
  const running = !!props.endsAt && !sample;
  const now = useNow(running ? 250 : 60_000);
  const whole = props.minutes * 60_000;
  const rest = running ? Math.min(whole, props.endsAt - Math.max(now.getTime(), Date.now() - 1000)) : props.left ?? whole;
  const start = (ms: number, more = {}) => set({ ...more, endsAt: Date.now() + ms, left: undefined });
  const reset = (more = {}) => set({ ...more, endsAt: undefined, left: undefined });
  if (running && rest <= 0) {
    return (
      <div className="w-centre w-done">
        <Icon icon={TimerIcon} size="lg" className="w-accent" />
        <b>Time’s up</b>
        <small className="k-weak">{props.label}, {minutes(props.minutes)}</small>
        <span className="w-row"><Button size="sm" variant="primary" onClick={() => start(whole)}>Again</Button><Button size="sm" variant="plain" onClick={() => reset()}>Dismiss</Button></span>
      </div>
    );
  }
  const dial = (
    <div className="w-ring" role="timer" aria-label={`${props.label}: ${left(rest)} left`}>
      <svg viewBox="0 0 100 100" aria-hidden><circle cx="50" cy="50" r="46" /><circle cx="50" cy="50" r="46" pathLength="100" strokeDasharray={`${(rest / whole) * 100} 100`} className="w-ring-left" /></svg>
      <span className="w-ring-text"><span className="w-big">{left(rest)}</span><small className="k-weak w-cut">{props.label}</small></span>
    </div>
  );
  const buttons = (
    <span className="w-row">
      {running
        ? <IconButton variant="secondary" size="sm" icon={Pause} label="Pause" onClick={() => set({ endsAt: undefined, left: props.endsAt - Date.now() })} />
        : <IconButton variant="secondary" size="sm" icon={Play} label="Start" onClick={() => start(rest)} />}
      <IconButton size="sm" icon={RotateCcw} label="Start over" disabled={!running && props.left == null} onClick={() => reset()} />
    </span>
  );
  if (size === 'S') return <div className="w-centre">{dial}{buttons}</div>;
  return (
    <div className="w-timer">
      {dial}
      <div className="w-col">
        <b className="w-cut">{props.label}</b>
        <small className="k-weak">{running ? `Ends at ${clockTime(new Date(props.endsAt))}` : props.left != null ? 'Paused' : minutes(props.minutes)}</small>
        {buttons}
        <span className="w-row">{PRESETS.map((m) => <Chip key={m} on={props.minutes === m} onChange={() => reset({ minutes: m })}>{m === props.minutes ? `${m} min` : String(m)}</Chip>)}</span>
      </div>
    </div>
  );
}

export function TimerSettings({ props, set }: WidgetProps) {
  return (
    <>
      <Row label="Name"><TextField size="sm" value={props.label} aria-label="Name" maxLength={40} onCommit={(v) => set({ label: v.trim() || 'Timer' })} /></Row>
      <Row label="Minutes"><TextField size="sm" type="number" min={1} max={MOST_MINUTES} value={String(props.minutes)} aria-label="Minutes"
        onCommit={(v) => set({ minutes: Math.min(MOST_MINUTES, Math.max(1, Math.round(Number(v)) || 25)), endsAt: undefined, left: undefined })} /></Row>
    </>
  );
}
