// Shell apps shown in windows: Settings, the system monitor and the
// screenshot editor (each loaded on first use).

import { lazy, Suspense } from 'react';
import { manager, toasts, type Session, type Win } from '@webde/client';

const Settings = lazy(() => import('./settings/Settings'));
const Monitor = lazy(() => import('./monitor/Monitor'));
const ScreenshotEditor = lazy(() => import('./screenshot/Editor'));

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
  s.openWeb('monitor', 'System Monitor', { w: 980, h: 660 });
}

export function WebApp({ s, w }: { s: Session; w: Win }) {
  switch (w.web?.app) {
    case 'settings': return <Suspense fallback={<div className="web-loading muted">Loading…</div>}><Settings s={s} w={w} /></Suspense>;
    case 'monitor': return <Suspense fallback={<div className="web-loading muted">Loading…</div>}><Monitor /></Suspense>;
    case 'screenshot': return <Suspense fallback={<div className="web-loading muted">Loading…</div>}><ScreenshotEditor s={s} w={w} /></Suspense>;
    default: return null;
  }
}
