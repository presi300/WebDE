// Apps' notifications: the pop-ups (top right), and the list of those still
// open (in the clock's menu), with "Do not disturb".

import { BellOff, BellRing } from 'lucide-react';
import { createPortal } from 'react-dom';
import { Emitter, manager, returnFocusToApp, type AppNotification, type Session } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, EmptyState, NotificationCard, Toggle } from '@webde/kit';
import { AppIcon } from './ui';

const QUIET_KEY = 'webde.quiet';

/** Do not disturb, in this browser: only critical notifications pop up;
 * the rest go straight to the list. */
export const quiet = new (class extends Emitter {
  on = localStorage.getItem(QUIET_KEY) === '1';
  set(on: boolean) {
    this.on = on;
    if (on) localStorage.setItem(QUIET_KEY, '1');
    else localStorage.removeItem(QUIET_KEY);
    this.changed();
  }
})();

/** When it came, in words: "Now", "5 min ago", "14:20", "Mon 14:20". */
export function noticeTime(ms: number, now = Date.now()): string {
  const min = Math.floor((now - ms) / 60_000);
  if (min < 1) return 'Now';
  if (min < 60) return `${min} min ago`;
  const d = new Date(ms), today = new Date(now);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === today.toDateString()) return time;
  return `${d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })} ${time}`;
}

function Notice({ s, n, time, onOpened }: { s: Session; n: AppNotification; time?: string; onOpened?: () => void }) {
  const def = n.actions.find((a) => a.key === 'default');
  return (
    <NotificationCard app={n.app} title={n.summary} body={n.body || undefined} urgent={n.urgency >= 2} time={time}
      icon={n.image ? <img src={n.image} alt="" /> : <AppIcon name={n.app.toLowerCase()} label={n.app} size={32} />}
      actions={n.actions.filter((a) => a.key !== 'default' && a.label).map((a) => ({ id: a.key, label: a.label }))}
      onAction={(id) => { s.notificationAction(n, id); onOpened?.(); }} onClose={() => s.closeNotification(n.id, 2)}
      onOpen={def ? () => { s.notificationAction(n, def.key); onOpened?.(); returnFocusToApp(); } : undefined} />
  );
}

/** Notifications from the active session's apps, as they come (top right). */
export function Notifications() {
  useEmitter(manager);
  useEmitter(quiet);
  const s = manager.active;
  useEmitter(s);
  const shown = s ? s.notifications.filter((n) => !quiet.on || n.urgency >= 2) : [];
  if (!s || !shown.length) return null;
  return createPortal(
    <div className="notifications" aria-live="polite">
      {shown.map((n) => <Notice key={n.id} s={s} n={n} />)}
    </div>,
    document.body,
  );
}

/** The notifications still open, newest first, with Clear all and Do not
 * disturb. `close`: closes the menu it is in (after an action). */
export function NotificationList({ s, close }: { s: Session | null; close?: () => void }) {
  useEmitter(s);
  useEmitter(quiet);
  const list = s?.notificationList ?? [];
  const now = Date.now();
  return (
    <section className="notice-list" aria-label="Notifications">
      <div className="notice-list-head">
        <b>Notifications</b>
        {list.length > 0 && <Button size="sm" variant="plain" onClick={() => s?.clearNotifications()}>Clear all</Button>}
      </div>
      <div className="notice-list-items">
        {s && list.length
          ? list.map((n) => <Notice key={n.id} s={s} n={n} time={noticeTime(n.time, now)} onOpened={close} />)
          : <EmptyState icon={quiet.on ? BellOff : BellRing} title="No notifications">
              {quiet.on ? 'Do not disturb is on. New notifications appear here without popping up.' : 'Notifications from apps stay here until you dismiss them.'}
            </EmptyState>}
      </div>
      <label className="notice-list-quiet">
        <span><span>Do not disturb</span><small className="k-weak">Only urgent notifications pop up.</small></span>
        <Toggle value={quiet.on} onChange={(v) => quiet.set(v)} label="Do not disturb" />
      </label>
    </section>
  );
}
