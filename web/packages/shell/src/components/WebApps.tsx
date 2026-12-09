// Shell apps shown in windows: Settings (loaded on first use) and the
// system monitor.

import { lazy, Suspense } from 'react';
import { manager, toasts, type Session, type Win } from '@webde/client';
import { Monitor } from './Monitor';

const Settings = lazy(() => import('./settings/Settings'));

/** Open Settings in the session in front: at a section, or at one
 * setting (by its id in the settings list; its section is found). */
export function openSettings(section?: string, setting?: string) {
  const s = manager.active;
  if (!s) {
    toasts.show('Open a session first.');
    return;
  }
  s.openWeb('settings', 'Settings', { w: 900, h: 640 }, section || setting ? { section, setting, at: Date.now() } : undefined);
}

/** Open the system monitor in the session in front. */
export function openMonitor() {
  const s = manager.active;
  if (!s) { toasts.show('Open a session first.'); return; }
  s.openWeb('monitor', 'System Monitor', { w: 900, h: 640 });
}

export function WebApp({ s, w }: { s: Session; w: Win }) {
  switch (w.web?.app) {
    case 'settings': return <Suspense fallback={<div className="web-loading muted">Loading…</div>}><Settings s={s} w={w} /></Suspense>;
    case 'monitor': return <Monitor />;
    default: return null;
  }
}
