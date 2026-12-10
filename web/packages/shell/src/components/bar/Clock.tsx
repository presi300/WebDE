// The clock, and its menu: the notifications still open beside the
// calendar (a dot on the clock while there are any).

import { useEffect, useState } from 'react';
import { useEmitter } from '@webde/client/react';
import { Calendar, cls, Popover, usePopover } from '../../kit';
import { NotificationList } from '../Notifications';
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

export function ClockModule({ s, vertical, size, props }: ModuleProps) {
  useEmitter(s);
  const waiting = s?.notificationList.length ?? 0;
  const seconds = !!props.seconds, date = !!props.date;
  const now = useNow(seconds ? 1000 : 10_000);
  const fmt = timeFormat(useShell().theme);
  const time = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: seconds ? '2-digit' : undefined, ...fmt });
  const day = now.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  const [anchor, toggle, close] = usePopover();
  return (
    <>
      <button className={cls('bar-btn', 'clock', vertical && 'vertical', anchor && 'open')} data-popover-anchor onClick={toggle}
        title={now.toLocaleDateString([], { dateStyle: 'full' }) + (waiting ? ` · ${waiting} notification${waiting > 1 ? 's' : ''}` : '')}>
        {waiting > 0 && <span className="clock-dot" aria-label={`${waiting} notification${waiting > 1 ? 's' : ''}`} />}
        <span className="time">{time}</span>
        {date && (vertical || size >= 40 ? <small>{day}</small> : <span className="date">{day}</span>)}
      </button>
      {anchor && <Popover anchor={anchor} onClose={close} className="calendar-popover" label="Notifications and calendar">
        <div className="clock-menu">
          <NotificationList s={s} close={close} />
          <DayAndMonth now={now} />
        </div>
      </Popover>}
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
