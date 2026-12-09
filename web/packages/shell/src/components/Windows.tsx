// Window frames: the web title bar and borders around app windows (and
// shell windows like Settings), plus popups and X11 menus.

import { memo, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import {
  Activity as ActivityIcon, AppWindow as AppWindowIcon, Copy as CopyIcon, Expand as ExpandIcon, Minus as MinusIcon, Settings as SettingsIcon,
  Square as SquareIcon, X as XIcon,
} from 'lucide-react';
import { Icon, type LucideIcon } from '../kit';
import { type Session, type Win } from '@webde/client';
import { useShell } from '../shell/config';
import { AppIcon, openMenu } from './ui';
import { WebApp } from './WebApps';

/** Puts a window's session-owned canvas and input area into the frame. */
function SurfaceHost({ w }: { w: Win }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current, clip = w.surface?.clip;
    if (!el || !clip) return;
    el.appendChild(clip);
    return () => { if (clip.parentNode === el) el.removeChild(clip); };
  }, [w.surface]);
  return <div ref={ref} className="surface-host" />;
}

function Popups({ s, parent }: { s: Session; parent: number }) {
  return <>{s.popupsOf(parent).map((p) => <Popup key={p.id} s={s} w={p} />)}</>;
}

function Popup({ s, w }: { s: Session; w: Win }) {
  const size = s.contentSize(w);
  // Popup position is relative to the parent's window geometry, which is
  // exactly the parent's content box.
  return (
    <div className="content popup" style={{ left: w.px, top: w.py, width: size.w, height: size.h }}>
      <SurfaceHost w={w} />
      <Popups s={s} parent={w.id} />
    </div>
  );
}

export function Override({ s, w }: { s: Session; w: Win }) {
  const size = s.contentSize(w);
  return (
    <div className="content popup override" style={{ left: w.ox, top: w.oy, width: size.w, height: size.h }}>
      <SurfaceHost w={w} />
    </div>
  );
}

/** Stacking of layer surfaces: background and bottom under the windows,
 * top and overlay over them (X11 menus stay above all). */
const LAYER_Z = [1, 2, 40000, 45000];

export function LayerSurface({ s, w }: { s: Session; w: Win }) {
  const size = s.contentSize(w);
  return (
    <div className={`content layer-surface layer-${w.layer ?? 2}`}
      style={{ left: w.ox, top: w.oy, width: size.w, height: size.h, zIndex: LAYER_Z[w.layer ?? 2] }}>
      <SurfaceHost w={w} />
      <Popups s={s} parent={w.id} />
    </div>
  );
}

/** Icons of the shell's own windows. */
export const WEB_ICONS: Record<string, LucideIcon> = { settings: SettingsIcon, monitor: ActivityIcon };

// xdg_toplevel resize edges: top=1 bottom=2 left=4 right=8
const EDGES: [string, number][] = [['t', 1], ['b', 2], ['l', 4], ['r', 8], ['tl', 5], ['tr', 9], ['bl', 6], ['br', 10]];

function windowMenu(s: Session, w: Win) {
  return [
    { label: 'Minimize', icon: MinusIcon, action: () => s.minimize(w, true) },
    { label: w.maximized ? 'Restore' : 'Maximize', icon: SquareIcon, action: () => s.maximize(w, !w.maximized) },
    { label: w.fullscreen ? 'Leave fullscreen' : 'Fullscreen', icon: ExpandIcon, action: () => s.setFullscreen(w, !w.fullscreen) },
    { separator: true },
    { label: 'Close', icon: XIcon, danger: true, action: () => s.close(w) },
  ];
}

export { windowMenu };

