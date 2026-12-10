// The clock, and its calendar.

import { useEffect, useState } from 'react';
import { Calendar, cls, Popover, usePopover } from '../../kit';
import { timeFormat, useShell } from '../../shell/config';
import type { ModuleProps } from './modules';

/** The time, updated this often. */
export function useNow(intervalMs: number) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

export function ClockModule({ vertical, size, props }: ModuleProps) {
  const seconds = !!props.seconds, date = !!props.date;
  const now = useNow(seconds ? 1000 : 10_000);
  const fmt = timeFormat(useShell().theme);
  const time = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: seconds ? '2-digit' : undefined, ...fmt });
  const day = now.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  const [anchor, toggle, close] = usePopover();
  return (
    <>
      <button className={cls('bar-btn', 'clock', vertical && 'vertical', anchor && 'open')} data-popover-anchor onClick={toggle}
        title={now.toLocaleDateString([], { dateStyle: 'full' })}>
        <span className="time">{time}</span>
        {date && (vertical || size >= 40 ? <small>{day}</small> : <span className="date">{day}</span>)}
      </button>
      {anchor && <Popover anchor={anchor} onClose={close} className="calendar-popover" label="Calendar"><DayAndMonth now={now} /></Popover>}
    </>
  );
}

/** Today, and the month's calendar (this month first). */
function DayAndMonth({ now }: { now: Date }) {
  const [month, setMonth] = useState(() => new Date(now.getFullYear(), now.getMonth(), 1));
  return (
    <div className="calendar">
      <div className="cal-today">
        <b>{now.toLocaleDateString([], { weekday: 'long' })}</b>
        <span className="k-weak">{now.toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' })}</span>
      </div>
      <Calendar month={month} onMonth={setMonth} today={now} />
    </div>
  );
}
