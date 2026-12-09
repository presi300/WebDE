// The clock, and its calendar.

import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { cls, IconButton, Popover, usePopover } from '../../kit';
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
      {anchor && <Popover anchor={anchor} onClose={close} className="calendar-popover" label="Calendar"><Calendar now={now} /></Popover>}
    </>
  );
}

function Calendar({ now }: { now: Date }) {
  const [month, setMonth] = useState(() => new Date(now.getFullYear(), now.getMonth(), 1));
  const first = (month.getDay() + 6) % 7; // weeks start on Monday
  const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const cells = [...Array(first).fill(null), ...Array.from({ length: days }, (_, i) => i + 1)];
  const isToday = (d: number) => d === now.getDate() && month.getMonth() === now.getMonth() && month.getFullYear() === now.getFullYear();
  const names = [...Array(7)].map((_, i) => new Date(2024, 0, 1 + i).toLocaleDateString([], { weekday: 'narrow' }));
  const thisMonth = month.getMonth() === now.getMonth() && month.getFullYear() === now.getFullYear();
  return (
    <div className="calendar">
      <div className="cal-today">
        <b>{now.toLocaleDateString([], { weekday: 'long' })}</b>
        <span className="k-weak">{now.toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' })}</span>
      </div>
      <div className="cal-head">
        <IconButton size="sm" icon={ChevronLeft} label="Previous month" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))} />
        <button type="button" className="cal-month" title={thisMonth ? undefined : 'Back to this month'} disabled={thisMonth}
          onClick={() => setMonth(new Date(now.getFullYear(), now.getMonth(), 1))}>
          {month.toLocaleDateString([], { month: 'long', year: 'numeric' })}
        </button>
        <IconButton size="sm" icon={ChevronRight} label="Next month" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))} />
      </div>
      <div className="cal-grid">
        {names.map((n, i) => <span key={`h${i}`} className="cal-dow">{n}</span>)}
        {cells.map((d, i) => <span key={i} className={d && isToday(d) ? 'today' : ''}>{d ?? ''}</span>)}
      </div>
    </div>
  );
}
