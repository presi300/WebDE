// Shell apps shown in windows: Settings, the system monitor, the chat, and the
// editors for screenshots and shaders (each loaded on first use).

import { lazy, Suspense, type ComponentType } from 'react';
import { chat, manager, toasts, type Session, type Win } from '@webde/client';
import type { SavedWallpaper } from '../shell/wallpapers';

const Settings = lazy(() => import('./settings/Settings'));
const Monitor = lazy(() => import('./monitor/Monitor'));
const ScreenshotEditor = lazy(() => import('./screenshot/Editor'));
const Chat = lazy(() => import('./chat/Chat'));
const ShaderEditor = lazy(() => import('./settings/ShaderEditor'));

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

/** Open the system monitor in the session in front (at a resource: its id in
 * Performance.tsx). */
export function openMonitor(resource?: string) {
  const s = manager.active;
  if (!s) { toasts.show('Open a session first.'); return; }
  s.openWeb('monitor', 'System monitor', { w: 980, h: 660 }, resource ? { resource, at: Date.now() } : undefined);
}

/** Open the chat in the session in front (at a conversation). */
export function openChat(conversation?: string) {
  const s = manager.active;
  if (!s) { toasts.show('Open a session first.'); return; }
  s.openWeb('chat', 'Assistant', { w: 780, h: 620 }, conversation ? { conversation, at: Date.now() } : undefined);
}

/** Ask the assistant something in a new conversation, and show it. */
export async function askAssistant(text: string) {
  try {
    openChat(await chat.ask(text, null, null));
  } catch (e: any) {
    toasts.show(`Couldn’t send the message to the assistant: ${e?.message || e}`, 6000, 'critical');
  }
}

/** Open the editor for a shader (a wallpaper): a new one, or `edit`. Each has
 * a window of its own, brought forward if it's open. */
export function openShader(edit?: SavedWallpaper) {
  const s = manager.active;
  if (!s) { toasts.show('Open a session first.'); return; }
  const open = [...s.wins.values()].find((w) => w.web?.app === 'shader' && (w.web.props?.edit as SavedWallpaper | undefined)?.value === edit?.value);
  if (open) s.focus(open.id);
  else s.openWeb('shader', edit ? `Edit ${edit.name}` : 'Add a shader', { w: 920, h: 640 }, edit && { edit }, { another: true });
}

/** Windows added by a project built on this shell, by app: what's in them
 * (the website, web/packages/site). */
export const moreWebApps: Record<string, ComponentType<{ s: Session; w: Win }>> = {};

export function WebApp({ s, w }: { s: Session; w: Win }) {
  const More = moreWebApps[w.web?.app ?? ''];
  if (More) return <More s={s} w={w} />;
  switch (w.web?.app) {
    case 'settings': return <Suspense fallback={<div className="web-loading muted">Loading…</div>}><Settings s={s} w={w} /></Suspense>;
    case 'monitor': return <Suspense fallback={<div className="web-loading muted">Loading…</div>}><Monitor {...w.web.props} /></Suspense>;
    case 'screenshot': return <Suspense fallback={<div className="web-loading muted">Loading…</div>}><ScreenshotEditor s={s} w={w} /></Suspense>;
    case 'chat': return <Suspense fallback={<div className="web-loading muted">Loading…</div>}><Chat s={s} w={w} /></Suspense>;
    case 'shader': return <Suspense fallback={<div className="web-loading muted">Loading…</div>}><ShaderEditor s={s} w={w} /></Suspense>;
    default: return null;
  }
}