export const WindowFrame = memo(function WindowFrame({ s, w, focused, blocked, ver }: { s: Session; w: Win; focused: boolean; blocked: boolean; ver: number }) {
  void ver; // re-render when the window changes
  const theme = useShell().theme;
  const ref = useRef<HTMLDivElement>(null);
  const size = s.contentSize(w);

  // System bell: shake.
  useEffect(() => {
    const el = ref.current;
    if (!w.bell || !el) return;
    el.classList.remove('bell');
    void el.offsetWidth; // restart the animation
    el.classList.add('bell');
  }, [w.bell]);

  const titlebar = s.hasTitlebar(w);
  const fit = s.fitScale(w);
  const cls = ['window', w.kind === 'web' ? 'web' : '', focused ? 'focused' : '', w.ssd ? '' : 'csd',
    w.maximized || w.fullscreen ? 'maximized' : '', w.fullscreen ? 'fullscreen' : '', w.minimized ? 'minimized' : '', blocked ? 'blocked' : '', theme.titleAlign === 'center' ? 'title-center' : '', w.preview ? 'resize-preview' : ''].join(' ');

  // Pressing one leaves the keyboard with the app (no focus on the button).
  const keep = (e: React.MouseEvent) => e.preventDefault();
  const min = <button key="min" className="wbtn min" title="Minimize" aria-label="Minimize" onMouseDown={keep} onClick={() => s.minimize(w, true)}><Icon icon={MinusIcon} size={14} /></button>;
  const max = (
    <button key="max" className="wbtn max" title={w.maximized ? 'Restore' : 'Maximize'} aria-label={w.maximized ? 'Restore' : 'Maximize'} onMouseDown={keep}
      onClick={() => s.maximize(w, !w.maximized)}><Icon icon={w.maximized ? CopyIcon : SquareIcon} size={12} /></button>
  );
  const close = <button key="close" className="wbtn close" title="Close" aria-label="Close" onMouseDown={keep} onClick={() => s.close(w)}><Icon icon={XIcon} size={14} /></button>;
  // On the left: traffic lights, close, maximize, minimize. On the right
  // as on Windows: minimize, maximize, close.
  const left = theme.buttons === 'left';
  const buttons: ReactNode[] = left ? [close, max, min] : [min, max, close];
  const icon = (
    <span className="wicon">{w.kind === 'web' ? <Icon icon={WEB_ICONS[w.web?.app ?? ''] ?? AppWindowIcon} size={14} /> : <AppIcon src={w.icon} name={w.icon ? undefined : w.appId} label={w.title} size={16} />}</span>
  );

  return (
    <div ref={ref} className={cls} data-id={w.id} style={{ left: w.x, top: w.y, zIndex: w.z, ...(fit < 1 ? { transform: `scale(${fit})`, transformOrigin: '0 0' } : {}) }}
      onPointerDownCapture={(e) => {
        s.focus(w.id);
        // Alt+drag / Alt+right-drag on shell windows (app windows handle
        // it on their surface).
        if (w.kind === 'web' && e.altKey && (e.button === 0 || e.button === 2)) {
          e.preventDefault();
          e.stopPropagation();
          s.altGesture(w, e);
        }
      }}
      onContextMenuCapture={(e) => { if (e.altKey && w.kind === 'web') e.preventDefault(); }}>
      {titlebar && (
        <div className={`titlebar buttons-${theme.buttons}`}
          onPointerDown={(e) => {
            if ((e.target as Element).closest('button') || e.button !== 0) return;
            s.beginMove(w, e);
          }}
          onDoubleClick={(e) => {
            if ((e.target as Element).closest('button')) return;
            if (theme.titleDoubleClick === 'minimize') s.minimize(w, true);
            else if (theme.titleDoubleClick !== 'none') s.maximize(w, !w.maximized);
          }}
          onContextMenu={(e) => openMenu(e, windowMenu(s, w))}>
          {/* The icon sits on the side away from the buttons. */}
          {left ? <div className="wbtns lights">{buttons}</div> : icon}
          <span className="title">{w.title}</span>
          {left ? icon : <div className="wbtns">{buttons}</div>}
        </div>
      )}
      <div className="content" style={{ width: size.w, height: size.h }}>
        {w.kind === 'web' ? <div className="web-content"><WebApp s={s} w={w} /></div> : <SurfaceHost w={w} />}
        {w.preview && <div className="resize-icon"><AppIcon src={w.icon} name={w.icon ? undefined : w.appId} label={w.title} size={48} /></div>}
        <Popups s={s} parent={w.id} />
      </div>
      {titlebar && !w.maximized && EDGES.map(([cls, edges]) => (
        <div key={cls} className={`resize ${cls}`} onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.stopPropagation();
          s.beginResize(w, edges, e);
        }} />
      ))}
    </div>
  );
});
