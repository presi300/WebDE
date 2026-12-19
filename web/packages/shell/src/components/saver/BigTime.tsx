// The time and the date, big, over the wallpaper: on the screensaver and
// the login screen.

import { timeFormat, useShell } from '../../shell/config';
import { useNow } from '../bar/Clock';
import './bigtime.css';

export function BigTime() {
  const now = useNow(1000);
  return (
    <div className="big-time">
      <time>{now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', ...timeFormat(useShell().theme) })}</time>
      <span>{now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}</span>
    </div>
  );
}
