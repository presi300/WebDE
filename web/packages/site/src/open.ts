// Opens the site's pages as windows of the session in front.
import { manager, toasts, type Session } from '@webde/client';
import { SHELL_APPS } from '@webde/shell/src/components/bar/apps';
import { WEB_ICONS } from '@webde/shell/src/components/windows/Windows';
import { moreWebApps, openSettings } from '@webde/shell/src/components/WebApps';
import { Download, Gamepad2, House, Smartphone, TabletSmartphone } from 'lucide-react';
import { PAGES } from './pages';
import { APPS } from './site';

const glyphs = { house: House, download: Download, tablet: TabletSmartphone, gamepad: Gamepad2, phone: Smartphone };
for (const a of APPS) {
  if (a.link || a.id === 'settings') continue;
  WEB_ICONS[`site-${a.id}`] = glyphs[a.icon as keyof typeof glyphs];
  SHELL_APPS[`web:site-${a.id}`] = [a.name, `site-${a.id}`];
}

Object.assign(moreWebApps, PAGES);

/** Opens a page, or brings it forward. */
export function open(id: string, at?: { x: number; y: number; w: number; h: number }) {
  const s = manager.active, a = APPS.find((x) => x.id === id);
  if (!s || !a) return;
  if (a.id === 'settings') { openSettings(); return; }
  if (a.link) {
    const link = document.createElement('a');
    Object.assign(link, { href: a.link, target: '_blank', rel: 'noopener' });
    document.body.append(link);
    link.click();
    link.remove();
    return;
  }
  const w = s.openWeb(`site-${a.id}`, a.name, at ?? a.size);
  if (at && !s.mobile) { w.x = at.x; w.y = at.y; s.changed(); }
}

addEventListener('site-open', (e) => {
  const cmd = String((e as CustomEvent).detail).trim();
  const id = cmd.replace(/^site-/, '');
  if (APPS.some((a) => a.id === id)) open(id);
  else toasts.show(`“${cmd}” isn’t on this website. Install WebDE to run your own apps.`, 6000);
});

const fromHash = () => { const id = location.hash.slice(1); if (APPS.some((a) => a.id === id && !a.link)) open(id); };
addEventListener('hashchange', fromHash);

/** The windows the site starts with, once the session is there and has a size. */
export function openSite() {
  const begin = (s: Session) => {
    // Bigger on a bigger screen.
    const by = Math.min(1.5, Math.max(1, Math.min(s.width / 1440, s.height / 856)));
    const [welcome, games] = ['welcome', 'games'].map((id) => { const { w, h } = APPS.find((a) => a.id === id)!.size; return { w: Math.round(w * by), h: Math.round(h * by) }; });
    if (!s.mobile && s.width >= 1180 && s.height >= 640) {
      open('games', { ...games, x: s.width - games.w - 40, y: s.height - games.h - 32 - 28 });
      open('welcome', { ...welcome, x: Math.max(144, Math.round((s.width - welcome.w) * .27)), y: Math.max(24, Math.round((s.height - welcome.h) * .2)) });
    } else open('welcome');
    fromHash();
  };
  const wait = setInterval(() => {
    const s = manager.active;
    if (!s || s.status !== 'open' || !(s.width > 0)) return;
    clearInterval(wait);
    begin(s);
  }, 30);
}
